/** Meses de referência no formato 'YYYY-MM'. */

export function currentMonth(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number)
  const total = y * 12 + (m - 1) + n
  const ny = Math.floor(total / 12)
  const nm = (total % 12) + 1
  return `${ny}-${String(nm).padStart(2, '0')}`
}

export function formatMonth(ym: string): string {
  const [y, m] = ym.split('-').map(Number)
  return new Date(y, m - 1, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
}

/** 'YYYY-MM' → 'jul/26' — rótulo curto para telas estreitas. */
export function formatMonthShort(ym: string): string {
  const [y, m] = ym.split('-').map(Number)
  const nome = new Date(y, m - 1, 1).toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '')
  return `${nome}/${String(y).slice(2)}`
}

/** Data ISO 'YYYY-MM-DD' do dia `day` no mês, ajustando para o último dia quando necessário. */
export function monthDay(ym: string, day: number): string {
  const [y, m] = ym.split('-').map(Number)
  const last = new Date(y, m, 0).getDate()
  return `${ym}-${String(Math.min(day, last)).padStart(2, '0')}`
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const [y, m, d] = iso.slice(0, 10).split('-')
  return `${d}/${m}/${y}`
}

/** Sugere o mês da fatura a partir da data da compra e do dia de fechamento do cartão. */
export function suggestInvoiceMonth(purchaseDateIso: string, diaFechamento: number | null): string {
  const ym = purchaseDateIso.slice(0, 7)
  if (diaFechamento == null) return ym
  const day = Number(purchaseDateIso.slice(8, 10))
  return day > diaFechamento ? addMonths(ym, 1) : ym
}
