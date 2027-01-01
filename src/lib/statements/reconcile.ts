/**
 * Conciliação fatura × lançamentos manuais.
 * Regras: a fatura é a verdade final; nada é duplicado; lançamentos só-manuais e
 * suspeitos geram alertas. Match por valor exato + parcela compatível + similaridade
 * de estabelecimento (nomes manuais são apelidos: "Casa Modelo" ↔ "MERCADOVIRTUAL *CasaModeloLoja").
 */
import { bump, logAudit, uid } from '../../data/live'
import { autoCategorize } from '../../data/repos'
import { exec, transaction } from '../../db/database'
import { addMonths } from '../months'
import { isSuspicious } from './parsers'
import type { ParsedStatement, StatementTx } from './types'

export interface ExistingRow {
  id: string
  estabelecimento: string
  descricao: string | null
  dataCompra: string | null
  valor: number
  parcelaNum: number | null
  parcelaTotal: number | null
  categoriaId: string | null
  recorrente: boolean
  origem: string
  statusConciliacao: string
}

export interface PlanRow {
  tx: StatementTx
  /** lançamento já existente correspondente (match limpo: mesmo valor e data próxima) */
  matchId: string | null
  matchLabel: string | null
  /** candidato a mesclagem: mesmo valor mas data divergente (pré-venda/envio separado) */
  mergeCandidate: ExistingRow | null
  /** o usuário confirma a mesclagem? (default sim) */
  mergeConfirmed: boolean
  suspicious: boolean
  include: boolean
}

export type OrphanActionKind = 'keep' | 'future' | 'remove'

export interface OrphanDecision {
  action: OrphanActionKind
  /** nova data da compra (ISO) quando action = 'future' */
  newDate?: string | null
  /** mês da fatura futura de destino quando action = 'future' */
  newMes?: string | null
}

export interface ReconcilePlan {
  cardId: string
  mesRef: string
  fileHash: string
  statement: ParsedStatement
  rows: PlanRow[]
  soManual: ExistingRow[]
  /** decisões do usuário para cada órfão (id → ação); ausente = 'keep' */
  orphanDecisions?: Map<string, OrphanDecision>
  /** soma das linhas da fatura (sem pagamentos) */
  totalStatement: number
  /** soma do que já estava lançado no app para o cartão/mês */
  totalExisting: number
}

/** tolerância (dias) entre a data manual e a da fatura para casar sem pedir confirmação */
const MERGE_DATE_TOLERANCE_DAYS = 5

function daysBetween(a: string | null, b: string | null): number | null {
  if (!a || !b) return null
  const da = Date.parse(a.slice(0, 10))
  const db = Date.parse(b.slice(0, 10))
  if (Number.isNaN(da) || Number.isNaN(db)) return null
  return Math.abs(da - db) / 86_400_000
}

function normName(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\b(parcela|ltda|s\.?a\.?|me|epp|com|br|bill)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function nameSim(a: string, b: string): number {
  const na = normName(a)
  const nb = normName(b)
  if (!na || !nb) return 0
  const ca = na.replace(/ /g, '')
  const cb = nb.replace(/ /g, '')
  if (ca === cb) return 1
  if (ca.includes(cb) || cb.includes(ca)) return 0.9
  const ta = new Set(na.split(' '))
  const tb = new Set(nb.split(' '))
  let inter = 0
  for (const t of ta) {
    if (t.length < 3) continue
    if ([...tb].some((u) => u.includes(t) || t.includes(u))) inter++
  }
  return inter / Math.max(1, Math.min(ta.size, tb.size))
}

function parcelaExact(e: ExistingRow, tx: StatementTx): boolean {
  if (e.parcelaNum != null && tx.parcelaNum != null) {
    return e.parcelaNum === tx.parcelaNum && e.parcelaTotal === tx.parcelaTotal
  }
  return true
}

/** Numeração manual costuma estar deslocada da do banco em 1 (ex.: planilha "4/12" = fatura "03 DE 12"). */
function parcelaNear(e: ExistingRow, tx: StatementTx): boolean {
  return (
    e.parcelaNum != null &&
    tx.parcelaNum != null &&
    e.parcelaTotal === tx.parcelaTotal &&
    Math.abs(e.parcelaNum - tx.parcelaNum) === 1
  )
}

export function buildPlan(statement: ParsedStatement, cardId: string, mesRef: string, fileHash: string): ReconcilePlan {
  const existing: ExistingRow[] = exec(
    `SELECT id, estabelecimento, descricao, data_compra, valor_parcela, parcela_num, parcela_total, categoria_id, recorrente, origem, status_conciliacao
     FROM card_expenses WHERE card_id = ? AND invoice_mes = ?`,
    [cardId, mesRef],
  ).map((r) => ({
    id: r[0] as string,
    estabelecimento: r[1] as string,
    descricao: r[2] as string | null,
    dataCompra: r[3] as string | null,
    valor: r[4] as number,
    parcelaNum: r[5] as number | null,
    parcelaTotal: r[6] as number | null,
    categoriaId: r[7] as string | null,
    recorrente: !!r[8],
    origem: r[9] as string,
    statusConciliacao: r[10] as string,
  }))

  const used = new Set<string>()
  const rows: PlanRow[] = []
  for (const tx of statement.transactions) {
    if (tx.tipo === 'pagamento') {
      rows.push({ tx, matchId: null, matchLabel: null, mergeCandidate: null, mergeConfirmed: false, suspicious: false, include: false })
      continue
    }
    const sameValor = existing.filter((e) => !used.has(e.id) && e.valor === tx.valor)
    let pool = sameValor.filter((e) => parcelaExact(e, tx))
    if (pool.length === 0) pool = sameValor.filter((e) => parcelaNear(e, tx))
    let best: ExistingRow | null = null
    if (pool.length === 1) best = pool[0]
    else if (pool.length > 1) {
      best = pool.reduce((a, b) => (nameSim(b.estabelecimento, tx.descricao) > nameSim(a.estabelecimento, tx.descricao) ? b : a))
    }
    if (best) used.add(best.id)
    // data próxima (ou alguma sem data) = match limpo; divergência grande = candidato a mesclar
    const diff = best ? daysBetween(best.dataCompra, tx.data) : null
    const mergeNeeded = best != null && diff != null && diff > MERGE_DATE_TOLERANCE_DAYS
    rows.push({
      tx,
      matchId: best && !mergeNeeded ? best.id : null,
      matchLabel: best?.estabelecimento ?? null,
      mergeCandidate: mergeNeeded ? best : null,
      mergeConfirmed: mergeNeeded, // sugere mesclar por padrão
      suspicious: isSuspicious(tx),
      include: !best,
    })
  }

  // tudo que já estava lançado (manual ou vindo da planilha) e não apareceu na fatura
  const soManual = existing.filter((e) => e.statusConciliacao !== 'conciliado' && !used.has(e.id))
  return {
    cardId,
    mesRef,
    fileHash,
    statement,
    rows,
    soManual,
    totalStatement: rows.filter((r) => r.tx.tipo !== 'pagamento').reduce((s, r) => s + r.tx.valor, 0),
    totalExisting: existing.reduce((s, e) => s + e.valor, 0),
  }
}

export interface ApplyResult {
  alreadyImported: boolean
  inserted: number
  matched: number
  /** mesclagens confirmadas (mesmo valor, data divergente) */
  merged: number
  /** órfãos movidos para uma fatura futura */
  movedFuture: number
  /** órfãos removidos a pedido do usuário */
  removed: number
  /** parcelas futuras provisionadas (inseridas) a partir das parceladas da fatura */
  projected: number
  soManual: number
  alerts: number
}

function addAlert(tipo: string, referencia: string, mensagem: string): void {
  exec('INSERT INTO alerts (id, tipo, referencia, mensagem, status) VALUES (?,?,?,?,?)', [
    uid(),
    tipo,
    referencia,
    mensagem,
    'pendente',
  ])
}

/**
 * Provisiona as parcelas futuras de uma compra parcelada da fatura (parcela atual+1 .. total)
 * nos meses seguintes. Faz o batimento com o que já foi lançado naquele mês (mesmo valor,
 * mesmo total, parcela ±1): se existir, concilia (sem duplicar); se já estiver conciliada,
 * pula; senão, insere a parcela. Vincula tudo pelo mesmo grupo de parcelamento.
 */
function provisionFutureInstallments(
  cardId: string,
  baseMes: string,
  tx: StatementTx,
  grupo: string,
  now: string,
  r: ApplyResult,
): void {
  const num = tx.parcelaNum!
  const tot = tx.parcelaTotal!
  const valorTotal = tx.valor * tot
  for (let k = 1; k <= tot - num; k++) {
    const mes = addMonths(baseMes, k)
    const parcela = num + k
    const hit = exec(
      `SELECT id, status_conciliacao FROM card_expenses
       WHERE card_id = ? AND invoice_mes = ? AND valor_parcela = ?
         AND (parcela_total = ? OR parcela_total IS NULL)
         AND (parcela_num IN (?,?,?) OR parcela_num IS NULL)
       LIMIT 1`,
      [cardId, mes, tx.valor, tot, parcela - 1, parcela, parcela + 1],
    )
    if (hit.length) {
      if (hit[0][1] !== 'conciliado') {
        exec(
          `UPDATE card_expenses SET status_conciliacao = 'conciliado', parcela_num = ?, parcela_total = ?,
             grupo_parcelamento_id = COALESCE(grupo_parcelamento_id, ?), data_compra = COALESCE(data_compra, ?)
           WHERE id = ?`,
          [parcela, tot, grupo, tx.data, hit[0][0]],
        )
        r.matched++
      }
      // já conciliada => provisionada por uma importação anterior; nada a fazer
    } else {
      exec(
        `INSERT INTO card_expenses (id, card_id, invoice_mes, estabelecimento, descricao, data_compra, valor_parcela, parcela_num, parcela_total, valor_total_compra, grupo_parcelamento_id, recorrente, origem, status_conciliacao, categoria_id, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,0,'import','conciliado',?,?)`,
        [uid(), cardId, mes, tx.descricao, null, tx.data, tx.valor, parcela, tot, valorTotal, grupo, autoCategorize(tx.descricao), now],
      )
      r.projected++
    }
  }
}

export function applyPlan(plan: ReconcilePlan): ApplyResult {
  const result = transaction(() => applyPlanAtomic(plan))
  if (!result.alreadyImported) bump()
  return result
}

function applyPlanAtomic(plan: ReconcilePlan): ApplyResult {
  const r: ApplyResult = { alreadyImported: false, inserted: 0, matched: 0, merged: 0, movedFuture: 0, removed: 0, projected: 0, soManual: 0, alerts: 0 }
  // dedup por arquivo + cartão: reimportar o MESMO arquivo no MESMO cartão não duplica,
  // mas o mesmo arquivo num cartão recriado/diferente deve processar normalmente
  if (exec('SELECT id FROM import_batches WHERE file_hash = ? AND card_id = ?', [plan.fileHash, plan.cardId]).length) {
    return { ...r, alreadyImported: true }
  }
  const now = new Date().toISOString()
  const st = plan.statement
  const cardNome = exec('SELECT nome FROM cards WHERE id = ?', [plan.cardId])[0]?.[0] as string

  for (const row of plan.rows) {
    const tx = row.tx
    // compra parcelada (com parcelas futuras) ganha um grupo para vincular a série
    const isParcelada = tx.parcelaNum != null && tx.parcelaTotal != null && tx.parcelaNum < tx.parcelaTotal
    const grupo = isParcelada ? uid() : null
    let kept = false
    if (row.matchId) {
      // a fatura é a verdade: corrige a numeração de parcela do lançamento manual
      exec(
        `UPDATE card_expenses SET status_conciliacao = 'conciliado', data_compra = COALESCE(data_compra, ?),
           parcela_num = COALESCE(?, parcela_num), parcela_total = COALESCE(?, parcela_total),
           grupo_parcelamento_id = COALESCE(grupo_parcelamento_id, ?)
         WHERE id = ?`,
        [tx.data, tx.parcelaNum, tx.parcelaTotal, grupo, row.matchId],
      )
      r.matched++
      kept = true
    } else if (row.mergeCandidate && row.mergeConfirmed) {
      // mescla: mantém descrição/categoria/recorrente do manual; valor, data e estabelecimento da fatura.
      // o estabelecimento digitado vai para o fim da descrição, para não perder o apelido do usuário.
      const e = row.mergeCandidate
      const novaDescricao = [e.descricao, e.estabelecimento ? `(${e.estabelecimento})` : null].filter(Boolean).join(' · ') || null
      exec(
        `UPDATE card_expenses SET status_conciliacao = 'conciliado', estabelecimento = ?, descricao = ?, data_compra = ?,
           valor_parcela = ?, parcela_num = ?, parcela_total = ?, valor_total_compra = ?, categoria_id = COALESCE(categoria_id, ?),
           grupo_parcelamento_id = COALESCE(grupo_parcelamento_id, ?)
         WHERE id = ?`,
        [
          tx.descricao,
          novaDescricao,
          tx.data,
          tx.valor,
          tx.parcelaNum,
          tx.parcelaTotal,
          tx.parcelaTotal != null ? tx.valor * tx.parcelaTotal : tx.valor,
          autoCategorize(tx.descricao),
          grupo,
          e.id,
        ],
      )
      r.merged++
      kept = true
    } else if (row.include) {
      exec(
        `INSERT INTO card_expenses (id, card_id, invoice_mes, estabelecimento, descricao, data_compra, valor_parcela, parcela_num, parcela_total, valor_total_compra, grupo_parcelamento_id, recorrente, origem, status_conciliacao, categoria_id, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,0,'import','conciliado',?,?)`,
        [
          uid(),
          plan.cardId,
          plan.mesRef,
          tx.descricao,
          tx.tipo !== 'compra' ? tx.tipo : null,
          tx.data,
          tx.valor,
          tx.parcelaNum,
          tx.parcelaTotal,
          tx.parcelaTotal != null ? tx.valor * tx.parcelaTotal : tx.valor,
          grupo,
          autoCategorize(tx.descricao), // aprendizado local: regras de estabelecimento
          now,
        ],
      )
      r.inserted++
      kept = true
      // merge recusado: o lançamento manual de mesmo valor fica separado e vira alerta
      if (row.mergeCandidate) {
        exec(`UPDATE card_expenses SET status_conciliacao = 'so_manual' WHERE id = ?`, [row.mergeCandidate.id])
        addAlert(
          'divergencia',
          `${plan.cardId}:${plan.mesRef}`,
          `"${row.mergeCandidate.estabelecimento}" (${(row.mergeCandidate.valor / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}) tem o mesmo valor de uma linha da fatura ${cardNome}, mas você optou por mantê-lo separado.`,
        )
        r.alerts++
      }
    }
    // provisiona as parcelas futuras (e faz o batimento nos meses posteriores)
    if (kept && isParcelada && grupo) {
      provisionFutureInstallments(plan.cardId, plan.mesRef, tx, grupo, now, r)
    }
    if (row.suspicious && (row.include || row.matchId)) {
      addAlert(
        'suspeito',
        `${plan.cardId}:${plan.mesRef}`,
        `Lançamento suspeito na fatura ${cardNome} ${plan.mesRef}: "${row.tx.descricao}" (${(row.tx.valor / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}). Confira se é cobrança devida (taxa/juros/seguro).`,
      )
      r.alerts++
    }
  }

  for (const m of plan.soManual) {
    const d = plan.orphanDecisions?.get(m.id)
    if (d?.action === 'remove') {
      exec('DELETE FROM card_expenses WHERE id = ?', [m.id])
      logAudit('card_expenses', m.id, 'delete', { motivo: 'ausente na fatura' })
      r.removed++
    } else if (d?.action === 'future' && d.newMes) {
      // confirmada: cai numa fatura futura (pré-venda/envio separado) — volta a 'pendente' p/ conciliar lá
      exec(
        `UPDATE card_expenses SET invoice_mes = ?, data_compra = COALESCE(?, data_compra), status_conciliacao = 'pendente' WHERE id = ?`,
        [d.newMes, d.newDate ?? null, m.id],
      )
      logAudit('card_expenses', m.id, 'update', { movidoPara: d.newMes })
      r.movedFuture++
    } else {
      exec(`UPDATE card_expenses SET status_conciliacao = 'so_manual' WHERE id = ?`, [m.id])
      addAlert(
        'divergencia',
        `${plan.cardId}:${plan.mesRef}`,
        `"${m.estabelecimento}" (${(m.valor / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}) foi lançado manualmente mas não consta na fatura ${cardNome} ${plan.mesRef}. Pode ter caído na próxima fatura.`,
      )
      r.soManual++
      r.alerts++
    }
  }

  // custo de rotativo/encargos: alerta agregado quando a fatura traz juros/IOF/multa
  const encargos = plan.rows
    .filter((row) => row.tx.tipo === 'encargo' && row.tx.valor > 0 && (row.include || row.matchId))
    .reduce((s, row) => s + row.tx.valor, 0)
  if (encargos > 0) {
    addAlert(
      'encargos',
      `${plan.cardId}:${plan.mesRef}`,
      `A fatura ${cardNome} ${plan.mesRef} tem ${(encargos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} de juros/encargos (rotativo, IOF, multa). Esse é o crédito mais caro que existe — priorize quitar o total.`,
    )
    r.alerts++
  }

  const totalFatura = st.totalFatura ?? plan.totalStatement
  if (st.totalFatura != null && Math.abs(plan.totalStatement - st.totalFatura) > 1) {
    addAlert(
      'divergencia',
      `${plan.cardId}:${plan.mesRef}`,
      `A soma das linhas extraídas (${(plan.totalStatement / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}) difere do total da fatura ${cardNome} (${(st.totalFatura / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}). Revise os lançamentos.`,
    )
    r.alerts++
  }

  // fatura fechada com o valor oficial do arquivo
  const inv = exec('SELECT id, status FROM invoices WHERE card_id = ? AND mes_ref = ?', [plan.cardId, plan.mesRef])
  if (inv.length) {
    exec('UPDATE invoices SET total_fatura = ?, vencimento = ?, status = CASE WHEN status = ? THEN status ELSE ? END WHERE id = ?', [
      totalFatura,
      st.vencimento,
      'paga',
      'fechada',
      inv[0][0],
    ])
  } else {
    exec('INSERT INTO invoices (id, card_id, mes_ref, status, total_fatura, vencimento) VALUES (?,?,?,?,?,?)', [
      uid(),
      plan.cardId,
      plan.mesRef,
      'fechada',
      totalFatura,
      st.vencimento,
    ])
  }

  // identidade do cartão: vincula o emissor (1ª importação) e o final lido no arquivo.
  // O emissor já foi validado na UI (banco igual ou ainda não definido). Quando o arquivo
  // cita um único final, ele vira a verdade do cartão (sobrescreve o final cadastrado).
  const docFinal = st.cardFinals.length === 1 ? st.cardFinals[0] : null
  exec(
    `UPDATE cards SET emissor = COALESCE(emissor, ?), final = CASE WHEN ? IS NOT NULL THEN ? ELSE final END WHERE id = ?`,
    [st.bank, docFinal, docFinal, plan.cardId],
  )

  // metadados do cartão (limite, melhor dia, fechamento, vencimento) extraídos do arquivo.
  // Só faturas iguais ou mais novas que a última processada sobrescrevem: uma fatura antiga
  // não pode rebaixar o limite/datas vigentes ("dados válidos a partir do mês da fatura").
  const prevMes = exec('SELECT dados_fatura_mes FROM cards WHERE id = ?', [plan.cardId])[0]?.[0] as string | null
  if (!prevMes || plan.mesRef >= prevMes) {
    exec(
      `UPDATE cards SET
         limite_total = COALESCE(?, limite_total),
         limite_disponivel = COALESCE(?, limite_disponivel),
         melhor_dia_compra = COALESCE(?, melhor_dia_compra),
         dia_fechamento = COALESCE(?, dia_fechamento),
         dia_vencimento = COALESCE(?, dia_vencimento),
         dados_fatura_mes = ?
       WHERE id = ?`,
      [
        st.limiteTotal,
        st.limiteDisponivel,
        st.melhorDiaCompra,
        st.diaFechamento,
        st.vencimento ? Number(st.vencimento.slice(8, 10)) : null,
        plan.mesRef,
        plan.cardId,
      ],
    )
  }

  // O hash é único dentro deste cartão; a pré-checagem no início da transação evita repetição.
  exec('INSERT INTO import_batches (id, file_hash, banco, card_id, imported_at, resultado) VALUES (?,?,?,?,?,?)', [
    uid(),
    plan.fileHash,
    `fatura:${st.bank}`,
    plan.cardId,
    now,
    JSON.stringify(r),
  ])
  logAudit('import_batches', plan.fileHash, 'insert', { tipo: 'fatura', banco: st.bank, ...r })
  return r
}
