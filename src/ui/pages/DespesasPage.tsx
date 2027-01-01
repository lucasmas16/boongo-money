/** Despesas recorrentes (fixas ou variáveis) — geram uma ocorrência por mês dentro da vigência. */
import { useState } from 'react'
import { useDataView } from '../../data/live'
import {
  confirmInstanceValue,
  deleteProvisioned,
  endProvisioned,
  listAccounts,
  listProvisioned,
  listProvisionedForMonth,
  reactivateProvisioned,
  saveProvisioned,
  variableConfirmTargetFor,
  type ExpenseInstance,
  type Provisioned,
  type VariableTarget,
} from '../../data/repos'
import { formatMoney, parseMoney } from '../../lib/money'
import { currentMonth, formatMonth } from '../../lib/months'
import {
  Button,
  Card as Panel,
  EmptyState,
  ErrorBox,
  IconArchive,
  IconCheck,
  IconClose,
  IconEdit,
  IconRefresh,
  IconTrash,
  Input,
  Label,
  MonthNav,
  RowAction,
  Select,
  Table,
  Td,
} from '../kit'

/** 'YYYY-MM' → 'MM/AAAA' (compacto para a tabela). */
function fmtMes(ym: string | null): string {
  if (!ym) return ''
  const [y, m] = ym.split('-')
  return `${m}/${y}`
}

const DESPESA_HEADERS = [
  'Descrição',
  { label: 'Conta de débito', cls: 'hidden md:table-cell' },
  { label: 'Vencimento', align: 'center' as const, cls: 'hidden sm:table-cell' },
  { label: 'Valor no mês', align: 'right' as const },
  { label: 'Variável?', align: 'center' as const, cls: 'hidden md:table-cell' },
  { label: 'Vigência', align: 'center' as const, cls: 'hidden md:table-cell' },
  { label: '', align: 'right' as const },
]

/** Chip do status da ocorrência no mês selecionado (pago/confirmado/previsto). */
function StatusChip({ status, variavel }: { status: ExpenseInstance['status'] | null; variavel: boolean }) {
  if (status === 'pago') return <span className="rounded bg-emerald-900/50 px-1.5 py-0.5 text-[10px] text-emerald-300">pago</span>
  if (status === 'confirmado') return <span className="rounded bg-sky-900/50 px-1.5 py-0.5 text-[10px] text-sky-300">confirmado</span>
  // previsto (ou ainda não materializada): destaca em âmbar quando é variável e aguarda confirmação
  return (
    <span className={`rounded px-1.5 py-0.5 text-[10px] ${variavel ? 'bg-amber-900/50 text-amber-300' : 'bg-slate-800 text-slate-400'}`}>
      previsto
    </span>
  )
}

export function DespesasPage() {
  useDataView()
  const [mes, setMes] = useState(currentMonth())
  const vigentes = listProvisionedForMonth(mes)
  const todas = listProvisioned()
  const [editing, setEditing] = useState<Provisioned | 'new' | null>(null)

  const encerradas = todas
    .filter((p) => !p.ativo)
    .sort((a, b) => (b.desativadaEm ?? '').localeCompare(a.desativadaEm ?? ''))
    .slice(0, 10)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold">Despesas recorrentes</h2>
          <p className="max-w-3xl text-sm text-slate-400">
            Aluguel, financiamentos, contas de consumo… Cada despesa gera uma ocorrência por mês no Fechamento, dentro da
            sua <strong>vigência</strong> (do mês inicial até o final, se houver). Navegue pelos meses para ver as despesas
            de meses anteriores, do atual e dos próximos, com o valor de cada mês. <strong>Encerrar</strong> remove o mês
            selecionado e os próximos (mantendo o que já foi pago e o histórico).
          </p>
        </div>
        <div className="flex items-center gap-2">
          <MonthNav value={mes} onChange={setMes} />
          <Button onClick={() => setEditing('new')}>+ Nova despesa</Button>
        </div>
      </div>

      {editing && <ProvisionedForm item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}

      {todas.length === 0 && !editing && <EmptyState>Nenhuma despesa recorrente cadastrada.</EmptyState>}

      {todas.length > 0 && (
        <Panel>
          <h3 className="mb-2 text-sm font-semibold capitalize text-slate-300">Despesas de {formatMonth(mes)}</h3>
          {vigentes.length === 0 ? (
            <EmptyState>Nenhuma despesa recorrente vigente em {formatMonth(mes)}.</EmptyState>
          ) : (
            <>
              <Table headers={DESPESA_HEADERS}>
                {vigentes.map((p) => (
                  <DespesaRow key={p.id} p={p} mes={mes} valorMes={p.valorMes} statusMes={p.statusMes} onEdit={() => setEditing(p)} />
                ))}
              </Table>
              <p className="mt-3 text-xs text-slate-500">
                O <strong>valor no mês</strong> é o confirmado da ocorrência (ou o previsto, quando ainda não confirmado).
                Para apagar uma ocorrência avulsa de um mês, use a lixeira na linha dela no <strong>Fechamento</strong>. A
                lixeira aqui só aparece em despesas que ainda não geraram nenhum mês (cadastro recente).
              </p>
            </>
          )}
        </Panel>
      )}

      {encerradas.length > 0 && (
        <Panel>
          <h3 className="mb-2 text-sm font-semibold text-slate-300">
            Despesas encerradas <span className="font-normal text-slate-500">(últimas {encerradas.length})</span>
          </h3>
          <Table headers={DESPESA_HEADERS}>
            {encerradas.map((p) => (
              <DespesaRow key={p.id} p={p} mes={mes} valorMes={p.valorPrevisto} statusMes={null} onEdit={() => setEditing(p)} />
            ))}
          </Table>
          <p className="mt-3 text-xs text-slate-500">
            Use <strong>Reativar</strong> para voltar a gerar nos próximos meses. O histórico já pago continua no
            Fechamento dos meses anteriores.
          </p>
        </Panel>
      )}
    </div>
  )
}

/** Linha da tabela de despesas: valor/status do mês selecionado, ações com ícones e confirmação de variável. */
function DespesaRow({
  p,
  mes,
  valorMes,
  statusMes,
  onEdit,
}: {
  p: Provisioned
  mes: string
  valorMes: number
  statusMes: ExpenseInstance['status'] | null
  onEdit: () => void
}) {
  const [target, setTarget] = useState<VariableTarget | null>(null)
  const [valor, setValor] = useState('')

  const abrirConfirmacao = () => {
    const t = variableConfirmTargetFor(p.id, mes)
    if (!t) {
      alert(`Esta despesa não está vigente em ${formatMonth(mes)} — navegue até um mês dentro da vigência para confirmar o valor.`)
      return
    }
    setTarget(t)
    setValor((t.valorSugerido / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 }))
  }

  return (
    <tr className={p.ativo ? '' : 'opacity-60'}>
      <Td>{p.descricao}</Td>
      <Td className="hidden text-slate-400 md:table-cell">{p.contaNome ?? '—'}</Td>
      <Td className="hidden text-center sm:table-cell">{p.diaVencimento ? `dia ${p.diaVencimento}` : '—'}</Td>
      <Td className="text-right">
        <span className="inline-flex items-center justify-end gap-1.5">
          <StatusChip status={statusMes} variavel={p.valorVariavel} />
          {formatMoney(valorMes)}
        </span>
      </Td>
      <Td className="hidden text-center md:table-cell">
        {p.valorVariavel ? (
          <span className="rounded bg-amber-900/50 px-1.5 py-0.5 text-[10px] text-amber-300">variável</span>
        ) : (
          'fixa'
        )}
      </Td>
      <Td className="hidden text-center md:table-cell">
        {p.ativo ? (
          <span className="text-xs text-emerald-400">ativa{p.mesInicio ? ` · desde ${fmtMes(p.mesInicio)}` : ''}</span>
        ) : (
          <span className="text-xs text-slate-500">encerrada{p.mesFim ? ` em ${fmtMes(p.mesFim)}` : ''}</span>
        )}
      </Td>
      <Td className="text-right">
        {target ? (
          <span className="inline-flex items-center gap-1">
            <span className="text-[11px] capitalize text-slate-400">{formatMonth(target.mesRef)}</span>
            <Input value={valor} onChange={(e) => setValor(e.target.value)} className="w-24 text-right" autoFocus />
            <RowAction
              title={`Confirmar ${formatMoney(parseMoney(valor) ?? 0)} para ${formatMonth(target.mesRef)}`}
              onClick={() => {
                const v = parseMoney(valor)
                if (v != null) {
                  confirmInstanceValue(target.instanceId, v)
                  setTarget(null)
                }
              }}
            >
              <IconCheck />
            </RowAction>
            <RowAction title="Cancelar" onClick={() => setTarget(null)}>
              <IconClose />
            </RowAction>
          </span>
        ) : (
          <div className="inline-flex items-center gap-0.5">
            {p.valorVariavel && p.ativo && (
              <RowAction title={`Confirmar o valor real de ${formatMonth(mes)}`} onClick={abrirConfirmacao}>
                <IconCheck />
              </RowAction>
            )}
            <RowAction title="Editar" onClick={onEdit}>
              <IconEdit />
            </RowAction>
            {p.ativo ? (
              <RowAction
                title="Encerrar: remove o mês selecionado e os próximos; mantém o que já foi pago e o histórico"
                onClick={() => {
                  if (
                    confirm(
                      `Encerrar "${p.descricao}" a partir de ${formatMonth(mes)}? Remove este mês e os próximos. O que já foi pago e os meses anteriores são mantidos.`,
                    )
                  )
                    endProvisioned(p.id, mes)
                }}
              >
                <IconArchive />
              </RowAction>
            ) : (
              <RowAction title="Reativar: voltar a gerar nos próximos meses" onClick={() => reactivateProvisioned(p.id)}>
                <IconRefresh />
              </RowAction>
            )}
            {p.ocorrencias === 0 && (
              <RowAction
                danger
                title="Excluir (sem histórico gerado)"
                onClick={() => confirm(`Excluir "${p.descricao}"?`) && deleteProvisioned(p.id)}
              >
                <IconTrash />
              </RowAction>
            )}
          </div>
        )}
      </Td>
    </tr>
  )
}

function ProvisionedForm({ item, onClose }: { item: Provisioned | null; onClose: () => void }) {
  const accounts = listAccounts()
  const [f, setF] = useState({
    descricao: item?.descricao ?? '',
    accountId: item?.accountId ?? '',
    valor: item ? (item.valorPrevisto / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : '',
    dia: item?.diaVencimento?.toString() ?? '',
    variavel: item?.valorVariavel ?? false,
    mesInicio: item?.mesInicio ?? currentMonth(),
    mesFim: item?.mesFim ?? '',
  })
  const [error, setError] = useState('')

  return (
    <Panel title={item ? `Editar ${item.descricao}` : 'Nova despesa recorrente'}>
      <form
        className="grid grid-cols-2 gap-3 md:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault()
          const valor = parseMoney(f.valor)
          if (!f.descricao.trim()) return setError('Informe a descrição.')
          if (valor == null || valor <= 0) return setError('Valor inválido.')
          if (f.mesFim && f.mesInicio && f.mesFim < f.mesInicio) return setError('O fim da vigência é anterior ao início.')
          saveProvisioned({
            id: item?.id,
            descricao: f.descricao.trim(),
            accountId: f.accountId || null,
            valorPrevisto: valor,
            diaVencimento: f.dia ? Math.min(31, Math.max(1, Number(f.dia))) : null,
            recorrencia: 'mensal',
            valorVariavel: f.variavel,
            mesInicio: f.mesInicio || null,
            mesFim: f.mesFim || null,
          })
          onClose()
        }}
      >
        <div className="col-span-2 md:col-span-3">
          <Label>Descrição*</Label>
          <Input value={f.descricao} onChange={(e) => setF({ ...f, descricao: e.target.value })} placeholder="Conta de luz" autoFocus />
        </div>
        <div>
          <Label>Conta de débito</Label>
          <Select value={f.accountId} onChange={(e) => setF({ ...f, accountId: e.target.value })}>
            <option value="">— nenhuma —</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.banco}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Valor previsto (R$)*</Label>
          <Input value={f.valor} onChange={(e) => setF({ ...f, valor: e.target.value })} placeholder="250,00" />
        </div>
        <div>
          <Label>Dia do vencimento</Label>
          <Input type="number" min={1} max={31} value={f.dia} onChange={(e) => setF({ ...f, dia: e.target.value })} />
        </div>
        <div>
          <Label>Vigente a partir de*</Label>
          <Input type="month" value={f.mesInicio} onChange={(e) => setF({ ...f, mesInicio: e.target.value })} />
        </div>
        <div>
          <Label>Vigente até (opcional)</Label>
          <Input type="month" value={f.mesFim} onChange={(e) => setF({ ...f, mesFim: e.target.value })} />
        </div>
        <label className="col-span-2 flex cursor-pointer items-center gap-2 text-sm text-slate-300 md:col-span-3">
          <input type="checkbox" checked={f.variavel} onChange={(e) => setF({ ...f, variavel: e.target.checked })} className="accent-emerald-500" />
          Valor variável — pede confirmação do valor real antes do vencimento (ex.: conta de luz)
        </label>
        <div className="col-span-2 md:col-span-3">
          <ErrorBox>{error}</ErrorBox>
        </div>
        <div className="col-span-2 flex gap-2 md:col-span-3">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit">Salvar despesa</Button>
        </div>
      </form>
      <p className="mt-3 text-xs text-slate-500">
        A despesa será gerada automaticamente em cada mês de <strong>{f.mesInicio ? fmtMes(f.mesInicio) : 'agora'}</strong>
        {f.mesFim ? ` até ${fmtMes(f.mesFim)}` : ' em diante'}. Deixe o fim em branco para uma recorrência sem prazo.
      </p>
    </Panel>
  )
}
