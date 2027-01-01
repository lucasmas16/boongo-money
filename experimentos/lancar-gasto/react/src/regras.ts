/** Espelho de nucleo/src/{dinheiro,mes}.rs. Valores em centavos. */
const real = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })

export const formatar = (centavos: number) => real.format(centavos / 100).replace(/\u00a0/g, ' ')

/** Os dígitos entram da direita para a esquerda: "1500" → R$ 15,00. */
export const digitar = (texto: string) => Number(texto.replace(/\D/g, '').replace(/^0+/, '').slice(0, 11))

export function parcelas(total: number, n: number): [primeira: number, demais: number] {
  const demais = Math.floor(total / n)
  return [total - demais * (n - 1), demais]
}

export function iso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function fatura(data: string, fechamento: number, vencimento: number): string {
  const [ano, mes, dia] = data.split('-').map(Number)
  const m = mes - 1 + (dia > fechamento ? 1 : 0) + (vencimento <= fechamento ? 1 : 0)
  return new Date(ano, m, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
}

export const curta = (data: string) => `${data.slice(8, 10)}/${data.slice(5, 7)}`
