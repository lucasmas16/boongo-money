/**
 * Repositórios da Fase 1 — CRUD síncrono sobre o SQLite em memória.
 * Toda mutação registra audit_log e chama bump() (re-render + dirty-flag p/ autosave).
 */
import { exec, transaction } from '../db/database'
import { addMonths, currentMonth, monthDay } from '../lib/months'
import type { BankId } from '../lib/statements/types'
import { bump, logAudit, uid } from './live'

// ---------- Cartões ----------

export interface Card {
  id: string
  nome: string
  /** banco emissor (BankId) — restrito aos bancos cuja fatura sabemos ler; null = legado */
  emissor: BankId | null
  bandeira: string | null
  final: string | null
  limiteTotal: number | null
  limiteDisponivel: number | null
  diaVencimento: number | null
  melhorDiaCompra: number | null
  diaFechamento: number | null
  arquivado: boolean
}

function rowToCard(r: unknown[]): Card {
  return {
    id: r[0] as string,
    nome: r[1] as string,
    emissor: r[2] as BankId | null,
    bandeira: r[3] as string | null,
    final: r[4] as string | null,
    limiteTotal: r[5] as number | null,
    limiteDisponivel: r[6] as number | null,
    diaVencimento: r[7] as number | null,
    melhorDiaCompra: r[8] as number | null,
    diaFechamento: r[9] as number | null,
    arquivado: !!r[10],
  }
}

const CARD_COLS =
  'id, nome, emissor, bandeira, final, limite_total, limite_disponivel, dia_vencimento, melhor_dia_compra, dia_fechamento, arquivado'

export function listCards(includeArchived = false): Card[] {
  const where = includeArchived ? '' : 'WHERE arquivado = 0'
  return exec(`SELECT ${CARD_COLS} FROM cards ${where} ORDER BY nome`).map(rowToCard)
}

export function getCard(id: string): Card | null {
  const r = exec(`SELECT ${CARD_COLS} FROM cards WHERE id = ?`, [id])
  return r.length ? rowToCard(r[0]) : null
}

export function saveCard(c: Omit<Card, 'id' | 'arquivado'> & { id?: string }): string {
  const id = c.id ?? uid()
  if (c.id) {
    exec(
      `UPDATE cards SET nome=?, emissor=?, bandeira=?, final=?, limite_total=?, limite_disponivel=?, dia_vencimento=?, melhor_dia_compra=?, dia_fechamento=? WHERE id=?`,
      [c.nome, c.emissor, c.bandeira, c.final, c.limiteTotal, c.limiteDisponivel, c.diaVencimento, c.melhorDiaCompra, c.diaFechamento, id],
    )
    logAudit('cards', id, 'update', c)
  } else {
    exec(
      `INSERT INTO cards (id, nome, emissor, bandeira, final, limite_total, limite_disponivel, dia_vencimento, melhor_dia_compra, dia_fechamento, arquivado) VALUES (?,?,?,?,?,?,?,?,?,?,0)`,
      [id, c.nome, c.emissor, c.bandeira, c.final, c.limiteTotal, c.limiteDisponivel, c.diaVencimento, c.melhorDiaCompra, c.diaFechamento],
    )
    logAudit('cards', id, 'insert', c)
  }
  bump()
  return id
}

/** Exclui se não houver lançamentos; caso contrário arquiva. Retorna 'deleted' | 'archived'. */
export function deleteCard(id: string): 'deleted' | 'archived' {
  const result = transaction(() => {
    const n = exec('SELECT COUNT(*) FROM card_expenses WHERE card_id = ?', [id])[0][0] as number
    if (n > 0) {
      exec('UPDATE cards SET arquivado = 1 WHERE id = ?', [id])
      logAudit('cards', id, 'update', { arquivado: true })
      return 'archived' as const
    }
    exec('DELETE FROM invoices WHERE card_id = ?', [id])
    exec('DELETE FROM import_batches WHERE card_id = ?', [id])
    exec('DELETE FROM cards WHERE id = ?', [id])
    logAudit('cards', id, 'delete')
    return 'deleted' as const
  })
  bump()
  return result
}

// ---------- Lançamentos de cartão ----------

export interface CardExpense {
  id: string
  cardId: string
  invoiceMes: string
  estabelecimento: string
  descricao: string | null
  dataCompra: string | null
  valorParcela: number
  parcelaNum: number | null
  parcelaTotal: number | null
  grupoParcelamentoId: string | null
  recorrente: boolean
  origem: string
  categoriaId: string | null
}

function rowToExpense(r: unknown[]): CardExpense {
  return {
    id: r[0] as string,
    cardId: r[1] as string,
    invoiceMes: r[2] as string,
    estabelecimento: r[3] as string,
    descricao: r[4] as string | null,
    dataCompra: r[5] as string | null,
    valorParcela: r[6] as number,
    parcelaNum: r[7] as number | null,
    parcelaTotal: r[8] as number | null,
    grupoParcelamentoId: r[9] as string | null,
    recorrente: !!r[10],
    origem: r[11] as string,
    categoriaId: r[12] as string | null,
  }
}

const EXP_COLS =
  'id, card_id, invoice_mes, estabelecimento, descricao, data_compra, valor_parcela, parcela_num, parcela_total, grupo_parcelamento_id, recorrente, origem, categoria_id'

export function listCardExpenses(cardId: string, mesRef: string): CardExpense[] {
  // ordena pela data da compra (sem data vai por último); estabelecimento como desempate
  return exec(
    `SELECT ${EXP_COLS} FROM card_expenses WHERE card_id = ? AND invoice_mes = ?
     ORDER BY (data_compra IS NULL), data_compra, estabelecimento`,
    [cardId, mesRef],
  ).map(rowToExpense)
}

export interface NewPurchase {
  cardId: string
  estabelecimento: string
  descricao: string | null
  dataCompra: string | null
  valorParcela: number
  primeiraFatura: string
  /** parcelado: começa na parcela `inicio` (cadastro de compra antiga) até `total` */
  parcelas: { inicio: number; total: number } | null
  recorrente: boolean
  /** categoria escolhida no cadastro; ausente = tenta categorizar pelas regras aprendidas */
  categoriaId?: string | null
  origem?: 'manual' | 'import' | 'whatsapp'
  mesesRecorrencia?: number
}

/** À vista = 1 linha; parcelado = 1 linha por parcela restante; recorrente = 12 meses à frente. */
export function addPurchase(p: NewPurchase): number {
  const grupo = p.parcelas || p.recorrente ? uid() : null
  const now = new Date().toISOString()
  // categoria informada manualmente vence; senão, aplica as regras de estabelecimento já aprendidas
  const categoriaId = p.categoriaId ?? autoCategorize(p.estabelecimento)
  const rows: Array<{ mes: string; num: number | null; tot: number | null }> = []
  if (p.parcelas) {
    for (let i = p.parcelas.inicio; i <= p.parcelas.total; i++) {
      rows.push({ mes: addMonths(p.primeiraFatura, i - p.parcelas.inicio), num: i, tot: p.parcelas.total })
    }
  } else if (p.recorrente) {
    const n = p.mesesRecorrencia ?? 12
    for (let i = 0; i < n; i++) rows.push({ mes: addMonths(p.primeiraFatura, i), num: null, tot: null })
  } else {
    rows.push({ mes: p.primeiraFatura, num: null, tot: null })
  }
  const valorTotal = p.parcelas ? p.valorParcela * p.parcelas.total : p.valorParcela
  transaction(() => {
    for (const r of rows) {
      const id = uid()
      exec(
        `INSERT INTO card_expenses (id, card_id, invoice_mes, estabelecimento, descricao, data_compra, valor_parcela, parcela_num, parcela_total, valor_total_compra, grupo_parcelamento_id, recorrente, origem, categoria_id, status_conciliacao, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pendente',?)`,
        [
          id,
          p.cardId,
          r.mes,
          p.estabelecimento,
          p.descricao,
          p.dataCompra,
          p.valorParcela,
          r.num,
          r.tot,
          valorTotal,
          grupo,
          p.recorrente ? 1 : 0,
          p.origem ?? 'manual',
          categoriaId,
          now,
        ],
      )
    }
    logAudit('card_expenses', grupo, 'insert', { estabelecimento: p.estabelecimento, linhas: rows.length })
  })
  bump()
  return rows.length
}

export function deleteExpense(id: string): void {
  exec('DELETE FROM card_expenses WHERE id = ?', [id])
  logAudit('card_expenses', id, 'delete')
  bump()
}

/** Cancela parcelas/recorrência: apaga as linhas do grupo a partir do mês indicado (inclusive). */
export function deleteGroupFrom(grupoId: string, fromMes: string): number {
  const n = transaction(() => {
    const count = exec('SELECT COUNT(*) FROM card_expenses WHERE grupo_parcelamento_id = ? AND invoice_mes >= ?', [
      grupoId,
      fromMes,
    ])[0][0] as number
    exec('DELETE FROM card_expenses WHERE grupo_parcelamento_id = ? AND invoice_mes >= ?', [grupoId, fromMes])
    logAudit('card_expenses', grupoId, 'delete', { fromMes, linhas: count })
    return count
  })
  bump()
  return n
}

/** Totais de fatura por cartão num mês (para o fechamento). */
export function cardTotalsByMonth(mesRef: string): Map<string, number> {
  const m = new Map<string, number>()
  for (const r of exec('SELECT card_id, SUM(valor_parcela) FROM card_expenses WHERE invoice_mes = ? GROUP BY card_id', [
    mesRef,
  ])) {
    m.set(r[0] as string, r[1] as number)
  }
  return m
}

/** Soma de parcelas futuras já comprometidas de um cartão (a partir do mês, exclusive). */
export function committedAfter(cardId: string, mesRef: string): number {
  return (exec('SELECT COALESCE(SUM(valor_parcela),0) FROM card_expenses WHERE card_id = ? AND invoice_mes > ?', [
    cardId,
    mesRef,
  ])[0][0] ?? 0) as number
}

/** Meses com lançamentos (para navegação). */
export function monthsWithData(): string[] {
  return exec(
    `SELECT DISTINCT mes FROM (
       SELECT invoice_mes AS mes FROM card_expenses
       UNION SELECT mes_ref FROM expense_instances
       UNION SELECT mes_ref FROM incomes
     ) ORDER BY mes`,
  ).map((r) => r[0] as string)
}

// ---------- Contas ----------

export interface Account {
  id: string
  banco: string
  apelido: string | null
  saldo: number
  limiteChequeEspecial: number | null
}

export function listAccounts(): Account[] {
  return exec('SELECT id, banco, apelido, saldo, limite_cheque_especial FROM accounts ORDER BY banco').map((r) => ({
    id: r[0] as string,
    banco: r[1] as string,
    apelido: r[2] as string | null,
    saldo: r[3] as number,
    limiteChequeEspecial: r[4] as number | null,
  }))
}

export function saveAccount(a: Omit<Account, 'id'> & { id?: string }): string {
  const id = a.id ?? uid()
  if (a.id) {
    exec('UPDATE accounts SET banco=?, apelido=?, saldo=?, limite_cheque_especial=? WHERE id=?', [
      a.banco,
      a.apelido,
      a.saldo,
      a.limiteChequeEspecial,
      id,
    ])
    logAudit('accounts', id, 'update', a)
  } else {
    exec('INSERT INTO accounts (id, banco, apelido, saldo, limite_cheque_especial) VALUES (?,?,?,?,?)', [
      id,
      a.banco,
      a.apelido,
      a.saldo,
      a.limiteChequeEspecial,
    ])
    logAudit('accounts', id, 'insert', a)
  }
  bump()
  return id
}

export function deleteAccount(id: string): boolean {
  const deleted = transaction(() => {
    const n = exec('SELECT COUNT(*) FROM provisioned_expenses WHERE account_id = ?', [id])[0][0] as number
    if (n > 0) return false
    exec('DELETE FROM account_transactions WHERE account_id = ?', [id])
    exec('DELETE FROM account_statements WHERE account_id = ?', [id])
    exec('DELETE FROM import_batches WHERE account_id = ?', [id])
    exec('DELETE FROM accounts WHERE id = ?', [id])
    logAudit('accounts', id, 'delete')
    return true
  })
  if (deleted) bump()
  return deleted
}

// ---------- Extrato de conta (livro-razão importado) ----------

export interface AccountTransaction {
  id: string
  data: string | null
  descricao: string
  valor: number
  tipo: string | null
  fitid: string | null
  saldoApos: number | null
  suspeito: boolean
  origem: string
}

export function listAccountTransactions(accountId: string, mesRef: string): AccountTransaction[] {
  return exec(
    `SELECT id, data, descricao, valor, tipo, fitid, saldo_apos, suspeito, origem
     FROM account_transactions WHERE account_id = ? AND mes_ref = ?
     ORDER BY (data IS NULL), data DESC, rowid DESC`,
    [accountId, mesRef],
  ).map((r) => ({
    id: r[0] as string,
    data: r[1] as string | null,
    descricao: r[2] as string,
    valor: r[3] as number,
    tipo: r[4] as string | null,
    fitid: r[5] as string | null,
    saldoApos: r[6] as number | null,
    suspeito: !!r[7],
    origem: r[8] as string,
  }))
}

export interface AccountMonthSummary {
  entradas: number
  saidas: number
  count: number
  suspeitos: number
  saldoFim: number | null
  completo: boolean
  temExtrato: boolean
}

export function accountMonthSummary(accountId: string, mesRef: string): AccountMonthSummary {
  const rows = exec('SELECT valor, suspeito FROM account_transactions WHERE account_id = ? AND mes_ref = ?', [accountId, mesRef])
  let entradas = 0
  let saidas = 0
  let suspeitos = 0
  for (const r of rows) {
    const v = r[0] as number
    if (v >= 0) entradas += v
    else saidas += -v
    if (r[1]) suspeitos++
  }
  const stmt = exec('SELECT completo, saldo FROM account_statements WHERE account_id = ? AND mes_ref = ?', [accountId, mesRef])[0]
  return {
    entradas,
    saidas,
    count: rows.length,
    suspeitos,
    saldoFim: (stmt?.[1] as number | null) ?? null,
    completo: !!stmt?.[0],
    temExtrato: rows.length > 0,
  }
}

/** Flags do extrato por conta no mês (para os tiles da aba Contas). */
export function accountMonthFlags(mesRef: string): Map<string, { temExtrato: boolean; completo: boolean; count: number }> {
  const m = new Map<string, { temExtrato: boolean; completo: boolean; count: number }>()
  for (const r of exec('SELECT account_id, COUNT(*) FROM account_transactions WHERE mes_ref = ? GROUP BY account_id', [mesRef])) {
    m.set(r[0] as string, { temExtrato: true, completo: false, count: r[1] as number })
  }
  for (const r of exec('SELECT account_id, completo FROM account_statements WHERE mes_ref = ?', [mesRef])) {
    const e = m.get(r[0] as string) ?? { temExtrato: false, completo: false, count: 0 }
    e.completo = !!r[1]
    m.set(r[0] as string, e)
  }
  return m
}

export function deleteAccountTransaction(id: string): void {
  exec('DELETE FROM account_transactions WHERE id = ?', [id])
  logAudit('account_transactions', id, 'delete')
  bump()
}

// ---------- Despesas provisionadas (recorrentes) ----------

export interface Provisioned {
  id: string
  accountId: string | null
  contaNome: string | null
  descricao: string
  valorPrevisto: number
  diaVencimento: number | null
  recorrencia: 'mensal' | 'anual' | 'unica'
  valorVariavel: boolean
  ativo: boolean
  /** vigência: gera de mesInicio até mesFim ('YYYY-MM'; null = sem limite) */
  mesInicio: string | null
  mesFim: string | null
  /** ISO de quando foi encerrada (para ordenar a lista de encerradas) */
  desativadaEm: string | null
  /** quantos meses já têm ocorrência gerada (para decidir se pode excluir) */
  ocorrencias: number
}

export function listProvisioned(): Provisioned[] {
  return exec(
    `SELECT p.id, p.account_id, a.banco, p.descricao, p.valor_previsto, p.dia_vencimento, p.recorrencia, p.valor_variavel, p.ativo,
            p.mes_inicio, p.mes_fim, p.desativada_em, (SELECT COUNT(*) FROM expense_instances i WHERE i.provisioned_id = p.id)
     FROM provisioned_expenses p LEFT JOIN accounts a ON a.id = p.account_id ORDER BY p.ativo DESC, p.descricao`,
  ).map((r) => ({
    id: r[0] as string,
    accountId: r[1] as string | null,
    contaNome: r[2] as string | null,
    descricao: r[3] as string,
    valorPrevisto: r[4] as number,
    diaVencimento: r[5] as number | null,
    recorrencia: r[6] as Provisioned['recorrencia'],
    valorVariavel: !!r[7],
    ativo: !!r[8],
    mesInicio: r[9] as string | null,
    mesFim: r[10] as string | null,
    desativadaEm: r[11] as string | null,
    ocorrencias: r[12] as number,
  }))
}

export interface ProvisionedMonthRow extends Provisioned {
  /** valor desta despesa no mês: confirmado, senão previsto da ocorrência, senão o previsto padrão */
  valorMes: number
  /** status da ocorrência no mês; null quando ainda não foi materializada (será 'previsto') */
  statusMes: ExpenseInstance['status'] | null
}

/**
 * Despesas recorrentes vigentes no mês (ativas ou já encerradas, mas cuja vigência cobria o mês),
 * com o valor e o status daquele mês — base da visualização por mês na aba Despesas.
 */
export function listProvisionedForMonth(mesRef: string): ProvisionedMonthRow[] {
  return exec(
    `SELECT p.id, p.account_id, a.banco, p.descricao, p.valor_previsto, p.dia_vencimento, p.recorrencia, p.valor_variavel, p.ativo,
            p.mes_inicio, p.mes_fim, p.desativada_em,
            (SELECT COUNT(*) FROM expense_instances i2 WHERE i2.provisioned_id = p.id),
            i.valor_confirmado, i.valor_previsto, i.status
     FROM provisioned_expenses p
     LEFT JOIN accounts a ON a.id = p.account_id
     LEFT JOIN expense_instances i ON i.provisioned_id = p.id AND i.mes_ref = ?
     WHERE (p.mes_inicio IS NULL OR p.mes_inicio <= ?) AND (p.mes_fim IS NULL OR ? <= p.mes_fim)
     ORDER BY p.ativo DESC, p.descricao`,
    [mesRef, mesRef, mesRef],
  ).map((r) => ({
    id: r[0] as string,
    accountId: r[1] as string | null,
    contaNome: r[2] as string | null,
    descricao: r[3] as string,
    valorPrevisto: r[4] as number,
    diaVencimento: r[5] as number | null,
    recorrencia: r[6] as Provisioned['recorrencia'],
    valorVariavel: !!r[7],
    ativo: !!r[8],
    mesInicio: r[9] as string | null,
    mesFim: r[10] as string | null,
    desativadaEm: r[11] as string | null,
    ocorrencias: r[12] as number,
    valorMes: (r[13] as number | null) ?? (r[14] as number | null) ?? (r[4] as number),
    statusMes: (r[15] as ExpenseInstance['status'] | null) ?? null,
  }))
}

export function saveProvisioned(
  p: Omit<Provisioned, 'id' | 'contaNome' | 'ativo' | 'ocorrencias' | 'desativadaEm'> & { id?: string },
): string {
  const id = p.id ?? uid()
  if (p.id) {
    exec(
      `UPDATE provisioned_expenses SET account_id=?, descricao=?, valor_previsto=?, dia_vencimento=?, recorrencia=?, valor_variavel=?, requer_confirmacao=?, mes_inicio=?, mes_fim=? WHERE id=?`,
      [p.accountId, p.descricao, p.valorPrevisto, p.diaVencimento, p.recorrencia, p.valorVariavel ? 1 : 0, p.valorVariavel ? 1 : 0, p.mesInicio, p.mesFim, id],
    )
    logAudit('provisioned_expenses', id, 'update', p)
  } else {
    exec(
      `INSERT INTO provisioned_expenses (id, account_id, descricao, valor_previsto, dia_vencimento, recorrencia, valor_variavel, requer_confirmacao, ativo, mes_inicio, mes_fim)
       VALUES (?,?,?,?,?,?,?,?,1,?,?)`,
      [id, p.accountId, p.descricao, p.valorPrevisto, p.diaVencimento, p.recorrencia, p.valorVariavel ? 1 : 0, p.valorVariavel ? 1 : 0, p.mesInicio, p.mesFim],
    )
    logAudit('provisioned_expenses', id, 'insert', p)
  }
  bump()
  return id
}

/**
 * Encerra a recorrência a partir do mês de referência:
 * - remove a ocorrência do mês de referência e as posteriores que ainda NÃO foram pagas;
 * - preserva o histórico (meses anteriores) e qualquer ocorrência já paga;
 * - se o mês de referência já estiver pago, ele é mantido e a remoção começa no mês seguinte.
 * Ajusta mes_fim (para não gerar de novo), marca ativo=0 e carimba desativada_em.
 */
export function endProvisioned(id: string, refMes: string): void {
  transaction(() => {
    const cur = exec('SELECT status FROM expense_instances WHERE provisioned_id = ? AND mes_ref = ?', [id, refMes])[0]
    const refPago = !!cur && cur[0] === 'pago'
    const corte = refPago ? addMonths(refMes, 1) : refMes
    // apaga do mês de corte em diante, exceto o que já foi pago (histórico)
    exec("DELETE FROM expense_instances WHERE provisioned_id = ? AND mes_ref >= ? AND status <> 'pago'", [id, corte])
    exec('UPDATE provisioned_expenses SET ativo = 0, mes_fim = ?, desativada_em = ? WHERE id = ?', [
      addMonths(corte, -1),
      new Date().toISOString(),
      id,
    ])
    logAudit('provisioned_expenses', id, 'update', { encerradaAte: addMonths(corte, -1) })
  })
  bump()
}

/** Reativa uma despesa encerrada (volta a gerar; remove o fim de vigência e o carimbo). */
export function reactivateProvisioned(id: string): void {
  exec('UPDATE provisioned_expenses SET ativo = 1, mes_fim = NULL, desativada_em = NULL WHERE id = ?', [id])
  logAudit('provisioned_expenses', id, 'update', { reativada: true })
  bump()
}

/** Exclui de vez (só permitido quando não há nenhuma ocorrência gerada — ex.: cadastro por engano). */
export function deleteProvisioned(id: string): boolean {
  const n = exec('SELECT COUNT(*) FROM expense_instances WHERE provisioned_id = ?', [id])[0][0] as number
  if (n > 0) return false
  exec('DELETE FROM provisioned_expenses WHERE id = ?', [id])
  logAudit('provisioned_expenses', id, 'delete')
  bump()
  return true
}

// ---------- Instâncias de despesa do mês ----------

export interface ExpenseInstance {
  id: string
  provisionedId: string | null
  mesRef: string
  descricao: string
  contaNome: string | null
  valorPrevisto: number | null
  valorConfirmado: number | null
  vencimento: string | null
  status: 'previsto' | 'confirmado' | 'pago'
  valorVariavel: boolean
}

/**
 * Materializa as provisionadas mensais no mês, respeitando a vigência (mes_inicio..mes_fim)
 * e o status ativo. Idempotente. Retorna quantas criou.
 */
export function ensureMonthInstances(mesRef: string): number {
  const created = transaction(() => {
    const rows = exec(
      `SELECT p.id, p.descricao, p.valor_previsto, p.dia_vencimento FROM provisioned_expenses p
       WHERE p.ativo = 1 AND p.recorrencia = 'mensal'
         AND (p.mes_inicio IS NULL OR ? >= p.mes_inicio)
         AND (p.mes_fim IS NULL OR ? <= p.mes_fim)
         AND NOT EXISTS (SELECT 1 FROM expense_instances i WHERE i.provisioned_id = p.id AND i.mes_ref = ?)`,
      [mesRef, mesRef, mesRef],
    )
    for (const r of rows) {
      exec(
        `INSERT INTO expense_instances (id, provisioned_id, mes_ref, descricao, valor_previsto, vencimento, status)
         VALUES (?,?,?,?,?,?,'previsto')`,
        [uid(), r[0], mesRef, r[1], r[2], r[3] != null ? monthDay(mesRef, r[3] as number) : null],
      )
    }
    if (rows.length) logAudit('expense_instances', null, 'insert', { mesRef, geradas: rows.length })
    return rows.length
  })
  if (created) bump()
  return created
}

export function listInstances(mesRef: string): ExpenseInstance[] {
  return exec(
    `SELECT i.id, i.provisioned_id, i.mes_ref, i.descricao, a.banco, i.valor_previsto, i.valor_confirmado, i.vencimento, i.status, COALESCE(p.valor_variavel, 0)
     FROM expense_instances i
     LEFT JOIN provisioned_expenses p ON p.id = i.provisioned_id
     LEFT JOIN accounts a ON a.id = p.account_id
     WHERE i.mes_ref = ? ORDER BY i.vencimento, i.descricao`,
    [mesRef],
  ).map((r) => ({
    id: r[0] as string,
    provisionedId: r[1] as string | null,
    mesRef: r[2] as string,
    descricao: r[3] as string,
    contaNome: r[4] as string | null,
    valorPrevisto: r[5] as number | null,
    valorConfirmado: r[6] as number | null,
    vencimento: r[7] as string | null,
    status: r[8] as ExpenseInstance['status'],
    valorVariavel: !!r[9],
  }))
}

export function addOneOffExpense(mesRef: string, descricao: string, valor: number, vencimento: string | null): string {
  const id = uid()
  exec(
    `INSERT INTO expense_instances (id, provisioned_id, mes_ref, descricao, valor_previsto, vencimento, status)
     VALUES (?, NULL, ?, ?, ?, ?, 'previsto')`,
    [id, mesRef, descricao, valor, vencimento],
  )
  logAudit('expense_instances', id, 'insert', { descricao, valor })
  bump()
  return id
}

export function confirmInstanceValue(id: string, valorConfirmado: number): void {
  exec(`UPDATE expense_instances SET valor_confirmado = ?, status = 'confirmado' WHERE id = ?`, [valorConfirmado, id])
  logAudit('expense_instances', id, 'update', { valorConfirmado })
  bump()
}

export interface VariableTarget {
  mesRef: string
  instanceId: string
  /** valor sugerido no input (confirmado anterior, previsto ou padrão da despesa) */
  valorSugerido: number
  /** o mês alvo já tinha um valor confirmado? (ajuste vs primeira confirmação) */
  jaConfirmado: boolean
}

/**
 * Mês a confirmar para uma despesa variável a partir da aba Despesas:
 * o mês atual; se o atual já estiver PAGO, avança para o próximo mês.
 * Materializa a ocorrência do mês alvo se ainda não existir. Retorna null se a
 * despesa não estiver vigente nesse horizonte.
 */
export function variableConfirmTarget(provisionedId: string): VariableTarget | null {
  const prov = exec('SELECT valor_previsto FROM provisioned_expenses WHERE id = ?', [provisionedId])[0]
  if (!prov) return null
  const padrao = prov[0] as number
  for (let i = 0; i < 2; i++) {
    const mes = addMonths(currentMonth(), i)
    ensureMonthInstances(mes)
    const inst = exec(
      'SELECT id, status, valor_confirmado FROM expense_instances WHERE provisioned_id = ? AND mes_ref = ?',
      [provisionedId, mes],
    )[0]
    if (!inst) continue // não vigente neste mês — tenta o próximo
    const status = inst[1] as string
    if (status === 'pago' && i === 0) continue // mês atual já pago → confirma o próximo
    const confirmado = inst[2] as number | null
    return {
      mesRef: mes,
      instanceId: inst[0] as string,
      valorSugerido: confirmado ?? padrao,
      jaConfirmado: confirmado != null,
    }
  }
  return null
}

/**
 * Como variableConfirmTarget, mas para um mês explícito (a partir da navegação de meses na aba Despesas).
 * Materializa a ocorrência do mês se ainda não existir e a devolve. Retorna null se a despesa não estiver
 * vigente nesse mês (ou se, já encerrada, o mês nunca chegou a ser materializado).
 */
export function variableConfirmTargetFor(provisionedId: string, mesRef: string): VariableTarget | null {
  const prov = exec('SELECT valor_previsto FROM provisioned_expenses WHERE id = ?', [provisionedId])[0]
  if (!prov) return null
  const padrao = prov[0] as number
  ensureMonthInstances(mesRef)
  const inst = exec(
    'SELECT id, valor_confirmado FROM expense_instances WHERE provisioned_id = ? AND mes_ref = ?',
    [provisionedId, mesRef],
  )[0]
  if (!inst) return null
  const confirmado = inst[1] as number | null
  return { mesRef, instanceId: inst[0] as string, valorSugerido: confirmado ?? padrao, jaConfirmado: confirmado != null }
}

export function setInstanceStatus(id: string, status: ExpenseInstance['status']): void {
  exec('UPDATE expense_instances SET status = ? WHERE id = ?', [status, id])
  logAudit('expense_instances', id, 'update', { status })
  bump()
}

export function deleteInstance(id: string): void {
  exec('DELETE FROM expense_instances WHERE id = ?', [id])
  logAudit('expense_instances', id, 'delete')
  bump()
}

// ---------- Receitas ----------

export interface Income {
  id: string
  descricao: string
  mesRef: string
  valorPrevisto: number | null
  valorEfetivo: number | null
  recorrente: boolean
  /** variável pede confirmação do valor recebido; fixa é confirmada automaticamente quando o mês chega */
  valorVariavel: boolean
  /** template de origem se for recorrente; null = avulsa */
  provisionedIncomeId: string | null
}

/**
 * Materializa as receitas recorrentes (provisioned_incomes) no mês, respeitando a vigência
 * (mes_inicio..mes_fim) e o status ativo. Idempotente. Retorna quantas criou.
 */
function materializeMonthIncomes(mesRef: string): number {
  const rows = exec(
    `SELECT p.id, p.descricao, p.valor_previsto, p.valor_variavel FROM provisioned_incomes p
     WHERE p.ativo = 1
       AND (p.mes_inicio IS NULL OR ? >= p.mes_inicio)
       AND (p.mes_fim IS NULL OR ? <= p.mes_fim)
       AND NOT EXISTS (SELECT 1 FROM incomes i WHERE i.provisioned_income_id = p.id AND i.mes_ref = ?)`,
    [mesRef, mesRef, mesRef],
  )
  for (const r of rows) {
    const fixa = !r[3]
    // receita fixa já chega confirmada no valor previsto se o mês já chegou (não pede confirmação)
    const efetivo = fixa && mesRef <= currentMonth() ? (r[2] as number) : null
    exec(
      `INSERT INTO incomes (id, descricao, mes_ref, valor_previsto, valor_efetivo, confirmado_em, recorrente, valor_variavel, provisioned_income_id)
       VALUES (?,?,?,?,?,?,1,?,?)`,
      [uid(), r[1], mesRef, r[2], efetivo, efetivo != null ? new Date().toISOString() : null, r[3], r[0]],
    )
  }
  // confirma automaticamente as receitas fixas (recorrentes ou avulsas) cujo mês já chegou
  autoConfirmFixedIncomes()
  if (rows.length) {
    logAudit('incomes', null, 'insert', { mesRef, geradas: rows.length })
  }
  return rows.length
}

export function ensureMonthIncomes(mesRef: string): number {
  const created = transaction(() => materializeMonthIncomes(mesRef))
  // autoConfirmFixedIncomes também pode ter atualizado ocorrências já existentes.
  bump()
  return created
}

/**
 * Receita fixa não pede confirmação: quando o mês de referência já chegou, o efetivo passa a
 * valer o previsto automaticamente. Mantém o histórico (efetivo definido) para o corte de
 * remoção da recorrência funcionar igual ao das despesas. Idempotente.
 */
export function autoConfirmFixedIncomes(): void {
  exec(
    `UPDATE incomes SET valor_efetivo = valor_previsto, confirmado_em = COALESCE(confirmado_em, ?)
     WHERE valor_variavel = 0 AND valor_efetivo IS NULL AND valor_previsto IS NOT NULL AND mes_ref <= ?`,
    [new Date().toISOString(), currentMonth()],
  )
}

export function listIncomes(mesRef: string): Income[] {
  return exec(
    'SELECT id, descricao, mes_ref, valor_previsto, valor_efetivo, recorrente, valor_variavel, provisioned_income_id FROM incomes WHERE mes_ref = ? ORDER BY descricao',
    [mesRef],
  ).map((r) => ({
    id: r[0] as string,
    descricao: r[1] as string,
    mesRef: r[2] as string,
    valorPrevisto: r[3] as number | null,
    valorEfetivo: r[4] as number | null,
    recorrente: !!r[5],
    valorVariavel: !!r[6],
    provisionedIncomeId: r[7] as string | null,
  }))
}

export interface NewIncome {
  id?: string
  descricao: string
  mesRef: string
  valorPrevisto: number
  recorrente: boolean
  /** variável pede confirmação; fixa é confirmada automaticamente. Default: fixa */
  valorVariavel?: boolean
  /** prazo final da recorrência ('YYYY-MM'); null/ausente = sem prazo */
  mesFim?: string | null
}

export function saveIncome(i: NewIncome): string {
  const variavel = i.valorVariavel ?? false
  const id = transaction(() => {
    if (i.id) {
      exec('UPDATE incomes SET descricao=?, valor_previsto=?, recorrente=?, valor_variavel=? WHERE id=?', [
        i.descricao,
        i.valorPrevisto,
        i.recorrente ? 1 : 0,
        variavel ? 1 : 0,
        i.id,
      ])
      logAudit('incomes', i.id, 'update', i)
      return i.id
    }
    if (i.recorrente) {
      // cria o template recorrente (vigência do mês informado até o prazo final) e materializa a 1ª ocorrência
      const provId = uid()
      exec(
        'INSERT INTO provisioned_incomes (id, descricao, valor_previsto, valor_variavel, ativo, mes_inicio, mes_fim) VALUES (?,?,?,?,1,?,?)',
        [provId, i.descricao, i.valorPrevisto, variavel ? 1 : 0, i.mesRef, i.mesFim ?? null],
      )
      logAudit('provisioned_incomes', provId, 'insert', i)
      materializeMonthIncomes(i.mesRef)
      return provId
    }
    // receita avulsa de um mês — fixa já chega confirmada se o mês de referência já chegou
    const oneOffId = uid()
    const efetivo = !variavel && i.mesRef <= currentMonth() ? i.valorPrevisto : null
    exec(
      'INSERT INTO incomes (id, descricao, mes_ref, valor_previsto, valor_efetivo, confirmado_em, recorrente, valor_variavel) VALUES (?,?,?,?,?,?,0,?)',
      [
        oneOffId,
        i.descricao,
        i.mesRef,
        i.valorPrevisto,
        efetivo,
        efetivo != null ? new Date().toISOString() : null,
        variavel ? 1 : 0,
      ],
    )
    logAudit('incomes', oneOffId, 'insert', i)
    return oneOffId
  })
  bump()
  return id
}

export function confirmIncome(id: string, valorEfetivo: number): void {
  exec('UPDATE incomes SET valor_efetivo = ?, confirmado_em = ? WHERE id = ?', [valorEfetivo, new Date().toISOString(), id])
  logAudit('incomes', id, 'update', { valorEfetivo })
  bump()
}

export function deleteIncome(id: string): void {
  exec('DELETE FROM incomes WHERE id = ?', [id])
  logAudit('incomes', id, 'delete')
  bump()
}

/**
 * Cancela uma receita recorrente a partir do mês de referência (espelha endProvisioned):
 * a ocorrência do mês pedido é excluída MESMO se já confirmada (o usuário mandou excluir
 * exatamente ela); nos meses posteriores saem apenas as ainda não confirmadas — recebimentos
 * já confirmados são histórico e ficam. Meses anteriores não são tocados.
 */
export function endProvisionedIncome(provId: string, refMes: string): void {
  transaction(() => {
    exec('DELETE FROM incomes WHERE provisioned_income_id = ? AND mes_ref = ?', [provId, refMes])
    exec('DELETE FROM incomes WHERE provisioned_income_id = ? AND mes_ref > ? AND valor_efetivo IS NULL', [provId, refMes])
    exec('UPDATE provisioned_incomes SET ativo = 0, mes_fim = ? WHERE id = ?', [addMonths(refMes, -1), provId])
    logAudit('provisioned_incomes', provId, 'update', { encerradaAte: addMonths(refMes, -1) })
  })
  bump()
}

/** Remove uma receita: encerra a série a partir do mês da ocorrência (recorrente) ou exclui a avulsa. */
export function removeIncome(income: Income): void {
  if (income.provisionedIncomeId) endProvisionedIncome(income.provisionedIncomeId, income.mesRef)
  else deleteIncome(income.id)
}

// ---------- Investimentos ----------

export interface Investment {
  id: string
  instituicao: string
  tipo: 'renda_fixa' | 'renda_variavel' | 'fundos' | 'cripto' | 'outro'
  indexador: string | null
  valorAportado: number
  valorAtual: number | null
  dataAporte: string | null
  dataPrevistaResgate: string | null
  observacao: string | null
}

export const TIPO_INVESTIMENTO: Record<Investment['tipo'], string> = {
  renda_fixa: 'Renda fixa',
  renda_variavel: 'Renda variável',
  fundos: 'Fundos',
  cripto: 'Cripto',
  outro: 'Outro',
}

export function listInvestments(): Investment[] {
  return exec(
    'SELECT id, instituicao, tipo, indexador, valor_aportado, valor_atual, data_aporte, data_prevista_resgate, observacao FROM investments ORDER BY instituicao',
  ).map((r) => ({
    id: r[0] as string,
    instituicao: r[1] as string,
    tipo: r[2] as Investment['tipo'],
    indexador: r[3] as string | null,
    valorAportado: r[4] as number,
    valorAtual: r[5] as number | null,
    dataAporte: r[6] as string | null,
    dataPrevistaResgate: r[7] as string | null,
    observacao: r[8] as string | null,
  }))
}

export function saveInvestment(inv: Omit<Investment, 'id'> & { id?: string }): string {
  const id = inv.id ?? uid()
  if (inv.id) {
    exec(
      `UPDATE investments SET instituicao=?, tipo=?, indexador=?, valor_aportado=?, valor_atual=?, data_aporte=?, data_prevista_resgate=?, observacao=? WHERE id=?`,
      [inv.instituicao, inv.tipo, inv.indexador, inv.valorAportado, inv.valorAtual, inv.dataAporte, inv.dataPrevistaResgate, inv.observacao, id],
    )
    logAudit('investments', id, 'update', inv)
  } else {
    exec(
      `INSERT INTO investments (id, instituicao, tipo, indexador, valor_aportado, valor_atual, data_aporte, data_prevista_resgate, observacao) VALUES (?,?,?,?,?,?,?,?,?)`,
      [id, inv.instituicao, inv.tipo, inv.indexador, inv.valorAportado, inv.valorAtual, inv.dataAporte, inv.dataPrevistaResgate, inv.observacao],
    )
    logAudit('investments', id, 'insert', inv)
  }
  bump()
  return id
}

export function deleteInvestment(id: string): boolean {
  const n = exec('SELECT COUNT(*) FROM goal_investments WHERE investment_id = ?', [id])[0][0] as number
  if (n > 0) return false
  exec('DELETE FROM investments WHERE id = ?', [id])
  logAudit('investments', id, 'delete')
  bump()
  return true
}

// ---------- Metas ----------

export interface GoalLink {
  investmentId: string
  instituicao: string
  percentual: number
  valorAtual: number
}

export interface Goal {
  id: string
  descricao: string
  valorAlvo: number
  dataAlvo: string | null
  status: 'ativa' | 'concluida' | 'cancelada'
  links: GoalLink[]
  /** Σ valor atual dos investimentos vinculados × % alocada */
  valorAlcancado: number
}

export function listGoals(): Goal[] {
  const goals = exec("SELECT id, descricao, valor_alvo, data_alvo, status FROM goals WHERE status <> 'cancelada' ORDER BY data_alvo").map(
    (r) => ({
      id: r[0] as string,
      descricao: r[1] as string,
      valorAlvo: r[2] as number,
      dataAlvo: r[3] as string | null,
      status: r[4] as Goal['status'],
      links: [] as GoalLink[],
      valorAlcancado: 0,
    }),
  )
  for (const g of goals) {
    g.links = exec(
      `SELECT gi.investment_id, i.instituicao, gi.percentual, COALESCE(i.valor_atual, i.valor_aportado)
       FROM goal_investments gi JOIN investments i ON i.id = gi.investment_id WHERE gi.goal_id = ?`,
      [g.id],
    ).map((r) => ({
      investmentId: r[0] as string,
      instituicao: r[1] as string,
      percentual: r[2] as number,
      valorAtual: r[3] as number,
    }))
    g.valorAlcancado = Math.round(g.links.reduce((s, l) => s + (l.valorAtual * l.percentual) / 100, 0))
  }
  return goals
}

export function saveGoal(g: { id?: string; descricao: string; valorAlvo: number; dataAlvo: string | null }): string {
  const id = g.id ?? uid()
  if (g.id) {
    exec('UPDATE goals SET descricao=?, valor_alvo=?, data_alvo=? WHERE id=?', [g.descricao, g.valorAlvo, g.dataAlvo, id])
    logAudit('goals', id, 'update', g)
  } else {
    exec("INSERT INTO goals (id, descricao, valor_alvo, data_alvo, status) VALUES (?,?,?,?,'ativa')", [
      id,
      g.descricao,
      g.valorAlvo,
      g.dataAlvo,
    ])
    logAudit('goals', id, 'insert', g)
  }
  bump()
  return id
}

export function setGoalStatus(id: string, status: Goal['status']): void {
  exec('UPDATE goals SET status = ? WHERE id = ?', [status, id])
  logAudit('goals', id, 'update', { status })
  bump()
}

export function deleteGoal(id: string): void {
  transaction(() => {
    exec('DELETE FROM goal_investments WHERE goal_id = ?', [id])
    exec('DELETE FROM goals WHERE id = ?', [id])
    logAudit('goals', id, 'delete')
  })
  bump()
}

/** % de um investimento já alocada em outras metas (para não contar o mesmo dinheiro duas vezes). */
export function allocatedPercent(investmentId: string, exceptGoalId?: string): number {
  return (exec(
    `SELECT COALESCE(SUM(gi.percentual), 0) FROM goal_investments gi
     JOIN goals g ON g.id = gi.goal_id AND g.status = 'ativa'
     WHERE gi.investment_id = ? AND gi.goal_id <> COALESCE(?, '')`,
    [investmentId, exceptGoalId ?? null],
  )[0][0] ?? 0) as number
}

export function linkGoalInvestment(goalId: string, investmentId: string, percentual: number): string | null {
  const error = transaction(() => {
    const livre = 100 - allocatedPercent(investmentId, goalId)
    if (percentual > livre) return `Apenas ${livre}% deste investimento está livre (o resto já está alocado em outras metas).`
    exec('DELETE FROM goal_investments WHERE goal_id = ? AND investment_id = ?', [goalId, investmentId])
    exec('INSERT INTO goal_investments (goal_id, investment_id, percentual) VALUES (?,?,?)', [goalId, investmentId, percentual])
    logAudit('goal_investments', `${goalId}:${investmentId}`, 'insert', { percentual })
    return null
  })
  if (!error) bump()
  return error
}

export function unlinkGoalInvestment(goalId: string, investmentId: string): void {
  exec('DELETE FROM goal_investments WHERE goal_id = ? AND investment_id = ?', [goalId, investmentId])
  logAudit('goal_investments', `${goalId}:${investmentId}`, 'delete')
  bump()
}

// ---------- Categorias e aprendizado local ----------

const DEFAULT_CATEGORIES = ['Mercado', 'Alimentação', 'Transporte', 'Saúde', 'Casa', 'Assinaturas', 'Lazer', 'Vestuário', 'Educação', 'Outros']

export interface Category {
  id: string
  nome: string
}

/** Cria as categorias padrão uma única vez (idempotente). */
export function ensureDefaultCategories(): void {
  const n = exec('SELECT COUNT(*) FROM categories')[0][0] as number
  if (n > 0) return
  transaction(() => {
    for (const nome of DEFAULT_CATEGORIES) {
      exec('INSERT INTO categories (id, nome) VALUES (?, ?)', [uid(), nome])
    }
  })
  bump()
}

export function listCategories(): Category[] {
  return exec('SELECT id, nome FROM categories ORDER BY nome').map((r) => ({ id: r[0] as string, nome: r[1] as string }))
}

export function normMerchant(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** Edita a descrição de um lançamento de cartão (inclusive após o lançamento). */
export function setExpenseDescription(expenseId: string, descricao: string | null): void {
  exec('UPDATE card_expenses SET descricao = ? WHERE id = ?', [descricao, expenseId])
  logAudit('card_expenses', expenseId, 'update', { descricao })
  bump()
}

/**
 * Atribui categoria a um lançamento e aprende a regra: próximos lançamentos/importações
 * do mesmo estabelecimento são categorizados automaticamente.
 */
export function setExpenseCategory(expenseId: string, categoriaId: string | null): void {
  transaction(() => {
    exec('UPDATE card_expenses SET categoria_id = ? WHERE id = ?', [categoriaId, expenseId])
    const estab = exec('SELECT estabelecimento FROM card_expenses WHERE id = ?', [expenseId])[0]?.[0] as
      | string
      | undefined
    if (estab) {
      const padrao = normMerchant(estab)
      exec('DELETE FROM merchant_rules WHERE padrao = ?', [padrao])
      if (categoriaId) {
        exec('INSERT INTO merchant_rules (id, padrao, categoria_id) VALUES (?,?,?)', [uid(), padrao, categoriaId])
        reapplyRules() // aplica retroativamente aos lançamentos sem categoria que casem com as regras
      }
    }
    logAudit('card_expenses', expenseId, 'update', { categoriaId })
  })
  bump()
}

/**
 * Categoria sugerida pelas regras aprendidas.
 * Passe 1: containment integral (regras específicas ganham).
 * Passe 2: token significativo (≥5 letras) da regra presente no alvo — cobre variantes
 * como "Nuvem Modelo" ↔ "MODELO COM BR CIDADE".
 */
export function autoCategorize(estabelecimento: string): string | null {
  const alvo = normMerchant(estabelecimento)
  if (!alvo) return null
  const rules = exec('SELECT padrao, categoria_id FROM merchant_rules') as Array<[string, string]>
  for (const [padrao, cat] of rules) {
    if (alvo === padrao || alvo.includes(padrao) || padrao.includes(alvo)) return cat
  }
  const alvoTokens = alvo.split(' ')
  for (const [padrao, cat] of rules) {
    const tokens = padrao.split(' ').filter((t) => t.length >= 5)
    if (tokens.some((t) => alvoTokens.some((a) => a === t || a.includes(t)))) return cat
  }
  return null
}

/** Reaplica todas as regras aos lançamentos ainda sem categoria. */
export function reapplyRules(): number {
  let n = 0
  for (const row of exec('SELECT id, estabelecimento FROM card_expenses WHERE categoria_id IS NULL')) {
    const cat = autoCategorize(row[1] as string)
    if (cat) {
      exec('UPDATE card_expenses SET categoria_id = ? WHERE id = ?', [cat, row[0]])
      n++
    }
  }
  return n
}

// ---------- Alertas ----------

export interface Alert {
  id: string
  tipo: string
  mensagem: string
  status: 'pendente' | 'resolvido' | 'ignorado'
}

export function listPendingAlerts(): Alert[] {
  return exec("SELECT id, tipo, mensagem, status FROM alerts WHERE status = 'pendente' ORDER BY rowid DESC").map((r) => ({
    id: r[0] as string,
    tipo: r[1] as string,
    mensagem: r[2] as string,
    status: r[3] as Alert['status'],
  }))
}

export function setAlertStatus(id: string, status: 'resolvido' | 'ignorado'): void {
  exec('UPDATE alerts SET status = ? WHERE id = ?', [status, id])
  logAudit('alerts', id, 'update', { status })
  bump()
}

/** Lembretes calculados na hora (não persistem): fatura vencida sem arquivo, variáveis e receitas a confirmar. */
export function computedReminders(mesRef: string): string[] {
  const out: string[] = []
  const today = new Date().toISOString().slice(0, 10)
  if (mesRef === today.slice(0, 7)) {
    const dia = Number(today.slice(8, 10))
    for (const c of listCards()) {
      if (!c.diaVencimento || c.diaVencimento > dia) continue
      const fechada = exec(
        "SELECT 1 FROM invoices WHERE card_id = ? AND mes_ref = ? AND status IN ('fechada','paga') AND total_fatura IS NOT NULL",
        [c.id, mesRef],
      ).length
      const temImport = exec("SELECT 1 FROM import_batches WHERE card_id = ? AND banco LIKE 'fatura:%'", [c.id]).length
      if (!fechada && !temImport) {
        out.push(`A fatura do ${c.nome} venceu dia ${c.diaVencimento} — abra o cartão e envie a fatura (PDF/CSV) para fechar o mês.`)
      }
    }
  }
  for (const i of listInstances(mesRef)) {
    if (i.valorVariavel && i.status === 'previsto') out.push(`Confirme o valor real de "${i.descricao}" antes do vencimento.`)
  }
  for (const inc of listIncomes(mesRef)) {
    if (inc.valorVariavel && inc.valorEfetivo == null) out.push(`Confirme o valor recebido de "${inc.descricao}".`)
  }
  return out
}

// ---------- Faturas (status de pagamento por cartão/mês) ----------

export interface InvoiceStatus {
  status: 'aberta' | 'fechada' | 'paga'
  valorPago: number | null
}

export function invoiceStatusMap(mesRef: string): Map<string, InvoiceStatus> {
  const m = new Map<string, InvoiceStatus>()
  for (const r of exec('SELECT card_id, status, valor_pago FROM invoices WHERE mes_ref = ?', [mesRef])) {
    m.set(r[0] as string, { status: r[1] as InvoiceStatus['status'], valorPago: r[2] as number | null })
  }
  return m
}

export interface ProcessedInvoice {
  /** total oficial lido do arquivo */
  totalFatura: number
  vencimento: string | null
  status: 'fechada' | 'paga'
}

/**
 * Fatura cujo PDF/CSV daquele mês já foi processado: tem o total oficial do arquivo
 * (só a importação grava total_fatura) e está fechada/paga. null = ainda não processada.
 */
export function processedInvoice(cardId: string, mesRef: string): ProcessedInvoice | null {
  const r = exec(
    "SELECT total_fatura, vencimento, status FROM invoices WHERE card_id = ? AND mes_ref = ? AND total_fatura IS NOT NULL AND status IN ('fechada','paga')",
    [cardId, mesRef],
  )[0]
  if (!r) return null
  return { totalFatura: r[0] as number, vencimento: r[1] as string | null, status: r[2] as ProcessedInvoice['status'] }
}

/** Conjunto de cartões cuja fatura (PDF/CSV) daquele mês já foi processada — para flags na lista. */
export function processedInvoiceCards(mesRef: string): Set<string> {
  const s = new Set<string>()
  for (const r of exec(
    "SELECT card_id FROM invoices WHERE mes_ref = ? AND total_fatura IS NOT NULL AND status IN ('fechada','paga')",
    [mesRef],
  )) {
    s.add(r[0] as string)
  }
  return s
}

export function setInvoicePaid(cardId: string, mesRef: string, paga: boolean, valorPago: number | null): void {
  transaction(() => {
    const exists = exec('SELECT id FROM invoices WHERE card_id = ? AND mes_ref = ?', [cardId, mesRef])
    if (exists.length) {
      exec('UPDATE invoices SET status = ?, valor_pago = ?, pago_em = ? WHERE id = ?', [
        paga ? 'paga' : 'aberta',
        valorPago,
        paga ? new Date().toISOString() : null,
        exists[0][0],
      ])
      logAudit('invoices', exists[0][0] as string, 'update', { paga, valorPago })
    } else {
      const id = uid()
      exec('INSERT INTO invoices (id, card_id, mes_ref, status, valor_pago, pago_em) VALUES (?,?,?,?,?,?)', [
        id,
        cardId,
        mesRef,
        paga ? 'paga' : 'aberta',
        valorPago,
        paga ? new Date().toISOString() : null,
      ])
      logAudit('invoices', id, 'insert', { cardId, mesRef, paga })
    }
  })
  bump()
}
