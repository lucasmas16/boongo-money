/**
 * Fechamento mensal — paridade com as abas YYYY-MM da planilha:
 * faturas por cartão (status pago/aberto), despesas do mês (com confirmação de valor
 * variável), receitas e lucro/prejuízo. Calculado, nunca copiado.
 */
import { useEffect, useState } from 'react'
import { bump, useDataView } from '../../data/live'
import {
  addOneOffExpense,
  cardTotalsByMonth,
  computedReminders,
  confirmIncome,
  confirmInstanceValue,
  deleteInstance,
  ensureMonthIncomes,
  ensureMonthInstances,
  invoiceStatusMap,
  listCards,
  listIncomes,
  listInstances,
  listPendingAlerts,
  setAlertStatus,
  setInstanceStatus,
  setInvoicePaid,
} from '../../data/repos'
import { formatMoney, parseMoney } from '../../lib/money'
import { currentMonth, formatDate, monthDay } from '../../lib/months'
import {
  Button,
  Card as Panel,
  EmptyState,
  ErrorBox,
  IconCheck,
  IconClose,
  IconPay,
  IconTrash,
  IconUndo,
  Input,
  Label,
  MonthNav,
  RowAction,
  Table,
  Td,
} from '../kit'

export function FechamentoPage() {
  useDataView()
  const [mes, setMes] = useState(currentMonth())

  // materializa as despesas e receitas recorrentes do mês exibido (idempotente)
  useEffect(() => {
    ensureMonthInstances(mes)
    ensureMonthIncomes(mes)
  }, [mes])

  const cards = listCards()
  const totals = cardTotalsByMonth(mes)
  const statusMap = invoiceStatusMap(mes)
  const instances = listInstances(mes)
  const incomes = listIncomes(mes)

  const totalFaturas = [...totals.values()].reduce((a, b) => a + b, 0)
  const totalDesp = totalDespesas(instances)
  const receitaPrev = incomes.reduce((s, i) => s + (i.valorPrevisto ?? 0), 0)
  const receitaEf = incomes.reduce((s, i) => s + (i.valorEfetivo ?? 0), 0)
  const saldo = receitaPrev - (totalFaturas + totalDesp)
  // em aberto (a pagar) = faturas ainda não pagas + despesas do mês não pagas
  const abertoFaturas = cards.reduce(
    (s, c) => s + (statusMap.get(c.id)?.status === 'paga' ? 0 : (totals.get(c.id) ?? 0)),
    0,
  )
  const abertoDesp = instances.reduce((s, i) => s + (i.status === 'pago' ? 0 : (i.valorConfirmado ?? i.valorPrevisto ?? 0)), 0)
  const emAberto = abertoFaturas + abertoDesp

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Fechamento do mês</h2>
        <MonthNav value={mes} onChange={setMes} />
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        <Stat label="Receita prevista" value={formatMoney(receitaPrev)} />
        <Stat label="Receita efetiva" value={formatMoney(receitaEf)} tone="emerald" />
        <Stat label="Faturas de cartão" value={formatMoney(totalFaturas)} />
        <Stat label="Demais despesas" value={formatMoney(totalDesp)} />
        <Stat label="Em aberto (a pagar)" value={formatMoney(emAberto)} tone={emAberto > 0 ? 'amber' : 'emerald'} />
        <Stat label={saldo >= 0 ? 'Sobra prevista' : 'Déficit previsto'} value={formatMoney(saldo)} tone={saldo >= 0 ? 'emerald' : 'red'} />
      </div>

      <AlertsPanel mes={mes} />

      <Panel title="Faturas por cartão">
        {cards.length === 0 ? (
          <EmptyState>Nenhum cartão cadastrado.</EmptyState>
        ) : (
          <Table
            headers={[
              'Cartão',
              { label: 'Vencimento', cls: 'hidden sm:table-cell' },
              { label: 'Melhor dia', align: 'center', cls: 'hidden md:table-cell' },
              { label: 'Total da fatura', align: 'right' },
              { label: 'Status', align: 'center' },
              { label: '', align: 'right' },
            ]}
          >
            {cards.map((c) => {
              const total = totals.get(c.id) ?? 0
              const st = statusMap.get(c.id)
              const paga = st?.status === 'paga'
              return (
                <tr key={c.id}>
                  <Td>{c.nome}</Td>
                  <Td className="hidden text-slate-400 sm:table-cell">{c.diaVencimento ? formatDate(monthDay(mes, c.diaVencimento)) : '—'}</Td>
                  <Td className="hidden text-center text-slate-400 md:table-cell">{c.melhorDiaCompra ? `dia ${c.melhorDiaCompra}` : '—'}</Td>
                  <Td className="text-right font-medium">{formatMoney(total)}</Td>
                  <Td className="text-center">
                    {paga ? (
                      <span className="rounded bg-emerald-900/50 px-1.5 py-0.5 text-[10px] text-emerald-300">paga</span>
                    ) : (
                      <span className="rounded bg-amber-900/40 px-1.5 py-0.5 text-[10px] text-amber-300">aberta</span>
                    )}
                  </Td>
                  <Td className="text-right">
                    <RowAction
                      title={paga ? 'Reabrir fatura' : 'Marcar como paga'}
                      onClick={() => setInvoicePaid(c.id, mes, !paga, paga ? null : total)}
                    >
                      {paga ? <IconUndo /> : <IconPay />}
                    </RowAction>
                  </Td>
                </tr>
              )
            })}
          </Table>
        )}
      </Panel>

      <DespesasDoMes mes={mes} instances={instances} />

      <Panel title="Receitas do mês">
        {incomes.length === 0 ? (
          <EmptyState>Nenhuma receita prevista — cadastre na aba Receitas.</EmptyState>
        ) : (
          <Table
            headers={[
              'Descrição',
              { label: 'Previsto', align: 'right' },
              { label: 'Efetivo', align: 'right' },
              { label: 'Status', align: 'center', cls: 'hidden sm:table-cell' },
              { label: '', align: 'right' },
            ]}
          >
            {incomes.map((i) => (
              <IncomeRow key={i.id} i={i} />
            ))}
          </Table>
        )}
      </Panel>
    </div>
  )
}

function totalDespesas(instances: ReturnType<typeof listInstances>): number {
  return instances.reduce((s, i) => s + (i.valorConfirmado ?? i.valorPrevisto ?? 0), 0)
}

function AlertsPanel({ mes }: { mes: string }) {
  const alerts = listPendingAlerts()
  const reminders = computedReminders(mes)
  if (alerts.length === 0 && reminders.length === 0) return null
  return (
    <div className="rounded-xl border border-amber-900/60 bg-amber-950/30 p-4">
      <h3 className="mb-2 text-sm font-semibold text-amber-300">⚠ Alertas e pendências</h3>
      <ul className="space-y-1.5 text-sm">
        {alerts.map((a) => (
          <li key={a.id} className="flex items-start justify-between gap-3 text-amber-200">
            <span>
              <span className="mr-1.5 rounded bg-amber-900/60 px-1.5 py-0.5 text-[10px] uppercase">{a.tipo}</span>
              {a.mensagem}
            </span>
            <span className="flex shrink-0 gap-1">
              <RowAction title="Marcar como resolvido" onClick={() => setAlertStatus(a.id, 'resolvido')}>
                <IconCheck />
              </RowAction>
              <RowAction title="Ignorar" onClick={() => setAlertStatus(a.id, 'ignorado')}>
                <IconClose />
              </RowAction>
            </span>
          </li>
        ))}
        {reminders.map((r, i) => (
          <li key={`r${i}`} className="text-amber-200/80">
            • {r}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'emerald' | 'red' | 'amber' }) {
  const color =
    tone === 'emerald' ? 'text-emerald-400' : tone === 'red' ? 'text-red-400' : tone === 'amber' ? 'text-amber-400' : 'text-slate-100'
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
      <p className="text-xs text-slate-400">{label}</p>
      <p className={`mt-1 text-lg font-semibold ${color}`}>{value}</p>
    </div>
  )
}

function DespesasDoMes({ mes, instances }: { mes: string; instances: ReturnType<typeof listInstances> }) {
  const [adding, setAdding] = useState(false)

  return (
    <Panel>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-300">Despesas do mês (fixas e avulsas)</h3>
        <Button variant="ghost" onClick={() => setAdding(!adding)}>
          {adding ? 'Fechar' : '+ Despesa avulsa'}
        </Button>
      </div>

      {adding && <AvulsaForm mes={mes} onClose={() => setAdding(false)} />}

      {instances.length === 0 ? (
        <EmptyState>Nenhuma despesa em {mes}. Recorrentes são geradas automaticamente ao cadastrar na aba Despesas.</EmptyState>
      ) : (
        <Table
          headers={[
            'Descrição',
            { label: 'Conta', cls: 'hidden md:table-cell' },
            { label: 'Vencimento', cls: 'hidden sm:table-cell' },
            { label: 'Valor', align: 'right' },
            { label: 'Status', align: 'center' },
            { label: '', align: 'right' },
          ]}
        >
          {instances.map((i) => (
            <InstanceRow key={i.id} i={i} />
          ))}
        </Table>
      )}
    </Panel>
  )
}

function InstanceRow({ i }: { i: ReturnType<typeof listInstances>[number] }) {
  const [confirming, setConfirming] = useState(false)
  const [valor, setValor] = useState(
    i.valorPrevisto != null ? (i.valorPrevisto / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : '',
  )
  const efetivo = i.valorConfirmado ?? i.valorPrevisto
  const precisaConfirmar = i.valorVariavel && i.status === 'previsto'

  return (
    <tr>
      <Td>
        {i.descricao}
        {i.provisionedId == null && (
          <span className="ml-2 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">avulsa</span>
        )}
        {precisaConfirmar && (
          <span className="ml-2 rounded bg-amber-900/50 px-1.5 py-0.5 text-[10px] text-amber-300">confirmar valor</span>
        )}
      </Td>
      <Td className="hidden text-slate-400 md:table-cell">{i.contaNome ?? '—'}</Td>
      <Td className="hidden text-slate-400 sm:table-cell">{formatDate(i.vencimento)}</Td>
      <Td className="text-right">
        {confirming ? (
          <span className="inline-flex items-center gap-1">
            <Input value={valor} onChange={(e) => setValor(e.target.value)} className="w-28 text-right" autoFocus />
            <Button
              onClick={() => {
                const v = parseMoney(valor)
                if (v != null) {
                  confirmInstanceValue(i.id, v)
                  setConfirming(false)
                }
              }}
            >
              OK
            </Button>
          </span>
        ) : (
          <span className={i.valorConfirmado != null ? 'text-emerald-300' : ''}>{formatMoney(efetivo)}</span>
        )}
      </Td>
      <Td className="text-center">
        <StatusBadge i={i} />
      </Td>
      <Td className="text-right">
        {precisaConfirmar && !confirming && (
          <RowAction title="Confirmar o valor real" onClick={() => setConfirming(true)}>
            <IconCheck />
          </RowAction>
        )}
        {i.status !== 'pago' ? (
          <RowAction title="Marcar como paga" onClick={() => setInstanceStatus(i.id, 'pago')}>
            <IconPay />
          </RowAction>
        ) : (
          <RowAction title="Reabrir" onClick={() => setInstanceStatus(i.id, 'previsto')}>
            <IconUndo />
          </RowAction>
        )}
        <RowAction danger title="Excluir do mês" onClick={() => confirm('Excluir esta despesa do mês?') && deleteInstance(i.id)}>
          <IconTrash />
        </RowAction>
      </Td>
    </tr>
  )
}

/**
 * Status exibido no Fechamento:
 * - "previsto": despesa variável cujo valor real ainda não foi confirmado;
 * - "em aberto": valor já conhecido (fixa, ou variável confirmada) mas ainda não paga;
 * - "paga": quitada.
 */
function StatusBadge({ i }: { i: ReturnType<typeof listInstances>[number] }) {
  let cls: string, label: string
  if (i.status === 'pago') {
    cls = 'bg-emerald-900/50 text-emerald-300'
    label = 'paga'
  } else if (i.valorVariavel && i.status === 'previsto') {
    cls = 'bg-slate-800 text-slate-400'
    label = 'previsto'
  } else {
    cls = 'bg-amber-900/40 text-amber-300'
    label = 'em aberto'
  }
  return <span className={`rounded px-1.5 py-0.5 text-[10px] ${cls}`}>{label}</span>
}

/** Linha de receita do mês com confirmação inline do valor efetivamente recebido. */
function IncomeRow({ i }: { i: ReturnType<typeof listIncomes>[number] }) {
  const [confirming, setConfirming] = useState(false)
  const [valor, setValor] = useState(
    i.valorPrevisto != null ? (i.valorPrevisto / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : '',
  )
  const confirmada = i.valorEfetivo != null

  return (
    <tr>
      <Td>
        {i.descricao}
        {i.recorrente && <span className="ml-2 rounded bg-sky-900/60 px-1.5 py-0.5 text-[10px] text-sky-300">REC</span>}
      </Td>
      <Td className="text-right">{formatMoney(i.valorPrevisto)}</Td>
      <Td className="text-right">
        {confirming ? (
          <span className="inline-flex items-center gap-1">
            <Input value={valor} onChange={(e) => setValor(e.target.value)} className="w-28 text-right" autoFocus />
            <Button
              onClick={() => {
                const v = parseMoney(valor)
                if (v != null) {
                  confirmIncome(i.id, v)
                  setConfirming(false)
                }
              }}
            >
              OK
            </Button>
          </span>
        ) : (
          <span className={confirmada ? 'text-emerald-300' : 'text-slate-500'}>{formatMoney(i.valorEfetivo)}</span>
        )}
      </Td>
      <Td className="hidden text-center sm:table-cell">
        {confirmada ? (
          <span className="rounded bg-emerald-900/50 px-1.5 py-0.5 text-[10px] text-emerald-300">confirmada</span>
        ) : (
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">prevista</span>
        )}
      </Td>
      <Td className="text-right">
        {confirming ? (
          <RowAction title="Cancelar" onClick={() => setConfirming(false)}>
            <IconClose />
          </RowAction>
        ) : (
          <RowAction
            title={confirmada ? 'Ajustar o valor recebido' : 'Confirmar valor recebido'}
            onClick={() => setConfirming(true)}
          >
            <IconCheck />
          </RowAction>
        )}
      </Td>
    </tr>
  )
}

function AvulsaForm({ mes, onClose }: { mes: string; onClose: () => void }) {
  const [f, setF] = useState({ descricao: '', valor: '', vencimento: '' })
  const [error, setError] = useState('')

  return (
    <div className="mb-3 rounded-lg border border-slate-700 bg-slate-900 p-4">
      <form
        className="grid grid-cols-2 gap-3 md:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault()
          const valor = parseMoney(f.valor)
          if (!f.descricao.trim()) return setError('Informe a descrição.')
          if (valor == null || valor <= 0) return setError('Valor inválido.')
          addOneOffExpense(mes, f.descricao.trim(), valor, f.vencimento || null)
          bump()
          onClose()
        }}
      >
        <div className="col-span-2">
          <Label>Descrição*</Label>
          <Input value={f.descricao} onChange={(e) => setF({ ...f, descricao: e.target.value })} placeholder="Taxa do condomínio" autoFocus />
        </div>
        <div>
          <Label>Valor (R$)*</Label>
          <Input value={f.valor} onChange={(e) => setF({ ...f, valor: e.target.value })} placeholder="150,00" />
        </div>
        <div>
          <Label>Vencimento</Label>
          <Input type="date" value={f.vencimento} onChange={(e) => setF({ ...f, vencimento: e.target.value })} />
        </div>
        <div className="col-span-2 md:col-span-4">
          <ErrorBox>{error}</ErrorBox>
        </div>
        <div className="col-span-2 flex gap-2 md:col-span-4">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit">Lançar despesa</Button>
        </div>
      </form>
    </div>
  )
}
