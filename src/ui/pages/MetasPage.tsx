/** Metas: valor alvo, data e vínculo a investimentos (com % para não contar o mesmo dinheiro duas vezes). */
import { useState } from 'react'
import { useDataView } from '../../data/live'
import {
  allocatedPercent,
  deleteGoal,
  linkGoalInvestment,
  listGoals,
  listInvestments,
  saveGoal,
  setGoalStatus,
  unlinkGoalInvestment,
  type Goal,
} from '../../data/repos'
import { formatMoney, parseMoney } from '../../lib/money'
import { currentMonth, formatDate } from '../../lib/months'
import { Button, Card as Panel, EmptyState, ErrorBox, IconCheck, IconClose, IconEdit, IconTrash, Input, Label, RowAction, Select } from '../kit'

export function MetasPage() {
  useDataView()
  const goals = listGoals()
  const [editing, setEditing] = useState<Goal | 'new' | null>(null)

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Metas</h2>
        <Button onClick={() => setEditing('new')}>+ Nova meta</Button>
      </div>

      {editing && <GoalForm goal={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}

      {goals.length === 0 && !editing && <EmptyState>Nenhuma meta cadastrada. Defina um objetivo e vincule investimentos.</EmptyState>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {goals.map((g) => (
          <GoalCard key={g.id} goal={g} onEdit={() => setEditing(g)} />
        ))}
      </div>
    </div>
  )
}

function GoalCard({ goal, onEdit }: { goal: Goal; onEdit: () => void }) {
  const [linking, setLinking] = useState(false)
  const [editingLink, setEditingLink] = useState<string | null>(null)
  const [editPct, setEditPct] = useState('')
  const pct = goal.valorAlvo > 0 ? Math.min(100, (goal.valorAlcancado / goal.valorAlvo) * 100) : 0
  const mesesRestantes = goal.dataAlvo
    ? Math.max(
        0,
        (Number(goal.dataAlvo.slice(0, 4)) - Number(currentMonth().slice(0, 4))) * 12 +
          (Number(goal.dataAlvo.slice(5, 7)) - Number(currentMonth().slice(5, 7))),
      )
    : null
  const faltante = Math.max(0, goal.valorAlvo - goal.valorAlcancado)
  const aporteNecessario = mesesRestantes && mesesRestantes > 0 ? Math.ceil(faltante / mesesRestantes) : null
  const concluida = goal.status === 'concluida' || pct >= 100

  return (
    <Panel>
      <div className="flex items-start justify-between">
        <div>
          <h3 className="font-medium">
            {goal.descricao}
            {concluida && <span className="ml-2 rounded bg-emerald-900/60 px-1.5 py-0.5 text-[10px] text-emerald-300">🎉 concluída</span>}
          </h3>
          <p className="text-xs text-slate-500">
            {formatMoney(goal.valorAlvo)} até {goal.dataAlvo ? formatDate(goal.dataAlvo) : '—'}
          </p>
        </div>
        <span className="flex gap-1">
          <RowAction title="Editar" onClick={onEdit}>
            <IconEdit />
          </RowAction>
          {!concluida && goal.valorAlcancado >= goal.valorAlvo && (
            <RowAction title="Marcar como concluída" onClick={() => setGoalStatus(goal.id, 'concluida')}>
              <IconCheck />
            </RowAction>
          )}
          <RowAction danger title="Excluir" onClick={() => confirm(`Excluir a meta "${goal.descricao}"?`) && deleteGoal(goal.id)}>
            <IconTrash />
          </RowAction>
        </span>
      </div>

      <div className="mt-3">
        <div className="mb-1 flex justify-between text-xs">
          <span className="text-slate-400">
            {formatMoney(goal.valorAlcancado)} de {formatMoney(goal.valorAlvo)}
          </span>
          <span className={concluida ? 'text-emerald-400' : 'text-slate-300'}>{pct.toFixed(0)}%</span>
        </div>
        <div className="h-2.5 overflow-hidden rounded-full bg-slate-800">
          <div className={`h-full rounded-full ${concluida ? 'bg-emerald-500' : 'bg-emerald-600/80'}`} style={{ width: `${pct}%` }} />
        </div>
        {aporteNecessario != null && !concluida && (
          <p className="mt-1.5 text-xs text-slate-400">
            Para chegar lá: <strong className="text-slate-200">{formatMoney(aporteNecessario)}/mês</strong> por {mesesRestantes} meses
          </p>
        )}
      </div>

      <div className="mt-3 border-t border-slate-800 pt-2">
        <div className="mb-1 flex items-center justify-between">
          <p className="text-xs font-medium text-slate-400">Investimentos vinculados</p>
          <button className="text-xs text-emerald-400 hover:text-emerald-300" onClick={() => setLinking(!linking)}>
            {linking ? 'fechar' : '+ vincular'}
          </button>
        </div>
        {goal.links.length === 0 && <p className="text-xs text-slate-600">Nenhum — vincule investimentos para acompanhar o progresso.</p>}
        <ul className="space-y-1 text-xs text-slate-300">
          {goal.links.map((l) => {
            const editando = editingLink === l.investmentId
            const livre = 100 - allocatedPercent(l.investmentId, goal.id)
            return (
              <li key={l.investmentId} className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1">
                  <span className="truncate">{l.instituicao}</span>
                  {editando ? (
                    <span className="inline-flex items-center gap-1">
                      <Input value={editPct} onChange={(e) => setEditPct(e.target.value)} className="w-14 text-right" autoFocus />
                      <span className="text-slate-500">% · livre {livre}%</span>
                    </span>
                  ) : (
                    <span className="text-slate-500">({l.percentual}%)</span>
                  )}
                </span>
                <span className="flex items-center gap-2">
                  {formatMoney(Math.round((l.valorAtual * l.percentual) / 100))}
                  {editando ? (
                    <>
                      <RowAction
                        title="Salvar %"
                        onClick={() => {
                          const p = Number(editPct)
                          if (!(p > 0 && p <= 100)) return alert('Percentual inválido (1–100).')
                          const err = linkGoalInvestment(goal.id, l.investmentId, p)
                          if (err) alert(err)
                          else setEditingLink(null)
                        }}
                      >
                        <IconCheck />
                      </RowAction>
                      <RowAction title="Cancelar" onClick={() => setEditingLink(null)}>
                        <IconClose />
                      </RowAction>
                    </>
                  ) : (
                    <>
                      <RowAction
                        title="Alterar %"
                        onClick={() => {
                          setEditingLink(l.investmentId)
                          setEditPct(String(l.percentual))
                        }}
                      >
                        <IconEdit />
                      </RowAction>
                      <RowAction danger title="Desvincular" onClick={() => unlinkGoalInvestment(goal.id, l.investmentId)}>
                        <IconClose />
                      </RowAction>
                    </>
                  )}
                </span>
              </li>
            )
          })}
        </ul>
        {linking && <LinkForm goal={goal} onClose={() => setLinking(false)} />}
      </div>
    </Panel>
  )
}

function LinkForm({ goal, onClose }: { goal: Goal; onClose: () => void }) {
  const investments = listInvestments().filter((i) => !goal.links.some((l) => l.investmentId === i.id))
  const [invId, setInvId] = useState('')
  const [pct, setPct] = useState('100')
  const [error, setError] = useState('')
  const livre = invId ? 100 - allocatedPercent(invId, goal.id) : null

  return (
    <form
      className="mt-2 flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (!invId) return setError('Selecione um investimento.')
        const p = Number(pct)
        if (!(p > 0 && p <= 100)) return setError('Percentual inválido (1–100).')
        const err = linkGoalInvestment(goal.id, invId, p)
        if (err) setError(err)
        else onClose()
      }}
    >
      <div className="min-w-44 flex-1">
        <Label>Investimento</Label>
        <Select value={invId} onChange={(e) => setInvId(e.target.value)}>
          <option value="">— selecione —</option>
          {investments.map((i) => (
            <option key={i.id} value={i.id}>
              {i.instituicao} ({formatMoney(i.valorAtual ?? i.valorAportado)})
            </option>
          ))}
        </Select>
      </div>
      <div className="w-24">
        <Label>% alocada{livre != null && <span className="text-slate-500"> (livre: {livre}%)</span>}</Label>
        <Input type="number" min={1} max={100} value={pct} onChange={(e) => setPct(e.target.value)} />
      </div>
      <Button type="submit">Vincular</Button>
      {error && <p className="w-full text-xs text-red-400">{error}</p>}
    </form>
  )
}

function GoalForm({ goal, onClose }: { goal: Goal | null; onClose: () => void }) {
  const [f, setF] = useState({
    descricao: goal?.descricao ?? '',
    valor: goal ? (goal.valorAlvo / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : '',
    data: goal?.dataAlvo ?? '',
  })
  const [invId, setInvId] = useState('')
  const [invPct, setInvPct] = useState('100')
  const [error, setError] = useState('')
  const investments = goal ? [] : listInvestments()
  const livreInv = invId ? 100 - allocatedPercent(invId) : null

  return (
    <Panel title={goal ? `Editar ${goal.descricao}` : 'Nova meta'}>
      <form
        className="grid grid-cols-2 gap-3 md:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault()
          const valor = parseMoney(f.valor)
          if (!f.descricao.trim()) return setError('Informe a descrição.')
          if (valor == null || valor <= 0) return setError('Valor alvo inválido.')
          let pct = 0
          if (!goal && invId) {
            pct = Number(invPct)
            if (!(pct > 0 && pct <= 100)) return setError('Percentual do investimento inválido (1–100).')
            if (livreInv != null && pct > livreInv) return setError(`Apenas ${livreInv}% deste investimento está livre.`)
          }
          const id = saveGoal({ id: goal?.id, descricao: f.descricao.trim(), valorAlvo: valor, dataAlvo: f.data || null })
          if (!goal && invId) {
            const err = linkGoalInvestment(id, invId, pct)
            if (err) return setError(err)
          }
          onClose()
        }}
      >
        <div className="col-span-2">
          <Label>Descrição*</Label>
          <Input value={f.descricao} onChange={(e) => setF({ ...f, descricao: e.target.value })} placeholder="Entrada do apartamento" autoFocus />
        </div>
        <div>
          <Label>Valor total (R$)*</Label>
          <Input value={f.valor} onChange={(e) => setF({ ...f, valor: e.target.value })} placeholder="50.000,00" />
        </div>
        <div>
          <Label>Data para realização</Label>
          <Input type="date" value={f.data} onChange={(e) => setF({ ...f, data: e.target.value })} />
        </div>
        {!goal && (
          <>
            <div className="col-span-2">
              <Label>Vincular investimento (opcional)</Label>
              <Select value={invId} onChange={(e) => setInvId(e.target.value)}>
                <option value="">— nenhum —</option>
                {investments.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.instituicao} ({formatMoney(i.valorAtual ?? i.valorAportado)})
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label>
                % alocada{livreInv != null && <span className="text-slate-500"> (livre: {livreInv}%)</span>}
              </Label>
              <Input type="number" min={1} max={100} value={invPct} onChange={(e) => setInvPct(e.target.value)} disabled={!invId} />
            </div>
            <div className="hidden md:block" />
          </>
        )}
        <div className="col-span-2 md:col-span-4">
          <ErrorBox>{error}</ErrorBox>
        </div>
        <div className="col-span-2 flex gap-2 md:col-span-4">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit">Salvar meta</Button>
        </div>
      </form>
    </Panel>
  )
}
