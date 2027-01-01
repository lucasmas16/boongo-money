/** Contas bancárias: saldo, cheque especial, extrato importado por mês e despesas vinculadas. */
import { useState } from 'react'
import { useDataView } from '../../data/live'
import {
  accountMonthSummary,
  deleteAccount,
  deleteAccountTransaction,
  listAccountTransactions,
  listAccounts,
  listProvisioned,
  saveAccount,
  type Account,
} from '../../data/repos'
import { formatMoney, parseMoney } from '../../lib/money'
import { currentMonth, formatDate, formatMonth } from '../../lib/months'
import { Button, Card as Panel, EmptyState, ErrorBox, IconTrash, Input, Label, MonthNav, RowAction, Table, Td } from '../kit'
import { AccountStatementImport } from './AccountStatementImport'

export function AccountsPage() {
  useDataView()
  const accounts = listAccounts()
  const provisioned = listProvisioned()
  const [mes, setMes] = useState(currentMonth())
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [editing, setEditing] = useState<Account | 'new' | null>(null)
  const selected = accounts.find((a) => a.id === selectedId) ?? null

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Contas bancárias</h2>
        <div className="flex items-center gap-2">
          <MonthNav value={mes} onChange={setMes} />
          <Button onClick={() => setEditing('new')}>+ Nova conta</Button>
        </div>
      </div>

      {editing && <AccountForm account={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}

      {accounts.length === 0 && !editing && <EmptyState>Nenhuma conta cadastrada.</EmptyState>}

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {accounts.map((a) => {
          const linked = provisioned.filter((p) => p.accountId === a.id && p.ativo)
          const debitosMes = linked.reduce((s, p) => s + p.valorPrevisto, 0)
          const sum = accountMonthSummary(a.id, mes)
          return (
            <button
              key={a.id}
              onClick={() => setSelectedId(a.id === selectedId ? null : a.id)}
              className={`rounded-xl border p-4 text-left transition-colors ${
                a.id === selectedId ? 'border-emerald-500 bg-emerald-600/10' : 'border-slate-800 bg-slate-900/60 hover:border-slate-600'
              }`}
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-medium">{a.banco}</h3>
                  {a.apelido && <p className="text-xs text-slate-500">{a.apelido}</p>}
                </div>
                {sum.temExtrato ? (
                  sum.completo ? (
                    <span className="rounded bg-emerald-900/60 px-1.5 py-0.5 text-[10px] text-emerald-300" title="Extrato do mês completo">
                      ✓ extrato
                    </span>
                  ) : (
                    <span className="rounded bg-amber-900/50 px-1.5 py-0.5 text-[10px] text-amber-300" title="Extrato parcial — mês ainda em curso ou incompleto">
                      extrato pendente
                    </span>
                  )
                ) : (
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-500">sem extrato</span>
                )}
              </div>
              <dl className="mt-3 space-y-1 text-sm">
                <div className="flex justify-between">
                  <dt className="text-slate-400">Saldo</dt>
                  <dd className={a.saldo < 0 ? 'text-red-400' : 'text-emerald-400'}>{formatMoney(a.saldo)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-400 capitalize">Movimento ({formatMonth(mes)})</dt>
                  <dd className="text-slate-300">
                    <span className="text-emerald-400">+{formatMoney(sum.entradas)}</span>{' '}
                    <span className="text-red-400">−{formatMoney(sum.saidas)}</span>
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-400">Cheque especial</dt>
                  <dd>{formatMoney(a.limiteChequeEspecial)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-400">Débitos mensais vinculados</dt>
                  <dd className="text-amber-300">{formatMoney(debitosMes)}</dd>
                </div>
              </dl>
            </button>
          )
        })}
      </div>

      {selected && (
        <AccountDetail
          account={selected}
          mes={mes}
          linked={provisioned.filter((p) => p.accountId === selected.id && p.ativo)}
          onEdit={() => setEditing(selected)}
          onDeleted={() => setSelectedId(null)}
        />
      )}
    </div>
  )
}

function AccountDetail({
  account,
  mes,
  linked,
  onEdit,
  onDeleted,
}: {
  account: Account
  mes: string
  linked: ReturnType<typeof listProvisioned>
  onEdit: () => void
  onDeleted: () => void
}) {
  const [importing, setImporting] = useState(false)
  const txs = listAccountTransactions(account.id, mes)
  const sum = accountMonthSummary(account.id, mes)

  return (
    <Panel>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-200">
          <span className="capitalize">
            Extrato — {account.banco} · {formatMonth(mes)}
          </span>
          {sum.temExtrato && !sum.completo && (
            <span className="rounded bg-amber-900/50 px-1.5 py-0.5 text-[10px] font-normal text-amber-300" title="O extrato deste mês ainda é parcial (enviado antes do fim do mês).">
              pendente
            </span>
          )}
          {sum.suspeitos > 0 && (
            <span className="rounded bg-amber-900/50 px-1.5 py-0.5 text-[10px] font-normal text-amber-300">⚠ {sum.suspeitos} suspeito(s)</span>
          )}
        </h3>
        <div className="flex items-center gap-2">
          <Button onClick={() => setImporting((v) => !v)}>{importing ? 'Fechar' : 'Enviar extrato (OFX/CSV/PDF)'}</Button>
          <Button variant="ghost" onClick={onEdit}>
            Editar conta
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              if (!confirm(`Excluir a conta ${account.banco} e seu extrato importado?`)) return
              if (!deleteAccount(account.id)) {
                alert('Esta conta tem despesas provisionadas vinculadas — remova ou reatribua antes de excluir.')
                return
              }
              onDeleted()
            }}
          >
            Excluir
          </Button>
        </div>
      </div>

      {importing && <AccountStatementImport account={account} onClose={() => setImporting(false)} />}

      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <MiniStat label="Entradas" value={formatMoney(sum.entradas)} tone="emerald" />
        <MiniStat label="Saídas" value={formatMoney(sum.saidas)} tone="red" />
        <MiniStat label="Saldo atual" value={formatMoney(account.saldo)} tone={account.saldo < 0 ? 'red' : undefined} />
        <MiniStat label="Saldo no extrato" value={sum.saldoFim != null ? formatMoney(sum.saldoFim) : '—'} />
      </div>

      {txs.length === 0 ? (
        <EmptyState>Sem lançamentos de extrato em {formatMonth(mes)}. Use “Enviar extrato” para importar (OFX/CSV/PDF).</EmptyState>
      ) : (
        <Table
          headers={[
            'Data',
            'Descrição',
            { label: 'Valor', align: 'right' },
            { label: 'Saldo', align: 'right', cls: 'hidden sm:table-cell' },
            { label: '', align: 'right' },
          ]}
        >
          {txs.map((t) => (
            <tr key={t.id}>
              <Td className="whitespace-nowrap text-slate-400">{formatDate(t.data)}</Td>
              <Td>
                {t.descricao}
                {t.suspeito && <span className="ml-1.5 rounded bg-amber-900/50 px-1.5 py-0.5 text-[10px] text-amber-300">⚠ suspeito</span>}
              </Td>
              <Td className={`text-right ${t.valor >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{formatMoney(t.valor)}</Td>
              <Td className="hidden text-right text-slate-500 sm:table-cell">{t.saldoApos != null ? formatMoney(t.saldoApos) : ''}</Td>
              <Td className="text-right">
                <RowAction danger title="Excluir este lançamento do extrato" onClick={() => confirm('Excluir este lançamento?') && deleteAccountTransaction(t.id)}>
                  <IconTrash />
                </RowAction>
              </Td>
            </tr>
          ))}
        </Table>
      )}

      {linked.length > 0 && (
        <div className="mt-4 border-t border-slate-800 pt-3">
          <h4 className="mb-1.5 text-xs font-semibold text-slate-400">Despesas mensais vinculadas a esta conta</h4>
          <ul className="space-y-0.5 text-xs text-slate-400">
            {linked.map((p) => (
              <li key={p.id} className="flex justify-between">
                <span>
                  {p.descricao}
                  {p.diaVencimento && <span className="text-slate-600"> · dia {p.diaVencimento}</span>}
                </span>
                <span>{formatMoney(p.valorPrevisto)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  )
}

function MiniStat({ label, value, tone }: { label: string; value: string; tone?: 'emerald' | 'red' }) {
  const color = tone === 'emerald' ? 'text-emerald-400' : tone === 'red' ? 'text-red-400' : 'text-slate-200'
  return (
    <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2">
      <p className="text-[11px] text-slate-500">{label}</p>
      <p className={`text-sm font-semibold ${color}`}>{value}</p>
    </div>
  )
}

function AccountForm({ account, onClose }: { account: Account | null; onClose: () => void }) {
  const [f, setF] = useState({
    banco: account?.banco ?? '',
    apelido: account?.apelido ?? '',
    saldo: account ? (account.saldo / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : '',
    cheque: account?.limiteChequeEspecial != null ? (account.limiteChequeEspecial / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : '',
  })
  const [error, setError] = useState('')

  return (
    <Panel title={account ? `Editar ${account.banco}` : 'Nova conta'}>
      <form
        className="grid grid-cols-2 gap-3 md:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (!f.banco.trim()) return setError('Informe o banco.')
          saveAccount({
            id: account?.id,
            banco: f.banco.trim(),
            apelido: f.apelido.trim() || null,
            saldo: parseMoney(f.saldo) ?? 0,
            limiteChequeEspecial: parseMoney(f.cheque),
          })
          onClose()
        }}
      >
        <div>
          <Label>Banco*</Label>
          <Input value={f.banco} onChange={(e) => setF({ ...f, banco: e.target.value })} placeholder="Caixa Econômica" autoFocus />
        </div>
        <div>
          <Label>Apelido</Label>
          <Input value={f.apelido} onChange={(e) => setF({ ...f, apelido: e.target.value })} placeholder="Conta principal" />
        </div>
        <div>
          <Label>Saldo atual (R$)</Label>
          <Input value={f.saldo} onChange={(e) => setF({ ...f, saldo: e.target.value })} placeholder="0,00" />
        </div>
        <div>
          <Label>Cheque especial (R$)</Label>
          <Input value={f.cheque} onChange={(e) => setF({ ...f, cheque: e.target.value })} placeholder="opcional" />
        </div>
        <div className="col-span-2 md:col-span-4">
          <ErrorBox>{error}</ErrorBox>
        </div>
        <div className="col-span-2 flex gap-2 md:col-span-4">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit">Salvar conta</Button>
        </div>
      </form>
      <p className="mt-3 text-xs text-slate-500">
        O saldo também é atualizado automaticamente ao enviar um extrato (OFX/CSV) — extratos mais antigos não sobrescrevem
        um saldo mais recente.
      </p>
    </Panel>
  )
}
