/** Dashboard: saúde financeira, dívida, projeção de comprometimento, assinaturas, categorias, vencimentos. */
import { useState } from 'react'
import {
  averageIncome,
  categorySpend,
  detectSubscriptions,
  emergencyReserve,
  financialMood,
  futureCommitments,
  monthCommitment,
  netWorth,
  upcomingDues,
} from '../../data/analytics'
import { useDataView } from '../../data/live'
import { listGoals } from '../../data/repos'
import { formatMoney } from '../../lib/money'
import { currentMonth, formatDate, formatMonth } from '../../lib/months'
import { Card as Panel, EmptyState, MonthNav } from '../kit'
import { Mascot, type Mood } from '../Mascot'

/** Tom da barra/saldo conforme a saúde do mês: azul saudável, laranja apertado (>80%), vermelho no vermelho. */
function healthTone(comprometido: number, receita: number): 'blue' | 'amber' | 'red' {
  if (receita <= 0) return 'amber'
  if (comprometido > receita) return 'red'
  if (comprometido > receita * 0.8) return 'amber'
  return 'blue'
}
const BAR_BG = { blue: 'bg-blue-500', amber: 'bg-amber-500', red: 'bg-red-600' } as const

export function DashboardPage() {
  useDataView()
  const [mes, setMes] = useState(currentMonth())
  const futuro = mes > currentMonth()
  const nw = netWorth()
  const commitments = futureCommitments(15)
  const mc = monthCommitment(mes)
  const comprometidoMes = mc.cartoes + mc.recorrentes
  const rendaReal = mc.receitaPrevista > 0
  const rendaRef = rendaReal ? mc.receitaPrevista : averageIncome()
  const pctRenda = rendaRef > 0 ? (comprometidoMes / rendaRef) * 100 : null
  const tone = healthTone(comprometidoMes, rendaRef)
  const goals = listGoals()
  const subs = detectSubscriptions()
  const cat = categorySpend(mes)
  const dues = upcomingDues(mes)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Dashboard</h2>
        <MonthNav value={mes} onChange={setMes} />
      </div>

      {futuro && (
        <div className="rounded-lg border border-blue-500/40 bg-blue-500/10 px-3 py-2 text-sm text-blue-400">
          📊 Mês futuro — os valores são uma <strong>previsão</strong> com base no que já está lançado hoje (parcelas,
          recorrentes e receitas cadastradas). Pode mudar conforme você registra novos dados.
        </div>
      )}

      <CondeBanner mes={mes} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Patrimônio líquido" value={formatMoney(nw.total)} tone={nw.total >= 0 ? 'emerald' : 'red'}
          sub={`contas ${formatMoney(nw.contas)} + invest. ${formatMoney(nw.investimentos)}`} />
        <Stat label="Dívida total (parcelas a vencer)" value={formatMoney(nw.divida)} tone="red"
          sub="todas as faturas futuras não pagas" />
        <Stat label={`Comprometido em ${formatMonth(mes)}`} value={formatMoney(comprometidoMes)}
          sub={pctRenda != null ? `${pctRenda.toFixed(0)}% da renda ${rendaReal ? (futuro ? 'prevista' : 'do mês') : 'estimada (média)'}` : 'sem renda cadastrada'}
          tone={tone === 'red' ? 'red' : tone === 'amber' ? 'amber' : 'emerald'} />
        <Stat label="Assinaturas / mês" value={formatMoney(subs.reduce((s, x) => s + x.valorMensal, 0))}
          sub={`${subs.length} recorrências · ${formatMoney(subs.reduce((s, x) => s + x.valorMensal, 0) * 12)}/ano`} />
      </div>

      <Panel title="Comprometimento futuro × receita prevista (15 meses)">
        <CommitmentChart data={commitments} selected={mes} />
        <p className="mt-2 text-xs text-slate-500">
          Cada barra é o comprometido do mês (parcelas + recorrentes); a linha tracejada é a receita prevista.
          <span className="text-blue-400"> Azul</span> = saldo positivo,
          <span className="text-amber-400"> laranja</span> = passou de 80% da renda,
          <span className="text-red-400"> vermelho</span> = no vermelho. Meses sem receita cadastrada usam a média.
        </p>
      </Panel>

      <ReserveCard />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="Metas">
          {goals.length === 0 ? (
            <EmptyState>Nenhuma meta — crie na aba Metas.</EmptyState>
          ) : (
            <ul className="space-y-3">
              {goals.map((g) => {
                const pct = g.valorAlvo > 0 ? Math.min(100, (g.valorAlcancado / g.valorAlvo) * 100) : 0
                return (
                  <li key={g.id}>
                    <div className="mb-1 flex justify-between text-sm">
                      <span>{g.descricao}</span>
                      <span className="text-slate-400">
                        {formatMoney(g.valorAlcancado)} / {formatMoney(g.valorAlvo)} ({pct.toFixed(0)}%)
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-slate-800">
                      <div className="h-full rounded-full bg-emerald-600/80" style={{ width: `${pct}%` }} />
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </Panel>

        <Panel title="Assinaturas e recorrências (custo anualizado)">
          {subs.length === 0 ? (
            <EmptyState>Nenhuma assinatura detectada ainda.</EmptyState>
          ) : (
            <ul className="space-y-1 text-sm">
              {subs.slice(0, 8).map((s, i) => (
                <li key={i} className="flex justify-between">
                  <span>
                    {s.estabelecimento}
                    {s.origem === 'detectada' && (
                      <span className="ml-1.5 rounded bg-slate-800 px-1 py-0.5 text-[10px] text-slate-400" title={`apareceu em ${s.meses} meses com o mesmo valor`}>
                        detectada
                      </span>
                    )}
                  </span>
                  <span className="text-slate-300">
                    {formatMoney(s.valorMensal)}/mês <span className="text-slate-500">· {formatMoney(s.valorMensal * 12)}/ano</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title={`Gastos por categoria — ${formatMonth(mes)}`}>
          {cat.rows.length === 0 ? (
            <EmptyState>Categorize lançamentos na aba Cartões para ver a distribuição (o app aprende sozinho).</EmptyState>
          ) : (
            <CategoryBars rows={cat.rows} semCategoria={cat.semCategoria} />
          )}
        </Panel>

        <Panel title={`Vencimentos de ${formatMonth(mes)}`}>
          {dues.length === 0 ? (
            <EmptyState>Nada a vencer neste mês.</EmptyState>
          ) : (
            <ul className="max-h-64 space-y-1 overflow-y-auto text-sm">
              {dues.map((d, i) => (
                <li key={i} className={`flex justify-between ${d.pago ? 'text-slate-600 line-through' : ''}`}>
                  <span>
                    <span className="mr-2 text-slate-500">{formatDate(d.data).slice(0, 5)}</span>
                    {d.descricao}
                  </span>
                  <span>{formatMoney(d.valor)}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  )
}

/** Banner do Conde Boongo com o humor da saúde financeira do mês selecionado. */
function CondeBanner({ mes }: { mes: string }) {
  const { mood, frase } = financialMood(mes)
  const skin: Record<Mood, string> = {
    feliz: 'border-emerald-500/40 bg-emerald-500/10',
    neutro: 'border-slate-700 bg-slate-900/60',
    preocupado: 'border-amber-500/40 bg-amber-500/10',
    triste: 'border-red-500/40 bg-red-600/10',
  }
  return (
    <div className={`flex items-center gap-4 rounded-xl border p-4 ${skin[mood]}`}>
      <div className="shrink-0">
        <Mascot size={72} mood={mood} />
      </div>
      <div>
        <p className="text-xs font-medium uppercase tracking-wide text-slate-400">Conde Boongo diz</p>
        <p className="mt-0.5 text-base font-medium text-slate-100">{frase}</p>
      </div>
    </div>
  )
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'emerald' | 'red' | 'amber' }) {
  const color =
    tone === 'emerald' ? 'text-emerald-400' : tone === 'red' ? 'text-red-400' : tone === 'amber' ? 'text-amber-400' : 'text-slate-100'
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
      <p className="text-xs text-slate-400">{label}</p>
      <p className={`mt-1 text-lg font-semibold ${color}`}>{value}</p>
      {sub && <p className="mt-0.5 text-[11px] text-slate-500">{sub}</p>}
    </div>
  )
}

/** Reserva de emergência: progresso até 6 meses de gastos, com marca do mínimo (3 meses). */
function ReserveCard() {
  const r = emergencyReserve()
  const toneBar: Record<typeof r.tone, string> = {
    verde: 'bg-emerald-500',
    laranja: 'bg-amber-500',
    vermelho: 'bg-red-600',
    neutro: 'bg-slate-600',
  }
  const toneText: Record<typeof r.tone, string> = {
    verde: 'text-emerald-400',
    laranja: 'text-amber-400',
    vermelho: 'text-red-400',
    neutro: 'text-slate-400',
  }
  return (
    <Panel title="Reserva de emergência">
      <p className={`text-sm font-medium ${toneText[r.tone]}`}>{r.mensagem}</p>

      <div className="mt-3 flex items-end justify-between text-sm">
        <span>
          Disponível <strong className="text-slate-100">{formatMoney(r.disponivel)}</strong>
          {r.gastoMensal > 0 && <span className="text-slate-500"> · {r.mesesCobertos.toFixed(1)} meses</span>}
        </span>
        <span className="text-slate-400">
          Meta (6 meses) <strong className="text-slate-200">{formatMoney(r.recomendada)}</strong>
        </span>
      </div>

      <div className="relative mt-1.5 h-3 overflow-hidden rounded-full bg-slate-800">
        <div className={`h-full rounded-full ${toneBar[r.tone]}`} style={{ width: `${r.pct}%` }} />
        {/* marca do mínimo recomendado (3 de 6 meses = 50%) */}
        {r.gastoMensal > 0 && <div className="absolute inset-y-0 left-1/2 w-px bg-slate-100/70" title="mínimo: 3 meses" />}
      </div>

      <p className="mt-2 text-xs text-slate-500">
        Contas {formatMoney(r.contas)} + investimentos livres {formatMoney(r.investimentosLivres)} (fora de metas).
        {r.gastoMensal > 0 && <> Gasto mensal médio considerado: {formatMoney(r.gastoMensal)}. Mínimo (3 meses): {formatMoney(r.minima)}.</>}
      </p>
    </Panel>
  )
}

function CommitmentChart({ data, selected }: { data: ReturnType<typeof futureCommitments>; selected: string }) {
  const max = Math.max(...data.map((d) => Math.max(d.cartoes + d.recorrentes, d.receitaPrevista)), 1)
  return (
    <div className="flex h-44 items-end gap-1.5">
      {data.map((d) => {
        const total = d.cartoes + d.recorrentes
        const folga = d.receitaPrevista - total
        const tone = healthTone(total, d.receitaPrevista)
        const hTotal = (total / max) * 100
        const hReceita = (d.receitaPrevista / max) * 100
        const isSel = d.mes === selected
        return (
          <div
            key={d.mes}
            className="group relative flex h-full flex-1 flex-col justify-end"
            title={`${formatMonth(d.mes)}\nCartões: ${formatMoney(d.cartoes)}\nRecorrentes: ${formatMoney(d.recorrentes)}\nReceita prevista: ${formatMoney(d.receitaPrevista)}\n${folga >= 0 ? 'Folga' : 'Déficit'}: ${formatMoney(folga)}`}
          >
            {/* marca da receita prevista */}
            <div className="absolute left-0 right-0 border-t border-dashed border-emerald-400/70" style={{ bottom: `${Math.min(hReceita, 100)}%` }} />
            <div className={`w-full rounded-t-sm ${BAR_BG[tone]} ${isSel ? 'ring-2 ring-slate-100' : ''}`} style={{ height: `${hTotal}%` }} />
            <span className={`mt-1 block text-center text-[9px] ${isSel ? 'font-bold text-slate-200' : 'text-slate-500'}`}>
              {d.mes.slice(5, 7)}/{d.mes.slice(2, 4)}
            </span>
          </div>
        )
      })}
    </div>
  )
}

function CategoryBars({ rows, semCategoria }: { rows: { categoria: string; total: number }[]; semCategoria: number }) {
  const max = Math.max(...rows.map((r) => r.total), 1)
  return (
    <div className="space-y-1.5">
      {rows.map((r) => (
        <div key={r.categoria} className="flex items-center gap-2 text-sm">
          <span className="w-28 shrink-0 truncate text-slate-300">{r.categoria}</span>
          <div className="h-3 flex-1 overflow-hidden rounded bg-slate-800">
            <div className="h-full rounded bg-emerald-600/70" style={{ width: `${(r.total / max) * 100}%` }} />
          </div>
          <span className="w-24 shrink-0 text-right text-slate-300">{formatMoney(r.total)}</span>
        </div>
      ))}
      {semCategoria > 0 && (
        <p className="pt-1 text-xs text-slate-500">+ {formatMoney(semCategoria)} sem categoria (categorize na aba Cartões)</p>
      )}
    </div>
  )
}
