/** Simulador "posso comprar?": dado valor e parcelas, ranqueia cartões por limite livre e fôlego de pagamento. */
import { useState } from 'react'
import { planSavings, simulatePurchase, type SavingsStatus, type Simulation } from '../../data/analytics'
import { useDataView } from '../../data/live'
import { saveGoal } from '../../data/repos'
import { formatMoney, parseMoney } from '../../lib/money'
import { formatMonth, monthDay } from '../../lib/months'
import { Button, Card as Panel, ErrorBox, Input, Label } from '../kit'

export function SimuladorPage() {
  useDataView()
  const [valor, setValor] = useState('')
  const [parcelas, setParcelas] = useState('1')
  const [sim, setSim] = useState<Simulation | null>(null)
  const [error, setError] = useState('')

  return (
    <div className="max-w-4xl space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Posso comprar?</h2>
        <p className="text-sm text-slate-400">
          Simule uma compra e veja em qual cartão ela cabe melhor — limite livre, melhor data e impacto nas faturas futuras.
        </p>
      </div>

      <Panel>
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            const v = parseMoney(valor)
            const p = Math.max(1, Number(parcelas) || 1)
            if (v == null || v <= 0) return setError('Informe o valor da compra.')
            setError('')
            setSim(simulatePurchase(v, p))
          }}
        >
          <div className="w-40">
            <Label>Valor da compra (R$)*</Label>
            <Input value={valor} onChange={(e) => setValor(e.target.value)} placeholder="2.500,00" autoFocus />
          </div>
          <div className="w-28">
            <Label>Parcelas</Label>
            <Input type="number" min={1} max={36} value={parcelas} onChange={(e) => setParcelas(e.target.value)} />
          </div>
          <Button type="submit">Simular</Button>
          <ErrorBox>{error}</ErrorBox>
        </form>
      </Panel>

      {sim && (
        <>
          <Panel>
            <p className="text-sm text-slate-300">
              {sim.parcelas > 1 ? (
                <>
                  Parcela de <strong className="text-emerald-400">{formatMoney(sim.valorParcela)}</strong> × {sim.parcelas} meses.
                </>
              ) : (
                <>
                  Compra à vista de <strong className="text-emerald-400">{formatMoney(sim.valor)}</strong>.
                </>
              )}{' '}
              Sua sobra média prevista é {formatMoney(sim.sobraMediaMensal)}/mês —{' '}
              {sim.valorParcela <= sim.sobraMediaMensal ? (
                <span className="text-emerald-400">a parcela cabe na sobra.</span>
              ) : (
                <span className="text-red-400">a parcela é maior que a sobra média; reavalie.</span>
              )}
            </p>
          </Panel>

          <ConverterEmMeta key={`${sim.valor}-${sim.parcelas}`} sim={sim} />

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {sim.cards.map((c, i) => (
              <Panel key={c.cardId} className={i === 0 && c.cabe ? 'border-emerald-600/60' : ''}>
                <div className="flex items-center justify-between">
                  <h3 className="font-medium">
                    {c.nome}
                    {i === 0 && c.cabe && (
                      <span className="ml-2 rounded bg-emerald-900/60 px-1.5 py-0.5 text-[10px] text-emerald-300">recomendado</span>
                    )}
                  </h3>
                  {c.cabe === true && <span className="text-xs text-emerald-400">✓ cabe no limite</span>}
                  {c.cabe === false && <span className="text-xs text-red-400">✕ não cabe</span>}
                  {c.cabe === null && <span className="text-xs text-slate-500">limite desconhecido</span>}
                </div>
                <dl className="mt-2 space-y-1 text-xs text-slate-400">
                  <Row k="Limite livre" v={formatMoney(c.limiteDisponivel)} />
                  <Row k="Comprando hoje, cai na fatura de" v={formatMonth(c.faturaSeComprarHoje)} />
                  {c.faturaSeEsperarMelhorDia && c.melhorDia != null && (
                    <Row k={`Esperando o dia ${c.melhorDia}, cai em`} v={`${formatMonth(c.faturaSeEsperarMelhorDia)} (+1 mês de fôlego)`} />
                  )}
                  <Row k="Dias até pagar (comprando hoje)" v={`${c.diasAteVencimento} dias`} />
                  <Row k="Pior mês do cartão com a compra" v={formatMoney(c.piorMesComprometido)} />
                </dl>
              </Panel>
            ))}
          </div>
          <p className="text-xs text-slate-500">
            Modelo aproximado a partir do dia de fechamento/melhor dia cadastrados; confirme as datas no app do banco.
          </p>
        </>
      )}
    </div>
  )
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between">
      <dt>{k}</dt>
      <dd className="text-slate-200">{v}</dd>
    </div>
  )
}

const PLAN_SKIN: Record<SavingsStatus, string> = {
  ok: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  comeco_posterior: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  horizonte_excedido: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  sem_sobra: 'border-red-500/40 bg-red-600/10 text-red-300',
  sem_dados: 'border-slate-700 bg-slate-800/60 text-slate-300',
}
const PLAN_ICON: Record<SavingsStatus, string> = {
  ok: '🎯',
  comeco_posterior: '🗓️',
  horizonte_excedido: '⚠️',
  sem_sobra: '⛔',
  sem_dados: '📝',
}

/**
 * Converte a compra simulada em meta de poupança. A sugestão de prazo vem do saldo
 * projetado dos próximos meses (planSavings); avisa quando não cabe e sugere começar depois.
 */
function ConverterEmMeta({ sim }: { sim: Simulation }) {
  const plan = planSavings(sim.valor)
  const [aberto, setAberto] = useState(false)
  const [descricao, setDescricao] = useState('')
  const [data, setData] = useState(() => {
    if (plan.mesConclusao) return monthDay(plan.mesConclusao, 31) // último dia do mês previsto
    const d = new Date()
    d.setMonth(d.getMonth() + Math.max(1, sim.parcelas))
    return d.toISOString().slice(0, 10)
  })
  const [criada, setCriada] = useState<string | null>(null)

  if (criada) {
    return (
      <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 text-sm text-emerald-300">
        🎯 Meta <strong>"{criada}"</strong> criada com alvo de {formatMoney(sim.valor)} — acompanhe e vincule investimentos na aba{' '}
        <strong>Metas</strong>.
      </div>
    )
  }

  const podeCriar = plan.status !== 'sem_dados'

  return (
    <Panel>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <p className="text-sm text-slate-300">
          🎯 Prefere juntar em vez de parcelar? Transforme esta compra de{' '}
          <strong className="text-emerald-400">{formatMoney(sim.valor)}</strong> numa meta de poupança.
        </p>
        {!aberto && podeCriar && <Button onClick={() => setAberto(true)}>Transformar em meta</Button>}
      </div>

      {/* sugestão/aviso baseado no saldo projetado dos próximos meses */}
      <div className={`rounded-lg border px-3 py-2 text-sm ${PLAN_SKIN[plan.status]}`}>
        {PLAN_ICON[plan.status]} {plan.mensagem}
      </div>

      {plan.status === 'sem_dados' && (
        <p className="mt-2 text-xs text-slate-500">
          Cadastre suas entradas na aba <strong>Receitas</strong> (e despesas fixas em <strong>Despesas</strong>) para o app
          calcular o prazo ideal. Você ainda pode criar a meta manualmente abaixo.
        </p>
      )}
      {!aberto && plan.status === 'sem_dados' && (
        <div className="mt-3">
          <Button variant="ghost" onClick={() => setAberto(true)}>
            Criar meta mesmo assim
          </Button>
        </div>
      )}

      {aberto && (
        <form
          className="mt-3 flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            const desc = descricao.trim() || `Comprar (${formatMoney(sim.valor)})`
            saveGoal({ descricao: desc, valorAlvo: sim.valor, dataAlvo: data || null })
            setCriada(desc)
          }}
        >
          <div className="min-w-56 flex-1">
            <Label>Descrição da meta</Label>
            <Input value={descricao} onChange={(e) => setDescricao(e.target.value)} placeholder={`Comprar (${formatMoney(sim.valor)})`} autoFocus />
          </div>
          <div>
            <Label>Prazo {plan.mesConclusao ? '(sugerido)' : ''}</Label>
            <Input type="date" value={data} onChange={(e) => setData(e.target.value)} />
          </div>
          <Button type="submit">Criar meta de {formatMoney(sim.valor)}</Button>
          <Button type="button" variant="ghost" onClick={() => setAberto(false)}>
            Cancelar
          </Button>
        </form>
      )}
    </Panel>
  )
}
