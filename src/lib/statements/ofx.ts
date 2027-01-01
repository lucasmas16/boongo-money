/**
 * Parser OFX (Open Financial Exchange) — o padrão de fato para extratos e faturas.
 * Funciona para QUALQUER emissor: OFX é padronizado (SGML 1.x e XML 2.x).
 * Extrai a estrutura neutra usada tanto por faturas de cartão (CCSTMTRS) quanto por
 * extratos de conta (STMTRS). O <FITID> é o identificador único de cada transação —
 * é a chave canônica de deduplicação.
 * 100% local e determinístico; nenhuma dependência externa.
 */
import type { BankId } from './types'

export interface OfxTxn {
  /** TRNTYPE cru (DEBIT, CREDIT, PAYMENT, ...) */
  type: string
  /** data do lançamento em ISO 'YYYY-MM-DD' */
  data: string | null
  /** centavos com o sinal do arquivo: negativo = saída, positivo = entrada */
  valor: number
  /** identificador único da transação no banco (chave de dedup) */
  fitid: string | null
  memo: string | null
  name: string | null
}

export interface OfxStatement {
  /** fatura de cartão ('credit') ou extrato de conta ('bank') */
  kind: 'credit' | 'bank'
  /** instituição financeira (FI/ORG) e código (FID) */
  org: string | null
  fid: string | null
  /** dados da conta (extrato) */
  bankId: string | null
  branchId: string | null
  acctId: string | null
  acctType: string | null
  currency: string | null
  /** período do extrato/fatura */
  dtStart: string | null
  dtEnd: string | null
  /** saldo informado (LEDGERBAL) em centavos e a data de referência */
  ledgerBal: number | null
  ledgerBalDate: string | null
  transactions: OfxTxn[]
}

/** Heurística barata: cabeçalho OFX SGML ou tag raiz <OFX>. */
export function looksLikeOfx(text: string): boolean {
  const head = text.slice(0, 512).toUpperCase()
  return head.includes('OFXHEADER') || head.includes('<OFX>')
}

const ORG_TO_BANK: Array<[RegExp, BankId]> = [
  [/nu\s*pagamentos|nubank/i, 'nubank'],
  [/intermedium|banco\s*inter\b/i, 'inter'],
  [/caixa/i, 'caixa'],
  [/mercado\s*pago/i, 'mercadopago'],
  [/ita[uú]/i, 'itau'],
]

const FID_TO_BANK: Record<string, BankId> = { '260': 'nubank', '0260': 'nubank', '077': 'inter', '104': 'caixa' }

/** Mapeia a instituição do OFX (ORG/FID) para um dos bancos conhecidos; null se desconhecido. */
export function ofxBank(st: OfxStatement): BankId | null {
  if (st.org) for (const [re, id] of ORG_TO_BANK) if (re.test(st.org)) return id
  if (st.fid && FID_TO_BANK[st.fid]) return FID_TO_BANK[st.fid]
  return null
}

/** Primeiro valor de um elemento folha `<TAG>valor` dentro de `block` (SGML sem fechamento ou XML). */
function tag(block: string, name: string): string | null {
  const m = block.match(new RegExp(`<${name}>\\s*([^<\\r\\n]*)`, 'i'))
  return m ? m[1].trim() || null : null
}

/** 'YYYYMMDD...' (com ou sem hora/fuso) → ISO 'YYYY-MM-DD'. */
function ofxDate(s: string | null): string | null {
  if (!s) return null
  const m = s.match(/(\d{4})(\d{2})(\d{2})/)
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null
}

/** '-12.34' | '1234.5' | '1.234,56' → centavos (inteiro, com sinal). */
function ofxAmount(s: string | null): number | null {
  if (!s) return null
  let t = s.trim().replace(/\s/g, '')
  // OFX usa ponto decimal; toleramos vírgula decimal ('1.234,56' ou '1234,56')
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.')
  const v = Number(t)
  if (!Number.isFinite(v)) return null
  return Math.round(v * 100)
}

/**
 * Faz o parse do texto OFX. Retorna null se não for OFX reconhecível.
 * Aceita múltiplos <STMTTRN> em CCSTMTRS (cartão) ou STMTRS (conta).
 */
export function parseOfx(text: string): OfxStatement | null {
  if (!looksLikeOfx(text)) return null
  // recorta a partir de <OFX> (descarta o cabeçalho SGML)
  const body = text.slice(Math.max(0, text.search(/<OFX>/i)))
  const isCredit = /<CREDITCARDMSGSRSV1|<CCSTMTRS/i.test(body)
  const isBank = /<BANKMSGSRSV1|<STMTRS/i.test(body)
  if (!isCredit && !isBank) return null

  const sign = /<SONRS>[\s\S]*?<\/SONRS>/i.exec(body)?.[0] ?? body
  const org = tag(sign, 'ORG')
  const fid = tag(sign, 'FID')

  const acctBlock = /<(?:CC|BANK)ACCTFROM>[\s\S]*?<\/(?:CC|BANK)ACCTFROM>/i.exec(body)?.[0] ?? ''
  const ledgerBlock = /<LEDGERBAL>[\s\S]*?<\/LEDGERBAL>/i.exec(body)?.[0] ?? ''
  const tranList = /<BANKTRANLIST>[\s\S]*?<\/BANKTRANLIST>/i.exec(body)?.[0] ?? ''

  const transactions: OfxTxn[] = []
  for (const m of tranList.matchAll(/<STMTTRN>([\s\S]*?)<\/STMTTRN>/gi)) {
    const b = m[1]
    const valor = ofxAmount(tag(b, 'TRNAMT'))
    if (valor == null) continue
    transactions.push({
      type: (tag(b, 'TRNTYPE') ?? '').toUpperCase(),
      data: ofxDate(tag(b, 'DTPOSTED')),
      valor,
      fitid: tag(b, 'FITID'),
      memo: tag(b, 'MEMO'),
      name: tag(b, 'NAME'),
    })
  }

  return {
    kind: isCredit ? 'credit' : 'bank',
    org,
    fid,
    bankId: tag(acctBlock, 'BANKID'),
    branchId: tag(acctBlock, 'BRANCHID'),
    acctId: tag(acctBlock, 'ACCTID'),
    acctType: tag(acctBlock, 'ACCTTYPE'),
    currency: tag(body.slice(0, body.search(/<BANKTRANLIST>/i) + 1) || body, 'CURDEF'),
    dtStart: ofxDate(tag(tranList, 'DTSTART')),
    dtEnd: ofxDate(tag(tranList, 'DTEND')),
    ledgerBal: ofxAmount(tag(ledgerBlock, 'BALAMT')),
    ledgerBalDate: ofxDate(tag(ledgerBlock, 'DTASOF')),
    transactions,
  }
}
