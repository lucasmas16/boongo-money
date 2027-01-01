/** Investimentos: aportes, valor atual, instituição, tipo, indexador e data prevista de resgate. */
import { useState } from 'react'
import { useDataView } from '../../data/live'
import {
  TIPO_INVESTIMENTO,
  deleteInvestment,
  listInvestments,
  saveInvestment,
  type Investment,
} from '../../data/repos'
import { formatMoney, parseMoney } from '../../lib/money'
import { formatDate } from '../../lib/months'
import { Button, Card as Panel, EmptyState, ErrorBox, IconEdit, IconTrash, Input, Label, RowAction, Select, Table, Td } from '../kit'

export function InvestimentosPage() {
  useDataView()
  const items = listInvestments()
  const [editing, setEditing] = useState<Investment | 'new' | null>(null)
  const totalAportado = items.reduce((s, i) => s + i.valorAportado, 0)
  const totalAtual = items.reduce((s, i) => s + (i.valorAtual ?? i.valorAportado), 0)

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold">Investimentos</h2>
          <p className="text-sm text-slate-400">
            Aportado: <strong className="text-slate-200">{formatMoney(totalAportado)}</strong> · Atual:{' '}
            <strong className={totalAtual >= totalAportado ? 'text-emerald-400' : 'text-red-400'}>{formatMoney(totalAtual)}</strong>
            {totalAportado > 0 && (
              <span className="ml-1 text-xs text-slate-500">
                ({(((totalAtual - totalAportado) / totalAportado) * 100).toFixed(1)}%)
              </span>
            )}
          </p>
        </div>
        <Button onClick={() => setEditing('new')}>+ Novo investimento</Button>
      </div>

      {editing && <InvestmentForm item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}

      {items.length === 0 && !editing ? (
        <EmptyState>Nenhum investimento cadastrado.</EmptyState>
      ) : (
        <Panel>
          <Table
            headers={[
              'Instituição',
              { label: 'Tipo', cls: 'hidden sm:table-cell' },
              { label: 'Indexador', align: 'center', cls: 'hidden md:table-cell' },
              { label: 'Aportado', align: 'right', cls: 'hidden sm:table-cell' },
              { label: 'Valor atual', align: 'right' },
              { label: 'Resgate previsto', align: 'center', cls: 'hidden md:table-cell' },
              { label: '', align: 'right' },
            ]}
          >
            {items.map((i) => (
              <tr key={i.id}>
                <Td>{i.instituicao}</Td>
                <Td className="hidden text-slate-400 sm:table-cell">{TIPO_INVESTIMENTO[i.tipo]}</Td>
                <Td className="hidden text-center text-slate-400 md:table-cell">{i.indexador ?? '—'}</Td>
                <Td className="hidden text-right sm:table-cell">{formatMoney(i.valorAportado)}</Td>
                <Td className={`text-right ${i.valorAtual != null && i.valorAtual >= i.valorAportado ? 'text-emerald-400' : ''}`}>
                  {formatMoney(i.valorAtual ?? i.valorAportado)}
                </Td>
                <Td className="hidden text-center text-slate-400 md:table-cell">{formatDate(i.dataPrevistaResgate)}</Td>
                <Td className="text-right">
                  <RowAction title="Editar" onClick={() => setEditing(i)}>
                    <IconEdit />
                  </RowAction>
                  <RowAction
                    danger
                    title="Excluir"
                    onClick={() => {
                      if (!confirm(`Excluir ${i.instituicao}?`)) return
                      if (!deleteInvestment(i.id)) alert('Este investimento está vinculado a uma meta — desvincule antes de excluir.')
                    }}
                  >
                    <IconTrash />
                  </RowAction>
                </Td>
              </tr>
            ))}
          </Table>
        </Panel>
      )}
    </div>
  )
}

function InvestmentForm({ item, onClose }: { item: Investment | null; onClose: () => void }) {
  const [f, setF] = useState({
    instituicao: item?.instituicao ?? '',
    tipo: item?.tipo ?? ('renda_fixa' as Investment['tipo']),
    indexador: item?.indexador ?? '',
    aportado: item ? (item.valorAportado / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : '',
    atual: item?.valorAtual != null ? (item.valorAtual / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : '',
    dataAporte: item?.dataAporte ?? '',
    dataResgate: item?.dataPrevistaResgate ?? '',
  })
  const [error, setError] = useState('')

  return (
    <Panel title={item ? `Editar ${item.instituicao}` : 'Novo investimento'}>
      <form
        className="grid grid-cols-2 gap-3 md:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault()
          const aportado = parseMoney(f.aportado)
          if (!f.instituicao.trim()) return setError('Informe a instituição.')
          if (aportado == null || aportado < 0) return setError('Valor aportado inválido.')
          saveInvestment({
            id: item?.id,
            instituicao: f.instituicao.trim(),
            tipo: f.tipo,
            indexador: f.indexador.trim() || null,
            valorAportado: aportado,
            valorAtual: parseMoney(f.atual),
            dataAporte: f.dataAporte || null,
            dataPrevistaResgate: f.dataResgate || null,
            observacao: item?.observacao ?? null,
          })
          onClose()
        }}
      >
        <div className="col-span-2">
          <Label>Instituição / aplicação*</Label>
          <Input value={f.instituicao} onChange={(e) => setF({ ...f, instituicao: e.target.value })} placeholder="Tesouro Selic 2029" autoFocus />
        </div>
        <div>
          <Label>Tipo</Label>
          <Select value={f.tipo} onChange={(e) => setF({ ...f, tipo: e.target.value as Investment['tipo'] })}>
            {Object.entries(TIPO_INVESTIMENTO).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Indexador</Label>
          <Input value={f.indexador} onChange={(e) => setF({ ...f, indexador: e.target.value })} placeholder="CDI / IPCA / pré" />
        </div>
        <div>
          <Label>Valor aportado (R$)*</Label>
          <Input value={f.aportado} onChange={(e) => setF({ ...f, aportado: e.target.value })} placeholder="10.000,00" />
        </div>
        <div>
          <Label>Valor atual (R$)</Label>
          <Input value={f.atual} onChange={(e) => setF({ ...f, atual: e.target.value })} placeholder="se souber" />
        </div>
        <div>
          <Label>Data do aporte</Label>
          <Input type="date" value={f.dataAporte} onChange={(e) => setF({ ...f, dataAporte: e.target.value })} />
        </div>
        <div>
          <Label>Resgate previsto</Label>
          <Input type="date" value={f.dataResgate} onChange={(e) => setF({ ...f, dataResgate: e.target.value })} />
        </div>
        <div className="col-span-2 md:col-span-4">
          <ErrorBox>{error}</ErrorBox>
        </div>
        <div className="col-span-2 flex gap-2 md:col-span-4">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit">Salvar investimento</Button>
        </div>
      </form>
    </Panel>
  )
}
