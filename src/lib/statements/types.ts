/** Tipos normalizados da ingestão de faturas. */

export type BankId = 'nubank' | 'caixa' | 'inter' | 'mercadopago' | 'itau' | 'outro'

export const BANK_LABEL: Record<BankId, string> = {
  nubank: 'Nubank',
  caixa: 'Caixa',
  inter: 'Inter',
  mercadopago: 'Mercado Pago',
  itau: 'Itaú',
  outro: 'Outro banco',
}

export interface StatementTx {
  /** data da compra (ISO) quando disponível */
  data: string | null
  descricao: string
  /** centavos; positivo = despesa, negativo = pagamento/crédito/estorno */
  valor: number
  parcelaNum: number | null
  parcelaTotal: number | null
  tipo: 'compra' | 'pagamento' | 'encargo' | 'estorno'
  /** final do cartão físico/virtual quando a fatura separa por cartão */
  cartaoFinal: string | null
}

export interface ParsedStatement {
  bank: BankId
  /** finais de cartão citados no documento (ajuda a identificar o cartão cadastrado) */
  cardFinals: string[]
  vencimento: string | null
  /** mês de referência da fatura (= mês do vencimento) */
  mesRef: string | null
  totalFatura: number | null
  limiteTotal: number | null
  limiteDisponivel: number | null
  melhorDiaCompra: number | null
  /** dia de fechamento (corte) da fatura, quando o arquivo informa a data de corte */
  diaFechamento: number | null
  transactions: StatementTx[]
  warnings: string[]
}

export interface ExtractedDoc {
  kind: 'pdf' | 'csv' | 'ofx'
  fileName: string
  /** linhas de texto por página (CSV/OFX = 1 página) */
  pages: string[][]
  fullText: string
}

/** "1.234,56" | "1234,56" | "- 12,34" → centavos */
export function brl(s: string): number | null {
  const t = s.replace(/\s/g, '').replace(/[R$]/g, '')
  const m = t.match(/^(-?)(\d{1,3}(?:\.\d{3})*|\d+),(\d{2})$/)
  if (!m) return null
  const v = Number(m[2].replace(/\./g, '')) * 100 + Number(m[3])
  return m[1] === '-' ? -v : v
}

/** "01/06/2026" → "2026-06-01" */
export function brDate(s: string): string | null {
  const m = s.match(/(\d{2})\/(\d{2})\/(\d{4})/)
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null
}

export const MES_ABREV: Record<string, string> = {
  jan: '01', fev: '02', mar: '03', abr: '04', mai: '05', jun: '06',
  jul: '07', ago: '08', set: '09', out: '10', nov: '11', dez: '12',
}
