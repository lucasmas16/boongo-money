/**
 * Plano e aplicação da importação de extrato de conta.
 * Regras: deduplica por conta (dedupKey = FITID/hash), agrupa por mês, marca o mês como
 * completo/pendente (extrato até o fim do mês?) e atualiza o saldo da conta apenas quando o
 * extrato for igual ou mais novo que o último saldo conhecido. Suspeitos viram alerta no Fechamento.
 */
import { bump, logAudit, uid } from '../../data/live'
import { exec, transaction } from '../../db/database'
import { monthDay } from '../months'
import type { AccountStatement, AccountTx } from './accountStatement'

export interface AccountImportRow {
  tx: AccountTx
  mesRef: string
  duplicate: boolean
}

export interface AccountImportMonth {
  mesRef: string
  completo: boolean
  novos: number
  entradas: number
  saidas: number
}

export interface AccountImportPlan {
  accountId: string
  fileHash: string
  statement: AccountStatement
  rows: AccountImportRow[]
  months: AccountImportMonth[]
  novos: number
  duplicados: number
  suspeitos: number
  /** saldo (centavos) a gravar na conta, ou null se o extrato for mais antigo que o saldo atual */
  saldoAplicar: number | null
  saldoData: string | null
  alreadyImported: boolean
}

export interface AccountImportResult {
  alreadyImported: boolean
  inserted: number
  duplicates: number
  suspeitos: number
  monthsPending: number
  monthsComplete: number
  saldoAtualizado: boolean
}

function minIso(a: string | null, b: string | null): string | null {
  if (!a) return b
  if (!b) return a
  return a < b ? a : b
}
function maxIso(a: string | null, b: string | null): string | null {
  if (!a) return b
  if (!b) return a
  return a > b ? a : b
}

function mesRefOf(tx: AccountTx, st: AccountStatement): string {
  return (tx.data ?? st.dtEnd ?? st.ledgerBalDate ?? '').slice(0, 7)
}

export function buildAccountImportPlan(accountId: string, st: AccountStatement, fileHash: string): AccountImportPlan {
  // dedup por arquivo + conta: o mesmo arquivo numa conta recriada/diferente processa normalmente
  const alreadyImported =
    exec('SELECT id FROM import_batches WHERE file_hash = ? AND account_id = ?', [fileHash, accountId]).length > 0
  const existingKeys = new Set(
    exec('SELECT dedup_key FROM account_transactions WHERE account_id = ?', [accountId]).map((r) => r[0] as string),
  )
  const seen = new Set<string>()
  const rows: AccountImportRow[] = []
  for (const tx of st.transactions) {
    const mesRef = mesRefOf(tx, st)
    if (!mesRef) continue // sem data e sem período → não dá para arquivar por mês
    const duplicate = existingKeys.has(tx.dedupKey) || seen.has(tx.dedupKey)
    if (!duplicate) seen.add(tx.dedupKey)
    rows.push({ tx, mesRef, duplicate })
  }

  const monthsMap = new Map<string, AccountImportMonth>()
  for (const r of rows) {
    let m = monthsMap.get(r.mesRef)
    if (!m) {
      // mês é "completo" quando o extrato cobre até o último dia do mês
      const completo = !!st.dtEnd && st.dtEnd >= monthDay(r.mesRef, 31)
      m = { mesRef: r.mesRef, completo, novos: 0, entradas: 0, saidas: 0 }
      monthsMap.set(r.mesRef, m)
    }
    if (!r.duplicate) {
      m.novos++
      if (r.tx.valor >= 0) m.entradas += r.tx.valor
      else m.saidas += -r.tx.valor
    }
  }
  const months = [...monthsMap.values()].sort((a, b) => a.mesRef.localeCompare(b.mesRef))
  const novos = rows.filter((r) => !r.duplicate).length
  const suspeitos = rows.filter((r) => !r.duplicate && r.tx.suspeito).length

  // saldo: aplica só se o extrato for igual ou mais novo que o último saldo conhecido da conta
  const saldoData = st.ledgerBalDate ?? st.dtEnd
  const prevSaldoData = exec('SELECT saldo_data FROM accounts WHERE id = ?', [accountId])[0]?.[0] as string | null
  const saldoAplicar =
    st.ledgerBal != null && (!prevSaldoData || (saldoData ?? '') >= prevSaldoData) ? st.ledgerBal : null

  return {
    accountId,
    fileHash,
    statement: st,
    rows,
    months,
    novos,
    duplicados: rows.length - novos,
    suspeitos,
    saldoAplicar,
    saldoData: saldoAplicar != null ? saldoData : null,
    alreadyImported,
  }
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

export function applyAccountImport(plan: AccountImportPlan): AccountImportResult {
  const result = transaction(() => applyAccountImportAtomic(plan))
  if (!result.alreadyImported) bump()
  return result
}

function applyAccountImportAtomic(plan: AccountImportPlan): AccountImportResult {
  const r: AccountImportResult = {
    alreadyImported: false,
    inserted: 0,
    duplicates: 0,
    suspeitos: 0,
    monthsPending: 0,
    monthsComplete: 0,
    saldoAtualizado: false,
  }
  if (exec('SELECT id FROM import_batches WHERE file_hash = ? AND account_id = ?', [plan.fileHash, plan.accountId]).length) {
    return { ...r, alreadyImported: true }
  }
  const now = new Date().toISOString()
  const st = plan.statement
  const banco = exec('SELECT banco FROM accounts WHERE id = ?', [plan.accountId])[0]?.[0] as string

  const inserted = new Set<string>()
  for (const row of plan.rows) {
    if (row.duplicate || inserted.has(row.tx.dedupKey)) {
      r.duplicates++
      continue
    }
    inserted.add(row.tx.dedupKey)
    exec(
      `INSERT OR IGNORE INTO account_transactions
         (id, account_id, mes_ref, data, descricao, valor, tipo, fitid, dedup_key, saldo_apos, suspeito, origem, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        uid(),
        plan.accountId,
        row.mesRef,
        row.tx.data,
        row.tx.descricao,
        row.tx.valor,
        row.tx.tipo,
        row.tx.fitid,
        row.tx.dedupKey,
        row.tx.saldoApos,
        row.tx.suspeito ? 1 : 0,
        'import',
        now,
      ],
    )
    const wasInserted = exec('SELECT changes()')[0]?.[0] === 1
    if (!wasInserted) {
      r.duplicates++
      continue
    }
    r.inserted++
    if (row.tx.suspeito) r.suspeitos++
  }

  // status por mês (completo/pendente) — mantém "completo" já conquistado e amplia o período coberto
  for (const m of plan.months) {
    const existing = exec(
      'SELECT id, dt_start, dt_end, completo FROM account_statements WHERE account_id = ? AND mes_ref = ?',
      [plan.accountId, m.mesRef],
    )[0]
    if (existing) {
      const completo = !!existing[3] || m.completo
      exec(
        'UPDATE account_statements SET dt_start = ?, dt_end = ?, completo = ?, saldo = COALESCE(?, saldo), saldo_data = COALESCE(?, saldo_data), atualizado_em = ? WHERE id = ?',
        [
          minIso(existing[1] as string | null, st.dtStart),
          maxIso(existing[2] as string | null, st.dtEnd),
          completo ? 1 : 0,
          plan.saldoAplicar,
          plan.saldoData,
          now,
          existing[0],
        ],
      )
      if (completo) r.monthsComplete++
      else r.monthsPending++
    } else {
      exec(
        'INSERT INTO account_statements (id, account_id, mes_ref, dt_start, dt_end, completo, saldo, saldo_data, atualizado_em) VALUES (?,?,?,?,?,?,?,?,?)',
        [uid(), plan.accountId, m.mesRef, st.dtStart, st.dtEnd, m.completo ? 1 : 0, plan.saldoAplicar, plan.saldoData, now],
      )
      if (m.completo) r.monthsComplete++
      else r.monthsPending++
    }
  }

  // saldo da conta atualizado a partir do extrato
  if (plan.saldoAplicar != null) {
    exec('UPDATE accounts SET saldo = ?, saldo_data = ? WHERE id = ?', [plan.saldoAplicar, plan.saldoData, plan.accountId])
    r.saldoAtualizado = true
  }

  // suspeitos viram um alerta agregado no Fechamento
  if (r.suspeitos > 0) {
    addAlert(
      'suspeito',
      `conta:${plan.accountId}`,
      `O extrato de ${banco} trouxe ${r.suspeitos} lançamento(s) suspeito(s) (taxas, juros, seguros, saques). Confira na aba Contas.`,
    )
  }

  // O hash é único dentro desta conta; a pré-checagem no início da transação evita repetição.
  exec('INSERT INTO import_batches (id, file_hash, banco, card_id, account_id, imported_at, resultado) VALUES (?,?,?,?,?,?,?)', [
    uid(),
    plan.fileHash,
    `extrato:${st.bank ?? st.source}`,
    null,
    plan.accountId,
    now,
    JSON.stringify(r),
  ])
  logAudit('account_transactions', plan.accountId, 'insert', { extrato: st.source, ...r })
  return r
}
