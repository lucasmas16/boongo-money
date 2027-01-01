/** Análises derivadas: projeção de comprometimento, dívida, patrimônio, assinaturas, simulador. */
import { exec } from '../db/database'
import { formatMoney } from '../lib/money'
import { addMonths, currentMonth, formatMonth, monthDay } from '../lib/months'
import { normMerchant } from './repos'

export interface MonthCommitment {
  mes: string
  cartoes: number
  recorrentes: number
  receitaPrevista: number
}

/** Comprometimento dos próximos `n` meses: parcelas de cartão + recorrentes vs receita prevista. */
export function futureCommitments(n = 15): MonthCommitment[] {
  const start = currentMonth()
  const mediaReceita = averageIncome()
  const out: MonthCommitment[] = []
  for (let i = 0; i < n; i++) {
    const mc = monthCommitment(addMonths(start, i)) // mesma fonte do header/banner (respeita vigência)
    out.push({ ...mc, receitaPrevista: mc.receitaPrevista > 0 ? mc.receitaPrevista : mediaReceita })
  }
  return out
}

export type Mood = 'feliz' | 'neutro' | 'preocupado' | 'triste'

/** Média das receitas conhecidas — usada para projetar meses sem receita cadastrada. */
export function averageIncome(): number {
  const known = exec('SELECT SUM(COALESCE(valor_efetivo, valor_previsto)) FROM incomes GROUP BY mes_ref').map((r) => r[0] as number)
  return known.length ? Math.round(known.reduce((a, b) => a + b, 0) / known.length) : 0
}

export type BalanceTone = 'verde' | 'laranja' | 'vermelho' | 'neutro'

/**
 * Saldo do mês (renda − comprometido) e seu tom: vermelho se negativo, laranja se a
 * sobra é ≤ 20% da renda, verde se a sobra é maior. Usa renda média em meses sem receita.
 */
export function monthBalance(mes: string): { saldo: number; tone: BalanceTone; semDados: boolean } {
  const mc = monthCommitment(mes)
  const comprometido = mc.cartoes + mc.recorrentes
  const receita = mc.receitaPrevista > 0 ? mc.receitaPrevista : averageIncome()
  const saldo = receita - comprometido
  if (receita <= 0 && comprometido === 0) return { saldo: 0, tone: 'neutro', semDados: true }
  let tone: BalanceTone
  if (saldo < 0) tone = 'vermelho'
  else if (saldo < receita * 0.2) tone = 'laranja'
  else tone = 'verde'
  return { saldo, tone, semDados: false }
}

/** Humor do Conde Boongo conforme a saúde financeira do mês (comprometido × renda). */
export function financialMood(mes: string): { mood: Mood; frase: string } {
  const mc = monthCommitment(mes)
  const comprometido = mc.cartoes + mc.recorrentes
  const receitaReal = mc.receitaPrevista
  const receita = receitaReal > 0 ? receitaReal : averageIncome()
  const projetada = receitaReal <= 0 && receita > 0
  if (receita <= 0 && comprometido === 0) {
    return { mood: 'neutro', frase: 'Cadastre receitas e despesas que eu te digo como vai o mês.' }
  }
  if (receita <= 0) {
    return { mood: 'preocupado', frase: 'Há despesas mas nenhuma receita cadastrada — confirme suas entradas.' }
  }
  const pct = comprometido / receita
  const sobra = receita - comprometido
  const suf = projetada ? ' (renda estimada pela média)' : ''
  if (pct > 1) {
    return { mood: 'triste', frase: `Mês no vermelho: as despesas passam a renda em ${formatMoney(-sobra)}${suf}. Bora cortar algo?` }
  }
  if (pct > 0.8) {
    return { mood: 'preocupado', frase: `${Math.round(pct * 100)}% da renda comprometida${suf}. Tá apertado — segura as compras novas.` }
  }
  return { mood: 'feliz', frase: `Sobra prevista de ${formatMoney(sobra)} este mês${suf}. Tá voando, chefe! 🦇` }
}

/**
 * Comprometimento de um mês: faturas de cartão + demais despesas vs receita.
 * "recorrentes" = ocorrências já materializadas do mês (mesma fonte do Fechamento) +
 * projeção das provisionadas vigentes que ainda não foram geradas naquele mês. Assim o
 * saldo do header/dashboard bate com o Fechamento e respeita a vigência (encerrar não
 * altera meses passados).
 */
export function monthCommitment(mes: string): MonthCommitment {
  const cartoes = (exec('SELECT COALESCE(SUM(valor_parcela),0) FROM card_expenses WHERE invoice_mes = ?', [mes])[0][0] ??
    0) as number
  const instSum = (exec(
    'SELECT COALESCE(SUM(COALESCE(valor_confirmado, valor_previsto)),0) FROM expense_instances WHERE mes_ref = ?',
    [mes],
  )[0][0] ?? 0) as number
  const provSum = (exec(
    `SELECT COALESCE(SUM(valor_previsto),0) FROM provisioned_expenses p
     WHERE p.ativo = 1 AND p.recorrencia = 'mensal'
       AND (p.mes_inicio IS NULL OR ? >= p.mes_inicio)
       AND (p.mes_fim IS NULL OR ? <= p.mes_fim)
       AND NOT EXISTS (SELECT 1 FROM expense_instances i WHERE i.provisioned_id = p.id AND i.mes_ref = ?)`,
    [mes, mes, mes],
  )[0][0] ?? 0) as number
  const receitaMat = (exec(
    'SELECT COALESCE(SUM(COALESCE(valor_efetivo, valor_previsto)),0) FROM incomes WHERE mes_ref = ?',
    [mes],
  )[0][0] ?? 0) as number
  // receitas recorrentes vigentes ainda não materializadas neste mês (mesma lógica das despesas)
  const receitaProj = (exec(
    `SELECT COALESCE(SUM(valor_previsto),0) FROM provisioned_incomes p
     WHERE p.ativo = 1
       AND (p.mes_inicio IS NULL OR ? >= p.mes_inicio)
       AND (p.mes_fim IS NULL OR ? <= p.mes_fim)
       AND NOT EXISTS (SELECT 1 FROM incomes i WHERE i.provisioned_income_id = p.id AND i.mes_ref = ?)`,
    [mes, mes, mes],
  )[0][0] ?? 0) as number
  return { mes, cartoes, recorrentes: instSum + provSum, receitaPrevista: receitaMat + receitaProj }
}

/** Dívida total: todas as parcelas de cartão deste mês em diante cujas faturas não foram pagas. */
export function debtTotal(): number {
  return (exec(
    `SELECT COALESCE(SUM(e.valor_parcela), 0) FROM card_expenses e
     LEFT JOIN invoices i ON i.card_id = e.card_id AND i.mes_ref = e.invoice_mes
     WHERE e.invoice_mes >= ? AND COALESCE(i.status, 'aberta') <> 'paga'`,
    [currentMonth()],
  )[0][0] ?? 0) as number
}

export interface NetWorth {
  contas: number
  investimentos: number
  divida: number
  total: number
}

export function netWorth(): NetWorth {
  const contas = (exec('SELECT COALESCE(SUM(saldo),0) FROM accounts')[0][0] ?? 0) as number
  const investimentos = (exec('SELECT COALESCE(SUM(COALESCE(valor_atual, valor_aportado)),0) FROM investments')[0][0] ?? 0) as number
  const divida = debtTotal()
  return { contas, investimentos, divida, total: contas + investimentos - divida }
}

export interface EmergencyReserve {
  /** gasto mensal médio (cartões + recorrentes) nos próximos 6 meses */
  gastoMensal: number
  /** colchão mínimo (3 meses) e o recomendado (6 meses) */
  minima: number
  recomendada: number
  /** o que já está disponível como reserva: contas + investimentos não comprometidos com metas */
  disponivel: number
  contas: number
  investimentosLivres: number
  /** quantos meses de gasto a reserva atual cobre */
  mesesCobertos: number
  /** progresso até o recomendado (0–100) */
  pct: number
  tone: BalanceTone
  mensagem: string
}

/**
 * Reserva de emergência: compara o que está líquido e não comprometido (saldo das contas +
 * investimentos fora de metas) com 3–6× o gasto mensal médio. O dinheiro alocado em metas
 * não conta, para não dar a falsa sensação de colchão.
 */
export function emergencyReserve(): EmergencyReserve {
  const proj = futureCommitments(6)
  const gastoMensal = Math.round(proj.reduce((s, c) => s + c.cartoes + c.recorrentes, 0) / Math.max(1, proj.length))
  const minima = gastoMensal * 3
  const recomendada = gastoMensal * 6
  const contas = (exec('SELECT COALESCE(SUM(saldo),0) FROM accounts')[0][0] ?? 0) as number
  const totalInvest = (exec('SELECT COALESCE(SUM(COALESCE(valor_atual, valor_aportado)),0) FROM investments')[0][0] ?? 0) as number
  const comprometidoMetas = (exec(
    `SELECT COALESCE(SUM(COALESCE(i.valor_atual, i.valor_aportado) * gi.percentual / 100.0), 0)
     FROM goal_investments gi
     JOIN investments i ON i.id = gi.investment_id
     JOIN goals g ON g.id = gi.goal_id AND g.status = 'ativa'`,
  )[0][0] ?? 0) as number
  const investimentosLivres = Math.max(0, Math.round(totalInvest - comprometidoMetas))
  const disponivel = contas + investimentosLivres
  const mesesCobertos = gastoMensal > 0 ? disponivel / gastoMensal : 0
  const pct = recomendada > 0 ? Math.min(100, Math.max(0, (disponivel / recomendada) * 100)) : 0

  let tone: BalanceTone
  let mensagem: string
  if (gastoMensal <= 0) {
    tone = 'neutro'
    mensagem = 'Cadastre suas despesas e contas para eu calcular a reserva ideal.'
  } else if (disponivel >= recomendada) {
    tone = 'verde'
    mensagem = `Reserva completa — cobre ${mesesCobertos.toFixed(1)} meses de gastos. Mandou bem! 🦇`
  } else if (disponivel >= minima) {
    tone = 'laranja'
    mensagem = `Mínimo garantido (${mesesCobertos.toFixed(1)} meses). Mire 6 meses: faltam ${formatMoney(recomendada - disponivel)}.`
  } else {
    tone = 'vermelho'
    mensagem = `Abaixo do mínimo — cobre só ${mesesCobertos.toFixed(1)} meses. Junte ao menos ${formatMoney(minima - disponivel)} para 3 meses.`
  }
  return { gastoMensal, minima, recomendada, disponivel, contas, investimentosLivres, mesesCobertos, pct, tone, mensagem }
}

export interface Subscription {
  estabelecimento: string
  valorMensal: number
  meses: number
  origem: 'recorrente' | 'detectada'
}

/** Assinaturas: marcadas como recorrentes + heurística (mesmo estabelecimento, mesmo valor, ≥3 meses). */
export function detectSubscriptions(): Subscription[] {
  const out = new Map<string, Subscription>()
  for (const r of exec(
    `SELECT estabelecimento, valor_parcela, COUNT(DISTINCT invoice_mes) FROM card_expenses
     WHERE recorrente = 1 GROUP BY estabelecimento, valor_parcela`,
  )) {
    out.set(normMerchant(r[0] as string) + r[1], {
      estabelecimento: r[0] as string,
      valorMensal: r[1] as number,
      meses: r[2] as number,
      origem: 'recorrente',
    })
  }
  for (const r of exec(
    `SELECT estabelecimento, valor_parcela, COUNT(DISTINCT invoice_mes) AS m FROM card_expenses
     WHERE recorrente = 0 AND parcela_total IS NULL AND valor_parcela > 0
     GROUP BY estabelecimento, valor_parcela HAVING m >= 3`,
  )) {
    const key = normMerchant(r[0] as string) + r[1]
    if (!out.has(key)) {
      out.set(key, {
        estabelecimento: r[0] as string,
        valorMensal: r[1] as number,
        meses: r[2] as number,
        origem: 'detectada',
      })
    }
  }
  return [...out.values()].sort((a, b) => b.valorMensal - a.valorMensal)
}

export interface CategorySpend {
  categoria: string
  total: number
}

export function categorySpend(mes: string): { rows: CategorySpend[]; semCategoria: number } {
  const rows = exec(
    `SELECT c.nome, SUM(e.valor_parcela) FROM card_expenses e
     JOIN categories c ON c.id = e.categoria_id
     WHERE e.invoice_mes = ? AND e.valor_parcela > 0
     GROUP BY c.nome ORDER BY 2 DESC`,
    [mes],
  ).map((r) => ({ categoria: r[0] as string, total: r[1] as number }))
  const semCategoria = (exec(
    'SELECT COALESCE(SUM(valor_parcela),0) FROM card_expenses WHERE invoice_mes = ? AND categoria_id IS NULL AND valor_parcela > 0',
    [mes],
  )[0][0] ?? 0) as number
  return { rows, semCategoria }
}

export interface DueItem {
  data: string
  descricao: string
  valor: number
  tipo: 'fatura' | 'despesa'
  pago: boolean
}

/** Vencimentos do mês corrente (faturas por cartão + despesas), ordenados por data. */
export function upcomingDues(mes: string): DueItem[] {
  const out: DueItem[] = []
  const totais = new Map<string, number>()
  for (const r of exec('SELECT card_id, SUM(valor_parcela) FROM card_expenses WHERE invoice_mes = ? GROUP BY card_id', [mes])) {
    totais.set(r[0] as string, r[1] as number)
  }
  for (const r of exec('SELECT id, nome, dia_vencimento FROM cards WHERE arquivado = 0')) {
    const total = totais.get(r[0] as string) ?? 0
    if (total === 0) continue
    const paga = exec("SELECT 1 FROM invoices WHERE card_id = ? AND mes_ref = ? AND status = 'paga'", [r[0], mes]).length > 0
    out.push({
      data: r[2] != null ? monthDay(mes, r[2] as number) : `${mes}-28`,
      descricao: `Fatura ${r[1] as string}`,
      valor: total,
      tipo: 'fatura',
      pago: paga,
    })
  }
  for (const r of exec(
    'SELECT descricao, COALESCE(valor_confirmado, valor_previsto), vencimento, status FROM expense_instances WHERE mes_ref = ?',
    [mes],
  )) {
    out.push({
      data: (r[2] as string | null) ?? `${mes}-28`,
      descricao: r[0] as string,
      valor: (r[1] as number | null) ?? 0,
      tipo: 'despesa',
      pago: r[3] === 'pago',
    })
  }
  return out.sort((a, b) => a.data.localeCompare(b.data))
}

// ---------- Gráficos de cartões ----------

export interface CardLimitUsage {
  cardId: string
  nome: string
  limiteTotal: number
  usado: number
  disponivel: number
  /** true quando o "usado" foi estimado pelas parcelas futuras (banco não informou o disponível) */
  estimado: boolean
}

/**
 * Uso do limite por cartão. Quando a fatura informou o disponível, usa o real (total − disponível);
 * senão, estima o usado pela soma das parcelas futuras já lançadas (o limite fica preso até quitar).
 */
export function cardLimitUsage(): CardLimitUsage[] {
  const mes = currentMonth()
  const out: CardLimitUsage[] = []
  for (const r of exec(
    'SELECT id, nome, limite_total, limite_disponivel FROM cards WHERE arquivado = 0 AND limite_total IS NOT NULL ORDER BY nome',
  )) {
    const cardId = r[0] as string
    const total = r[2] as number
    const dispBanco = r[3] as number | null
    let usado: number
    let estimado: boolean
    if (dispBanco != null) {
      usado = Math.max(0, total - dispBanco)
      estimado = false
    } else {
      usado = (exec('SELECT COALESCE(SUM(valor_parcela),0) FROM card_expenses WHERE card_id = ? AND invoice_mes >= ?', [
        cardId,
        mes,
      ])[0][0] ?? 0) as number
      estimado = true
    }
    usado = Math.min(usado, total)
    out.push({ cardId, nome: r[1] as string, limiteTotal: total, usado, disponivel: Math.max(0, total - usado), estimado })
  }
  return out
}

export interface CardEvolution {
  meses: string[]
  cards: Array<{ cardId: string; nome: string; valores: number[] }>
}

/** Evolução prevista da fatura de cada cartão nos próximos `n` meses (a partir do mês atual). */
export function cardEvolution(n = 6): CardEvolution {
  const start = currentMonth()
  const meses = Array.from({ length: n }, (_, i) => addMonths(start, i))
  const cards: CardEvolution['cards'] = []
  for (const r of exec('SELECT id, nome FROM cards WHERE arquivado = 0 ORDER BY nome')) {
    const cardId = r[0] as string
    const valores = meses.map(
      (m) => (exec('SELECT COALESCE(SUM(valor_parcela),0) FROM card_expenses WHERE card_id = ? AND invoice_mes = ?', [cardId, m])[0][0] ?? 0) as number,
    )
    if (valores.some((v) => v > 0)) cards.push({ cardId, nome: r[1] as string, valores })
  }
  return { meses, cards }
}

// ---------- Simulador "posso comprar?" ----------

export interface SimulationCard {
  cardId: string
  nome: string
  limiteDisponivel: number | null
  cabe: boolean | null
  /** mês da fatura se comprar hoje */
  faturaSeComprarHoje: string
  /** melhor dia para comprar e mês da fatura correspondente */
  melhorDia: number | null
  faturaSeEsperarMelhorDia: string | null
  diasAteVencimento: number
  /** maior parcela futura do cartão somada à nova parcela, no pior mês */
  piorMesComprometido: number
}

export interface Simulation {
  valor: number
  parcelas: number
  valorParcela: number
  cards: SimulationCard[]
  /** sobra média mensal prevista nos próximos 6 meses, antes da compra */
  sobraMediaMensal: number
}

export function simulatePurchase(valor: number, parcelas: number): Simulation {
  const valorParcela = Math.round(valor / parcelas)
  const hoje = new Date()
  const diaHoje = hoje.getDate()
  const mesAtual = currentMonth()
  const commitments = futureCommitments(6)
  const sobraMedia = Math.round(
    commitments.reduce((s, c) => s + (c.receitaPrevista - c.cartoes - c.recorrentes), 0) / commitments.length,
  )

  const cards: SimulationCard[] = []
  for (const r of exec(
    'SELECT id, nome, limite_disponivel, limite_total, dia_fechamento, melhor_dia_compra, dia_vencimento FROM cards WHERE arquivado = 0',
  )) {
    const cardId = r[0] as string
    const limiteDisponivel = (r[2] ?? r[3]) as number | null
    const melhorDia = r[5] as number | null
    // melhor dia ≈ dia seguinte ao fechamento, quando o fechamento não é conhecido
    const diaFech = (r[4] as number | null) ?? (melhorDia != null ? (melhorDia === 1 ? 28 : melhorDia - 1) : null)
    const diaVenc = (r[6] as number | null) ?? 1

    // modelo de ciclo: se o vencimento cai depois do fechamento no MESMO mês (ex.: fecha 15, vence 20),
    // a compra antes do fechamento entra na fatura do mês corrente; senão, na do mês seguinte.
    const vencAposFech = diaFech != null && diaVenc > diaFech
    const fechou = diaFech != null && diaHoje > diaFech
    const faturaHoje = addMonths(mesAtual, (vencAposFech ? 0 : 1) + (fechou ? 1 : 0))
    // esperar o melhor dia (logo após o próximo fechamento) empurra a compra para o ciclo seguinte
    const faturaEspera = !fechou && melhorDia != null && diaHoje < melhorDia ? addMonths(faturaHoje, 1) : null

    // pior mês: maior comprometimento existente do cartão nos meses afetados + nova parcela
    let pior = 0
    for (let i = 0; i < parcelas; i++) {
      const mes = addMonths(faturaHoje, i)
      const atual = (exec('SELECT COALESCE(SUM(valor_parcela),0) FROM card_expenses WHERE card_id = ? AND invoice_mes = ?', [
        cardId,
        mes,
      ])[0][0] ?? 0) as number
      pior = Math.max(pior, atual + valorParcela)
    }

    const venc = new Date(Number(faturaHoje.slice(0, 4)), Number(faturaHoje.slice(5, 7)) - 1, diaVenc)
    cards.push({
      cardId,
      nome: r[1] as string,
      limiteDisponivel,
      cabe: limiteDisponivel != null ? limiteDisponivel >= valor : null,
      faturaSeComprarHoje: faturaHoje,
      melhorDia,
      faturaSeEsperarMelhorDia: faturaEspera,
      diasAteVencimento: Math.round((venc.getTime() - hoje.getTime()) / 86_400_000),
      piorMesComprometido: pior,
    })
  }
  // melhores primeiro: cabe no limite, depois mais dias até o vencimento (mais "float")
  cards.sort((a, b) => Number(b.cabe ?? 0) - Number(a.cabe ?? 0) || b.diasAteVencimento - a.diasAteVencimento)
  return { valor, parcelas, valorParcela, cards, sobraMediaMensal: sobraMedia }
}

// ---------- Plano de poupança (converter compra em meta) ----------

export type SavingsStatus = 'ok' | 'comeco_posterior' | 'horizonte_excedido' | 'sem_sobra' | 'sem_dados'

export interface SavingsPlan {
  status: SavingsStatus
  /** primeiro mês com sobra para guardar */
  mesInicio: string | null
  /** mês em que o acumulado atinge o valor */
  mesConclusao: string | null
  /** quantos meses com sobra foram somados */
  mesesAcumulando: number
  /** sobra média mensal usada na projeção */
  aporteMedio: number
  mensagem: string
}

/**
 * Projeta quando dá para juntar `valor` guardando a sobra mensal prevista (renda − comprometido)
 * dos próximos meses. Pula meses sem sobra; se a sobra só aparece adiante, sugere começar depois.
 */
export function planSavings(valor: number, horizonte = 24): SavingsPlan {
  const base: SavingsPlan = { status: 'ok', mesInicio: null, mesConclusao: null, mesesAcumulando: 0, aporteMedio: 0, mensagem: '' }
  if (averageIncome() <= 0) {
    return { ...base, status: 'sem_dados', mensagem: 'Cadastre suas receitas (e despesas) para eu projetar quando dá pra juntar esse valor.' }
  }
  const proj = futureCommitments(horizonte)
  let acc = 0
  let somaAportes = 0
  let mesInicio: string | null = null
  let mesConclusao: string | null = null
  let n = 0
  for (const m of proj) {
    const saldo = m.receitaPrevista - m.cartoes - m.recorrentes
    if (saldo <= 0) continue // mês apertado: não dá pra guardar
    if (mesInicio === null) mesInicio = m.mes
    acc += saldo
    somaAportes += saldo
    n++
    if (acc >= valor) {
      mesConclusao = m.mes
      break
    }
  }
  const aporteMedio = n > 0 ? Math.round(somaAportes / n) : 0

  if (mesConclusao === null) {
    if (acc <= 0) {
      return {
        ...base,
        status: 'sem_sobra',
        mensagem: 'Você não tem sobra prevista nos próximos meses — não dá pra juntar com a situação atual. Reveja despesas/receitas ou reduza o valor.',
      }
    }
    return {
      ...base,
      status: 'horizonte_excedido',
      mesInicio,
      mesesAcumulando: n,
      aporteMedio,
      mensagem: `Guardando a sobra prevista (~${formatMoney(aporteMedio)}/mês) levaria mais de ${horizonte} meses. Reveja despesas, aumente a renda ou reduza o valor.`,
    }
  }

  if (mesInicio === currentMonth()) {
    return {
      ...base,
      status: 'ok',
      mesInicio,
      mesConclusao,
      mesesAcumulando: n,
      aporteMedio,
      mensagem: `Guardando ~${formatMoney(aporteMedio)}/mês da sua sobra, você junta ${formatMoney(valor)} até ${formatMonth(mesConclusao)}.`,
    }
  }
  return {
    ...base,
    status: 'comeco_posterior',
    mesInicio,
    mesConclusao,
    mesesAcumulando: n,
    aporteMedio,
    mensagem: `Seu saldo está apertado agora. Comece a guardar em ${formatMonth(mesInicio!)} (quando sobra ~${formatMoney(aporteMedio)}/mês) e você junta até ${formatMonth(mesConclusao)}.`,
  }
}
