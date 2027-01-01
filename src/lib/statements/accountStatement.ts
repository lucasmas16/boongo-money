/**
 * Extrato de conta corrente — normaliza OFX (universal), CSV (Nubank e Inter) e PDF (best-effort).
 * Convenção: valor com sinal natural do extrato (+ entrada, − saída), em centavos.
 * Deduplicação por conta via <FITID> (OFX) ou hash(data|valor|descrição) nos demais formatos.
 * 100% local e determinístico.
 */
import { ofxBank, parseOfx } from './ofx'
import { brDate, brl, type BankId, type ExtractedDoc } from './types'

export interface AccountTx {
  data: string | null
  descricao: string
  /** centavos com sinal: + entrada, − saída */
  valor: number
  tipo: string | null
  fitid: string | null
  saldoApos: number | null
  suspeito: boolean
  /** chave de dedup por conta */
  dedupKey: string
}

export interface AccountStatement {
  source: 'ofx' | 'csv' | 'pdf'
  bank: BankId | null
  acctId: string | null
  dtStart: string | null
  dtEnd: string | null
  /** saldo do extrato (LEDGERBAL/rodapé) em centavos e a data de referência */
  ledgerBal: number | null
  ledgerBalDate: string | null
  transactions: AccountTx[]
  warnings: string[]
}

/** Taxas, seguros, juros, saques — lançamentos que merecem conferência. */
const SUSPEITO_RE = /juros|tarifa|\biof\b|anuidade|multa|\bmora\b|rotativo|\bsaque\b|seguro|cart[aã]o\s*protegido|encargo/i

function isSuspect(desc: string): boolean {
  return SUSPEITO_RE.test(desc)
}

/** Hash não-criptográfico (djb2) — suficiente para deduplicar linhas sem FITID. */
function simpleHash(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

function dedupFor(fitid: string | null, data: string | null, valor: number, descricao: string): string {
  return fitid ? `ofx:${fitid}:${valor}` : `h:${simpleHash(`${data ?? ''}|${valor}|${descricao}`)}`
}

/** "-12,34" | "1.234,56" | "-50.00" → centavos (tenta BR, cai para ponto decimal). */
function flexAmount(s: string): number | null {
  const br = brl(s)
  if (br != null) return br
  const t = s.trim().replace(/[R$\s]/g, '')
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null
  return Math.round(Number(t) * 100)
}

function toIso(s: string): string | null {
  const t = s.trim()
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10)
  return brDate(t)
}

/** Divide uma linha respeitando aspas, com o delimitador informado (',' ou ';'). */
function splitDelim(line: string, delim: string): string[] {
  const out: string[] = []
  let cur = ''
  let q = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (q) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"'
        i++
      } else if (c === '"') q = false
      else cur += c
    } else if (c === '"') q = true
    else if (c === delim) {
      out.push(cur)
      cur = ''
    } else cur += c
  }
  out.push(cur)
  return out
}

export function parseAccountStatement(doc: ExtractedDoc): AccountStatement {
  if (doc.kind === 'ofx') return parseOfxAccount(doc)
  if (doc.kind === 'csv') return parseCsvAccount(doc)
  return parsePdfAccount(doc)
}

// ---------- OFX (universal) ----------

function parseOfxAccount(doc: ExtractedDoc): AccountStatement {
  const ofx = parseOfx(doc.fullText)
  if (!ofx) throw new Error('Arquivo OFX inválido ou não reconhecido.')
  const warnings: string[] = []
  if (ofx.kind === 'credit')
    warnings.push('Este OFX é de fatura de cartão, não de conta. Use a aba Cartões para importar faturas.')
  const transactions: AccountTx[] = ofx.transactions.map((t) => {
    const descricao = (t.memo ?? t.name ?? '').trim() || 'Lançamento'
    return {
      data: t.data,
      descricao,
      valor: t.valor,
      tipo: t.type || null,
      fitid: t.fitid,
      saldoApos: null,
      suspeito: isSuspect(descricao),
      dedupKey: dedupFor(t.fitid, t.data, t.valor, descricao),
    }
  })
  return {
    source: 'ofx',
    bank: ofxBank(ofx),
    acctId: ofx.acctId,
    dtStart: ofx.dtStart,
    dtEnd: ofx.dtEnd,
    ledgerBal: ofx.ledgerBal,
    ledgerBalDate: ofx.ledgerBalDate,
    transactions,
    warnings,
  }
}

// ---------- CSV (Nubank e Inter) ----------

function parseCsvAccount(doc: ExtractedDoc): AccountStatement {
  const lines = doc.pages[0]
  const head = doc.fullText.toLowerCase()
  if (/data\s*,\s*valor\s*,\s*identificador/i.test(lines[0] ?? '')) return parseNubankContaCsv(lines)
  if (head.includes('extrato conta corrente') || /data\s*lan[cç]amento\s*;/i.test(head)) return parseInterContaCsv(lines)
  throw new Error('CSV de extrato não reconhecido. Use o OFX (.ofx) para qualquer banco.')
}

/** Nubank conta: cabeçalho "Data,Valor,Identificador,Descrição". */
function parseNubankContaCsv(lines: string[]): AccountStatement {
  const txs: AccountTx[] = []
  for (const line of lines.slice(1)) {
    const [data, valorRaw, ident, ...descParts] = splitDelim(line, ',')
    if (!data || !valorRaw) continue
    const valor = flexAmount(valorRaw)
    if (valor == null) continue
    const descricao = descParts.join(',').trim() || 'Lançamento'
    const iso = toIso(data)
    txs.push({
      data: iso,
      descricao,
      valor,
      tipo: null,
      fitid: ident?.trim() || null,
      saldoApos: null,
      suspeito: isSuspect(descricao),
      dedupKey: dedupFor(ident?.trim() || null, iso, valor, descricao),
    })
  }
  return statementFromTxs('csv', 'nubank', txs)
}

/** Inter conta: preâmbulo + "Data Lançamento;Histórico;Descrição;Valor;Saldo" (delimitador ';'). */
function parseInterContaCsv(lines: string[]): AccountStatement {
  const txs: AccountTx[] = []
  let ledgerBal: number | null = null
  let ledgerBalDate: string | null = null
  let dtStart: string | null = null
  let dtEnd: string | null = null
  let started = false
  for (const line of lines) {
    const low = line.toLowerCase()
    if (low.startsWith('saldo ;') || low.startsWith('saldo;')) ledgerBal = flexAmount(splitDelim(line, ';')[1] ?? '')
    const per = line.match(/(\d{2}\/\d{2}\/\d{4})\s*a\s*(\d{2}\/\d{2}\/\d{4})/)
    if (per) {
      dtStart = brDate(per[1])
      dtEnd = brDate(per[2])
    }
    if (/data\s*lan[cç]amento\s*;/i.test(low)) {
      started = true
      continue
    }
    if (!started) continue
    const f = splitDelim(line, ';')
    if (f.length < 4) continue
    const iso = toIso(f[0])
    if (!iso) continue
    const valor = flexAmount(f[3])
    if (valor == null) continue
    const historico = (f[1] ?? '').trim()
    const nome = (f[2] ?? '').trim()
    const descricao = [historico, nome].filter(Boolean).join(' — ') || 'Lançamento'
    const saldoApos = f[4] != null ? flexAmount(f[4]) : null
    txs.push({
      data: iso,
      descricao,
      valor,
      tipo: historico || null,
      fitid: null,
      saldoApos,
      suspeito: isSuspect(descricao),
      dedupKey: dedupFor(null, iso, valor, descricao),
    })
  }
  if (ledgerBal != null) ledgerBalDate = dtEnd
  const st = statementFromTxs('csv', 'inter', txs)
  st.dtStart = dtStart ?? st.dtStart
  st.dtEnd = dtEnd ?? st.dtEnd
  st.ledgerBal = ledgerBal
  st.ledgerBalDate = ledgerBalDate
  return st
}

// ---------- PDF (best-effort) ----------

function parsePdfAccount(doc: ExtractedDoc): AccountStatement {
  const txs: AccountTx[] = []
  // procura linhas "DD/MM/AAAA <descrição> <valor com sinal> [saldo]"
  const MONEY = /-?\d{1,3}(?:\.\d{3})*,\d{2}/g
  for (const line of doc.pages.flat()) {
    const dm = line.match(/^(\d{2}\/\d{2}\/\d{4})\s+(.+)$/)
    if (!dm) continue
    const iso = brDate(dm[1])
    const nums = [...dm[2].matchAll(MONEY)].map((m) => m[0])
    if (nums.length === 0) continue
    // primeiro valor monetário = valor do lançamento; o texto antes dele é a descrição
    const first = dm[2].match(MONEY)!
    const valor = brl(first[0])
    if (valor == null || !iso) continue
    const descricao = dm[2].slice(0, first.index).trim() || 'Lançamento'
    txs.push({
      data: iso,
      descricao,
      valor,
      tipo: null,
      fitid: null,
      saldoApos: nums.length > 1 ? brl(nums[nums.length - 1]) : null,
      suspeito: isSuspect(descricao),
      dedupKey: dedupFor(null, iso, valor, descricao),
    })
  }
  const st = statementFromTxs('pdf', null, txs)
  if (txs.length === 0)
    st.warnings.push('Não reconhecemos lançamentos neste PDF. Prefira o arquivo OFX (.ofx) — funciona para qualquer banco.')
  return st
}

// ---------- helpers ----------

function statementFromTxs(source: AccountStatement['source'], bank: BankId | null, txs: AccountTx[]): AccountStatement {
  const datas = txs.map((t) => t.data).filter((d): d is string => !!d)
  const dtStart = datas.length ? datas.reduce((a, b) => (a < b ? a : b)) : null
  const dtEnd = datas.length ? datas.reduce((a, b) => (a > b ? a : b)) : null
  return { source, bank, acctId: null, dtStart, dtEnd, ledgerBal: null, ledgerBalDate: null, transactions: txs, warnings: [] }
}
