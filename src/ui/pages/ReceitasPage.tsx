/** Receitas: previsão por mês + confirmação do valor efetivo. */
import { useEffect, useState } from 'react'
import { useDataView } from '../../data/live'
import { confirmIncome, ensureMonthIncomes, listIncomes, removeIncome, saveIncome } from '../../data/repos'
import { formatMoney, parseMoney } from '../../lib/money'
import { currentMonth, formatMonth } from '../../lib/months'
import { Button, Card as Panel, EmptyState, ErrorBox, IconCheck, IconTrash, Input, Label, MonthNav, RowAction, Select, Table, Td } from '../kit'

export function ReceitasPage() {
  useDataView()
  const [mes, setMes] = useState(currentMonth())
  const [adding, setAdding] = useState(false)

  // materializa as receitas recorrentes do mês exibido (idempotente)
  useEffect(() => {
    ensureMonthIncomes(mes)
  }, [mes])

  const incomes = listIncomes(mes)
  const totalPrev = incomes.reduce((s, i) => s + (i.valorPrevisto ?? 0), 0)
  const totalEf = incomes.reduce((s, i) => s + (i.valorEfetivo ?? 0), 0)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Receitas</h2>
        <div className="flex items-center gap-2">
          <MonthNav value={mes} onChange={setMes} />
          <Button onClick={() => setAdding(!adding)}>{adding ? 'Fechar' : '+ Receita'}</Button>
        </div>
      </div>

      {adding && <IncomeForm mes={mes} onClose={() => setAdding(false)} />}

      <Panel>
        {incomes.length === 0 ? (
          <EmptyState>Nenhuma receita em {mes}.</EmptyState>
        ) : (
          <>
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
                <IncomeRow key={i.id} income={i} />
              ))}
            </Table>
            <div className="mt-3 flex justify-end gap-6 border-t border-slate-800 pt-3 text-sm">
              <span className="text-slate-400">
                Previsto: <strong className="text-slate-200">{formatMoney(totalPrev)}</strong>
              </span>
              <span className="text-slate-400">
                Efetivo: <strong className="text-emerald-400">{formatMoney(totalEf)}</strong>
              </span>
            </div>
          </>
        )}
      </Panel>
    </div>
  )
}

function IncomeRow({ income }: { income: ReturnType<typeof listIncomes>[number] }) {
  const [confirming, setConfirming] = useState(false)
  const [valor, setValor] = useState(income.valorPrevisto != null ? (income.valorPrevisto / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : '')

  return (
    <tr>
      <Td>
        {income.descricao}
        {income.recorrente && <span className="ml-2 rounded bg-sky-900/60 px-1.5 py-0.5 text-[10px] text-sky-300">REC</span>}
        {income.valorVariavel ? (
          <span className="ml-2 rounded bg-amber-900/50 px-1.5 py-0.5 text-[10px] text-amber-300">variável</span>
        ) : (
          <span className="ml-2 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">fixa</span>
        )}
      </Td>
      <Td className="text-right">{formatMoney(income.valorPrevisto)}</Td>
      <Td className="text-right">
        {confirming ? (
          <span className="inline-flex items-center gap-1">
            <Input value={valor} onChange={(e) => setValor(e.target.value)} className="w-28 text-right" autoFocus />
            <Button
              onClick={() => {
                const v = parseMoney(valor)
                if (v != null) {
                  confirmIncome(income.id, v)
                  setConfirming(false)
                }
              }}
            >
              OK
            </Button>
          </span>
        ) : (
          <span className={income.valorEfetivo != null ? 'text-emerald-400' : 'text-slate-500'}>
            {formatMoney(income.valorEfetivo)}
          </span>
        )}
      </Td>
      <Td className="hidden text-center sm:table-cell">
        {income.valorEfetivo != null ? (
          <span className="rounded bg-emerald-900/50 px-1.5 py-0.5 text-[10px] text-emerald-300">confirmada</span>
        ) : (
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">prevista</span>
        )}
      </Td>
      <Td className="text-right">
        {income.valorVariavel && income.valorEfetivo == null && !confirming && (
          <RowAction title="Confirmar valor recebido" onClick={() => setConfirming(true)}>
            <IconCheck />
          </RowAction>
        )}
        <RowAction
          danger
          title={income.provisionedIncomeId ? 'Cancelar recorrência (este mês e os próximos)' : 'Excluir receita'}
          onClick={() => {
            const msg = income.provisionedIncomeId
              ? `Cancelar a receita recorrente "${income.descricao}"? Remove ${formatMonth(income.mesRef)} (mesmo confirmada) e os próximos meses ainda não confirmados; meses anteriores e recebimentos já confirmados são mantidos.`
              : 'Excluir esta receita?'
            if (confirm(msg)) removeIncome(income)
          }}
        >
          <IconTrash />
        </RowAction>
      </Td>
    </tr>
  )
}

function IncomeForm({ mes, onClose }: { mes: string; onClose: () => void }) {
  const [f, setF] = useState({ descricao: '', valor: '', recorrente: false, variavel: false, mesFim: '' })
  const [error, setError] = useState('')

  return (
    <Panel title={`Nova receita em ${mes}`}>
      <form
        className="grid grid-cols-2 gap-3 md:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault()
          const valor = parseMoney(f.valor)
          if (!f.descricao.trim()) return setError('Informe a descrição.')
          if (valor == null || valor <= 0) return setError('Valor inválido.')
          if (f.recorrente && f.mesFim && f.mesFim < mes) return setError('O prazo final é anterior ao mês inicial.')
          saveIncome({
            descricao: f.descricao.trim(),
            mesRef: mes,
            valorPrevisto: valor,
            recorrente: f.recorrente,
            valorVariavel: f.variavel,
            mesFim: f.recorrente ? f.mesFim || null : null,
          })
          onClose()
        }}
      >
        <div className="col-span-2">
          <Label>Descrição*</Label>
          <Input value={f.descricao} onChange={(e) => setF({ ...f, descricao: e.target.value })} placeholder="Salário" autoFocus />
        </div>
        <div>
          <Label>{f.variavel ? 'Valor previsto (R$)*' : 'Valor (R$)*'}</Label>
          <Input value={f.valor} onChange={(e) => setF({ ...f, valor: e.target.value })} placeholder="5.000,00" />
        </div>
        <div>
          <Label>Tipo de valor</Label>
          <Select value={f.variavel ? 'variavel' : 'fixa'} onChange={(e) => setF({ ...f, variavel: e.target.value === 'variavel' })}>
            <option value="fixa">Fixo (sem confirmação)</option>
            <option value="variavel">Variável (confirma o recebido)</option>
          </Select>
        </div>
        <label className="flex cursor-pointer items-end gap-2 pb-2 text-sm text-slate-300">
          <input type="checkbox" checked={f.recorrente} onChange={(e) => setF({ ...f, recorrente: e.target.checked })} className="accent-emerald-500" />
          Recorrente
        </label>
        {f.recorrente && (
          <div>
            <Label>Prazo final (opcional)</Label>
            <Input type="month" value={f.mesFim} onChange={(e) => setF({ ...f, mesFim: e.target.value })} />
          </div>
        )}
        <div className="col-span-2 md:col-span-4">
          <ErrorBox>{error}</ErrorBox>
        </div>
        <div className="col-span-2 flex gap-2 md:col-span-4">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit">Salvar receita</Button>
        </div>
      </form>
      <p className="mt-3 text-xs text-slate-500">
        {f.variavel
          ? 'Variável: você confirma o valor realmente recebido a cada mês.'
          : 'Fixa: é considerada recebida automaticamente no valor previsto quando o mês chega — sem confirmação.'}
        {f.recorrente && ` Recorrente de ${formatMonth(mes)}${f.mesFim ? ` até ${formatMonth(f.mesFim)}` : ' em diante'}.`}
      </p>
    </Panel>
  )
}
