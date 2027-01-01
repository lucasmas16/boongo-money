/**
 * Importador de planilhas xlsx — dois formatos:
 *  - "template": o template oficial BoongoMoney.xlsx (abas Cartões/Lançamentos/Contas/Despesas/Receitas/Investimentos)
 *  - "legacy":   o formato da planilha antiga (abas "Cartão X" sem cabeçalho + abas mensais YYYY-MM)
 * O hash do arquivo é registrado em import_batches para impedir reimportação duplicada.
 */
import type { WorkBook } from 'xlsx'
import { bump, logAudit, uid } from '../data/live'
import { exec, transaction } from '../db/database'
import { sha256hex } from './crypto'
import { assertByteLengthWithinLimit, MAX_WORKBOOK_BYTES } from './fileLimits'
import { monthDay } from './months'

// SheetJS é pesado — carregado sob demanda só ao importar uma planilha.
let _xlsx: typeof import('xlsx') | null = null
async function getXlsx(): Promise<typeof import('xlsx')> {
  _xlsx ??= await import('xlsx')
  return _xlsx
}

export interface ParsedCard {
  nome: string
  final: string | null
  diaVencimento: number | null
  melhorDiaCompra: number | null
  limiteTotal: number | null
}
export interface ParsedExpense {
  cartao: string
  mes: string
  estabelecimento: string
  descricao: string | null
  dataCompra: string | null
  valorParcela: number
  parcelaNum: number | null
  parcelaTotal: number | null
  recorrente: boolean
  categoria: string | null
}
export interface ParsedAccount {
  banco: string
  apelido: string | null
  saldo: number
  cheque: number | null
}
export interface ParsedInstance {
  mes: string
  descricao: string
  conta: string | null
  dia: number | null
  valor: number
  variavel: boolean
  status: 'previsto' | 'pago'
}
export interface ParsedIncome {
  mes: string
  descricao: string
  previsto: number | null
  efetivo: number | null
}
export interface ParsedInvestment {
  instituicao: string
  tipo: string
  indexador: string | null
  aportado: number
  atual: number | null
  dataAporte: string | null
  dataResgate: string | null
}

export interface ParsedWorkbook {
  format: 'template' | 'legacy'
  fileHash: string
  cards: ParsedCard[]
  expenses: ParsedExpense[]
  accounts: ParsedAccount[]
  instances: ParsedInstance[]
  incomes: ParsedIncome[]
  investments: ParsedInvestment[]
  warnings: string[]
}

const LEGACY_CARD_RENAME: Record<string, string> = { 'Cartão ML': 'Cartão Mercado Pago' }

function cents(v: unknown): number | null {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : Number(String(v).replace(/\./g, '').replace(',', '.'))
  return Number.isNaN(n) ? null : Math.round(n * 100)
}

function asMonth(v: unknown): string | null {
  if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}`
  const s = String(v ?? '').trim()
  return /^\d{4}-\d{2}/.test(s) ? s.slice(0, 7) : null
}

function asIsoDate(v: unknown): string | null {
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  const s = String(v ?? '').trim()
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null
}

function asDay(v: unknown): number | null {
  if (v == null || v === '') return null
  if (v instanceof Date) return v.getDate()
  const n = Number(v)
  return Number.isInteger(n) && n >= 1 && n <= 31 ? n : null
}

function sheetRows(wb: WorkBook, name: string): unknown[][] {
  const ws = wb.Sheets[name]
  if (!ws) return []
  return _xlsx!.utils.sheet_to_json(ws, { header: 1, defval: null }) as unknown[][]
}

function parseParcela(raw: unknown): { num: number | null; tot: number | null; rec: boolean } {
  const s = String(raw ?? '').trim()
  if (!s) return { num: null, tot: null, rec: false }
  if (s.toUpperCase() === 'REC') return { num: null, tot: null, rec: true }
  const m = s.match(/^(\d+)\s*\/\s*(\d+)$/)
  if (m) return { num: Number(m[1]), tot: Number(m[2]), rec: false }
  return { num: null, tot: null, rec: false }
}

export async function parseWorkbook(buf: ArrayBuffer): Promise<ParsedWorkbook> {
  assertByteLengthWithinLimit(buf.byteLength, MAX_WORKBOOK_BYTES, 'A planilha')
  const fileHash = await sha256hex(new Uint8Array(buf))
  const XLSX = await getXlsx()
  const wb = XLSX.read(buf, { cellDates: true })
  const names = wb.SheetNames
  if (names.includes('Lançamentos')) return parseTemplate(wb, fileHash)
  if (names.some((n) => n.startsWith('Cartão'))) return parseLegacy(wb, fileHash)
  throw new Error('Formato não reconhecido: esperava o template BoongoMoney ou a planilha antiga (abas "Cartão X").')
}

function parseTemplate(wb: WorkBook, fileHash: string): ParsedWorkbook {
  const warnings: string[] = []
  const out: ParsedWorkbook = {
    format: 'template',
    fileHash,
    cards: [],
    expenses: [],
    accounts: [],
    instances: [],
    incomes: [],
    investments: [],
    warnings,
  }

  for (const r of sheetRows(wb, 'Cartões').slice(1)) {
    if (!r[0]) continue
    out.cards.push({
      nome: String(r[0]).trim(),
      final: r[1] != null && r[1] !== '' ? String(r[1]) : null,
      diaVencimento: asDay(r[2]),
      melhorDiaCompra: asDay(r[3]),
      limiteTotal: cents(r[4]),
    })
  }

  for (const [idx, r] of sheetRows(wb, 'Lançamentos').slice(1).entries()) {
    if (!r[0] && !r[2]) continue
    const mes = asMonth(r[0])
    const valor = cents(r[5])
    if (!mes || !r[1] || !r[2] || valor == null) {
      warnings.push(`Lançamentos linha ${idx + 2}: ignorada (mês/cartão/valor inválido).`)
      continue
    }
    out.expenses.push({
      cartao: String(r[1]).trim(),
      mes,
      estabelecimento: String(r[2]).trim(),
      descricao: r[3] ? String(r[3]).trim() : null,
      dataCompra: asIsoDate(r[4]),
      valorParcela: valor,
      parcelaNum: asDay(r[6]) != null ? Number(r[6]) : r[6] != null && r[6] !== '' ? Number(r[6]) : null,
      parcelaTotal: r[7] != null && r[7] !== '' ? Number(r[7]) : null,
      recorrente: String(r[8] ?? '').trim().toLowerCase() === 'sim',
      categoria: r[9] ? String(r[9]).trim() : null,
    })
  }

  for (const r of sheetRows(wb, 'Contas').slice(1)) {
    if (!r[0]) continue
    out.accounts.push({
      banco: String(r[0]).trim(),
      apelido: r[1] ? String(r[1]).trim() : null,
      saldo: cents(r[2]) ?? 0,
      cheque: cents(r[3]),
    })
  }

  for (const [idx, r] of sheetRows(wb, 'Despesas').slice(1).entries()) {
    if (!r[1]) continue
    const mes = asMonth(r[0])
    const valor = cents(r[4])
    if (!mes || valor == null) {
      warnings.push(`Despesas linha ${idx + 2}: ignorada (mês/valor inválido).`)
      continue
    }
    out.instances.push({
      mes,
      descricao: String(r[1]).trim(),
      conta: r[2] ? String(r[2]).trim() : null,
      dia: asDay(r[3]),
      valor,
      variavel: String(r[5] ?? '').trim().toLowerCase() === 'sim',
      status: String(r[6] ?? '').trim().toLowerCase() === 'pago' ? 'pago' : 'previsto',
    })
  }

  for (const r of sheetRows(wb, 'Receitas').slice(1)) {
    if (!r[1]) continue
    const mes = asMonth(r[0])
    if (!mes) continue
    out.incomes.push({
      mes,
      descricao: String(r[1]).trim(),
      previsto: cents(r[2]),
      efetivo: cents(r[3]),
    })
  }

  const tipoMap: Record<string, string> = {
    'renda fixa': 'renda_fixa',
    'renda variável': 'renda_variavel',
    fundos: 'fundos',
    cripto: 'cripto',
  }
  for (const r of sheetRows(wb, 'Investimentos').slice(1)) {
    if (!r[0]) continue
    out.investments.push({
      instituicao: String(r[0]).trim(),
      tipo: tipoMap[String(r[1] ?? '').trim().toLowerCase()] ?? 'outro',
      indexador: r[2] ? String(r[2]).trim() : null,
      aportado: cents(r[3]) ?? 0,
      atual: cents(r[4]),
      dataAporte: asIsoDate(r[5]),
      dataResgate: asIsoDate(r[6]),
    })
  }

  return out
}

function parseLegacy(wb: WorkBook, fileHash: string): ParsedWorkbook {
  const warnings: string[] = []
  const out: ParsedWorkbook = {
    format: 'legacy',
    fileHash,
    cards: [],
    expenses: [],
    accounts: [],
    instances: [],
    incomes: [],
    investments: [],
    warnings,
  }

  const cardSheets = wb.SheetNames.filter((n) => n.startsWith('Cartão'))
  const monthSheets = wb.SheetNames.filter((n) => /^\d{4}-\d{2}$/.test(n))
  const cardNames = new Set<string>()

  for (const sheet of cardSheets) {
    const nome = LEGACY_CARD_RENAME[sheet] ?? sheet
    cardNames.add(nome)
    for (const [idx, r] of sheetRows(wb, sheet).entries()) {
      if (!r[0] || r[1] == null) continue
      const mes = asMonth(r[1])
      const valor = cents(r[2])
      if (!mes || valor == null) {
        warnings.push(`${sheet} linha ${idx + 1}: ignorada (mês/valor inválido).`)
        continue
      }
      const { num, tot, rec } = parseParcela(r[3])
      out.expenses.push({
        cartao: nome,
        mes,
        estabelecimento: String(r[0]).trim(),
        descricao: null,
        dataCompra: null,
        valorParcela: valor,
        parcelaNum: num,
        parcelaTotal: tot,
        recorrente: rec,
        categoria: null,
      })
    }
  }
  for (const nome of cardNames) {
    out.cards.push({ nome, final: null, diaVencimento: null, melhorDiaCompra: null, limiteTotal: null })
  }

  // Abas mensais: linhas de cartão são derivadas (ignoradas); demais viram despesas + receita prevista.
  const knownCards = new Set([...cardNames, ...Object.keys(LEGACY_CARD_RENAME)])
  for (const sheet of monthSheets) {
    for (const r of sheetRows(wb, sheet).slice(1)) {
      const descA = r[0] ? String(r[0]).trim() : ''
      const descB = r[1] ? String(r[1]).trim() : ''
      if (descB === 'Previsão de Recebimento') {
        const v = cents(r[3])
        if (v != null) out.incomes.push({ mes: sheet, descricao: 'Previsão de recebimento', previsto: v, efetivo: null })
        continue
      }
      if (!descA || descA.startsWith('Cartão') || knownCards.has(descA)) continue
      if (['Total', 'Lucro/Prej'].includes(descB)) continue
      const valor = cents(r[3])
      if (valor == null) continue
      out.instances.push({
        mes: sheet,
        descricao: descA,
        conta: null,
        dia: asDay(r[2] instanceof Date ? (r[2] as Date).getDate() : r[2]),
        valor,
        variavel: false,
        status: String(r[4] ?? '').trim().toLowerCase() === 'pago' ? 'pago' : 'previsto',
      })
    }
  }
  if (cardSheets.length && !monthSheets.length) {
    warnings.push('Nenhuma aba mensal (YYYY-MM) encontrada — somente lançamentos de cartão foram importados.')
  }

  return out
}

// ---------- Aplicação ----------

export interface ImportResult {
  alreadyImported: boolean
  cards: number
  expenses: number
  accounts: number
  provisioned: number
  instances: number
  incomes: number
  investments: number
}

export function applyImport(data: ParsedWorkbook): ImportResult {
  const result = transaction(() => applyImportAtomic(data))
  if (!result.alreadyImported) bump()
  return result
}

function applyImportAtomic(data: ParsedWorkbook): ImportResult {
  const zero: ImportResult = {
    alreadyImported: false,
    cards: 0,
    expenses: 0,
    accounts: 0,
    provisioned: 0,
    instances: 0,
    incomes: 0,
    investments: 0,
  }
  const dup = exec(
    'SELECT id FROM import_batches WHERE file_hash = ? AND card_id IS NULL AND account_id IS NULL',
    [data.fileHash],
  )
  if (dup.length) return { ...zero, alreadyImported: true }

  const r = { ...zero }
  const now = new Date().toISOString()

  // Contas (dedupe por banco)
  const accountIdByName = new Map<string, string>()
  for (const row of exec('SELECT id, banco FROM accounts')) accountIdByName.set(row[1] as string, row[0] as string)
  for (const a of data.accounts) {
    if (accountIdByName.has(a.banco)) continue
    const id = uid()
    exec('INSERT INTO accounts (id, banco, apelido, saldo, limite_cheque_especial) VALUES (?,?,?,?,?)', [
      id,
      a.banco,
      a.apelido,
      a.saldo,
      a.cheque,
    ])
    accountIdByName.set(a.banco, id)
    r.accounts++
  }

  // Cartões (dedupe por nome)
  const cardIdByName = new Map<string, string>()
  for (const row of exec('SELECT id, nome FROM cards')) cardIdByName.set(row[1] as string, row[0] as string)
  for (const c of data.cards) {
    if (cardIdByName.has(c.nome)) continue
    const id = uid()
    exec(
      'INSERT INTO cards (id, nome, final, limite_total, dia_vencimento, melhor_dia_compra, arquivado) VALUES (?,?,?,?,?,?,0)',
      [id, c.nome, c.final, c.limiteTotal, c.diaVencimento, c.melhorDiaCompra],
    )
    cardIdByName.set(c.nome, id)
    r.cards++
  }

  // Lançamentos de cartão — grupos de parcelamento/recorrência reconstituídos por chave
  const groupIds = new Map<string, string>()
  const catIdByName = new Map<string, string>()
  for (const row of exec('SELECT id, nome FROM categories')) catIdByName.set((row[1] as string).toLowerCase(), row[0] as string)
  const categoryId = (nome: string | null): string | null => {
    if (!nome) return null
    const key = nome.toLowerCase()
    if (!catIdByName.has(key)) {
      const id = uid()
      exec('INSERT INTO categories (id, nome) VALUES (?, ?)', [id, nome])
      catIdByName.set(key, id)
    }
    return catIdByName.get(key)!
  }
  for (const e of data.expenses) {
    const cardId = cardIdByName.get(e.cartao)
    if (!cardId) continue
    let grupo: string | null = null
    if (e.parcelaTotal != null || e.recorrente) {
      const key = `${e.cartao}|${e.estabelecimento}|${e.valorParcela}|${e.parcelaTotal ?? 'rec'}`
      grupo = groupIds.get(key) ?? uid()
      groupIds.set(key, grupo)
    }
    exec(
      `INSERT INTO card_expenses (id, card_id, invoice_mes, estabelecimento, descricao, data_compra, valor_parcela, parcela_num, parcela_total, valor_total_compra, grupo_parcelamento_id, recorrente, origem, status_conciliacao, categoria_id, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'import','pendente',?,?)`,
      [
        uid(),
        cardId,
        e.mes,
        e.estabelecimento,
        e.descricao,
        e.dataCompra,
        e.valorParcela,
        e.parcelaNum,
        e.parcelaTotal,
        e.parcelaTotal != null ? e.valorParcela * e.parcelaTotal : e.valorParcela,
        grupo,
        e.recorrente ? 1 : 0,
        categoryId(e.categoria),
        now,
      ],
    )
    r.expenses++
  }

  // Despesas: provisionadas únicas por descrição (valor do mês mais recente) + instâncias vinculadas
  const provIdByDesc = new Map<string, string>()
  for (const row of exec('SELECT id, descricao FROM provisioned_expenses')) provIdByDesc.set(row[1] as string, row[0] as string)
  const latestByDesc = new Map<string, ParsedInstance>()
  for (const i of [...data.instances].sort((a, b) => a.mes.localeCompare(b.mes))) latestByDesc.set(i.descricao, i)
  for (const [desc, i] of latestByDesc) {
    if (provIdByDesc.has(desc)) continue
    const id = uid()
    exec(
      `INSERT INTO provisioned_expenses (id, account_id, descricao, valor_previsto, dia_vencimento, recorrencia, valor_variavel, requer_confirmacao, ativo)
       VALUES (?,?,?,?,?,'mensal',?,?,1)`,
      [id, i.conta ? (accountIdByName.get(i.conta) ?? null) : null, desc, i.valor, i.dia, i.variavel ? 1 : 0, i.variavel ? 1 : 0],
    )
    provIdByDesc.set(desc, id)
    r.provisioned++
  }
  for (const i of data.instances) {
    exec(
      `INSERT INTO expense_instances (id, provisioned_id, mes_ref, descricao, valor_previsto, vencimento, status)
       VALUES (?,?,?,?,?,?,?)`,
      [
        uid(),
        provIdByDesc.get(i.descricao) ?? null,
        i.mes,
        i.descricao,
        i.valor,
        i.dia != null ? monthDay(i.mes, i.dia) : null,
        i.status,
      ],
    )
    r.instances++
  }

  for (const i of data.incomes) {
    exec('INSERT INTO incomes (id, descricao, mes_ref, valor_previsto, valor_efetivo, recorrente) VALUES (?,?,?,?,?,0)', [
      uid(),
      i.descricao,
      i.mes,
      i.previsto,
      i.efetivo,
    ])
    r.incomes++
  }

  for (const inv of data.investments) {
    exec(
      `INSERT INTO investments (id, instituicao, tipo, indexador, valor_aportado, valor_atual, data_aporte, data_prevista_resgate)
       VALUES (?,?,?,?,?,?,?,?)`,
      [uid(), inv.instituicao, inv.tipo, inv.indexador, inv.aportado, inv.atual, inv.dataAporte, inv.dataResgate],
    )
    r.investments++
  }

  exec('INSERT INTO import_batches (id, file_hash, banco, imported_at, resultado) VALUES (?,?,?,?,?)', [
    uid(),
    data.fileHash,
    `planilha:${data.format}`,
    now,
    JSON.stringify(r),
  ])
  logAudit('import_batches', data.fileHash, 'insert', r)
  return r
}
