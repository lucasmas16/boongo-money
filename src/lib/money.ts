/** Valores monetários sempre em CENTAVOS (integer). */

const fmt = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })

export function formatMoney(cents: number | null | undefined): string {
  if (cents == null) return '—'
  return fmt.format(cents / 100)
}

/** Aceita "1.234,56", "1234,56", "R$ 1.234,56" e "1234.56". Retorna centavos ou null. */
export function parseMoney(input: string): number | null {
  let s = input.trim().replace(/[R$\s]/g, '')
  if (!s) return null
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.')
  const v = Number(s)
  if (Number.isNaN(v)) return null
  return Math.round(v * 100)
}
