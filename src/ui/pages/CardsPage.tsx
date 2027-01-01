/** Cartões: CRUD + lançamentos por mês de fatura (à vista, parcelado, recorrente). */
import { useState } from 'react'
import { cardEvolution, cardLimitUsage } from '../../data/analytics'
import { useDataView } from '../../data/live'
import {
  addPurchase,
  cardTotalsByMonth,
  committedAfter,
  deleteCard,
  deleteExpense,
  deleteGroupFrom,
  listCardExpenses,
  listCards,
  listCategories,
  processedInvoice,
  processedInvoiceCards,
  saveCard,
  setExpenseCategory,
  setExpenseDescription,
  type Card,
} from '../../data/repos'
import { formatMoney, parseMoney } from '../../lib/money'
import { currentMonth, formatDate, formatMonth } from '../../lib/months'
import { BANK_LABEL, type BankId } from '../../lib/statements/types'
import { Button, Card as Panel, EmptyState, ErrorBox, IconTrash, IconTrashSeries, Input, Label, MonthNav, RowAction, Select, Table, Td } from '../kit'
import { CardInvoiceImport } from './CardInvoiceImport'

/** Bancos cuja fatura sabemos ler — limita o cadastro de cartões. */
const EMISSORES = Object.entries(BANK_LABEL) as Array<[BankId, string]>

/** Paleta para distinguir cartões nos gráficos (combina com qualquer tema via vars). */
const CARD_PALETTE = ['bg-emerald-500', 'bg-blue-500', 'bg-amber-400', 'bg-purple-400', 'bg-pink-400', 'bg-sky-300']
const CARD_TEXT = ['text-emerald-400', 'text-blue-500', 'text-amber-400', 'text-purple-400', 'text-pink-400', 'text-sky-300']

export function CardsPage() {
  useDataView()
  const cards = listCards()
  const [mes, setMes] = useState(currentMonth())
  const usageById = new Map(cardLimitUsage().map((u) => [u.cardId, u]))
  const faturaAtual = cardTotalsByMonth(mes)
  const faturaProcessada = processedInvoiceCards(mes)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [editing, setEditing] = useState<Card | 'new' | null>(null)
  const selected = cards.find((c) => c.id === selectedId) ?? null

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Cartões de crédito</h2>
        <div className="flex items-center gap-2">
          <MonthNav value={mes} onChange={setMes} />
          <Button onClick={() => setEditing('new')}>+ Novo cartão</Button>
        </div>
      </div>

      {editing && <CardForm card={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}

      {cards.length === 0 && !editing && (
        <EmptyState>Nenhum cartão cadastrado. Crie um ou importe sua planilha na aba Importar.</EmptyState>
      )}

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
        {cards.map((c) => (
          <button
            key={c.id}
            onClick={() => setSelectedId(c.id === selectedId ? null : c.id)}
            className={`rounded-xl border p-4 text-left transition-colors ${
              c.id === selectedId ? 'border-emerald-500 bg-emerald-600/10' : 'border-slate-800 bg-slate-900/60 hover:border-slate-600'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="font-medium">{c.nome}</span>
              {c.final && <span className="text-xs text-slate-500">•••• {c.final}</span>}
            </div>
            {c.emissor && <span className="mt-0.5 inline-block text-[10px] text-slate-500">{BANK_LABEL[c.emissor]}</span>}
            <dl className="mt-2 space-y-0.5 text-xs text-slate-400">
              <div className="flex justify-between">
                <dt className="capitalize">Fatura ({formatMonth(mes)})</dt>
                <dd className="flex items-center gap-1 font-medium text-red-400">
                  {faturaProcessada.has(c.id) && (
                    <span title="Fatura (PDF/CSV) processada neste mês" className="rounded bg-emerald-900/60 px-1 text-[9px] font-normal text-emerald-300">
                      ✓ PDF
                    </span>
                  )}
                  {formatMoney(faturaAtual.get(c.id) ?? 0)}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt>Vencimento</dt>
                <dd>{c.diaVencimento ? `dia ${c.diaVencimento}` : '—'}</dd>
              </div>
              <div className="flex justify-between">
                <dt>Melhor dia de compra</dt>
                <dd>{c.melhorDiaCompra ? `dia ${c.melhorDiaCompra}` : '—'}</dd>
              </div>
              <div className="flex justify-between">
                <dt>Limite total</dt>
                <dd>{formatMoney(c.limiteTotal)}</dd>
              </div>
              <div className="flex justify-between">
                <dt>Comprometido em meses futuros</dt>
                <dd className="text-amber-300">{formatMoney(committedAfter(c.id, mes))}</dd>
              </div>
            </dl>
            <CardLimitBar usage={usageById.get(c.id)} />
          </button>
        ))}
      </div>

      {selected && (
        <CardDetail card={selected} mes={mes} onEdit={() => setEditing(selected)} onDeleted={() => setSelectedId(null)} />
      )}

      {cards.length > 0 && <EvolutionChart />}
    </div>
  )
}

/** Barra de uso do limite (usado × disponível) exibida dentro do card de resumo. */
function CardLimitBar({ usage }: { usage: ReturnType<typeof cardLimitUsage>[number] | undefined }) {
  if (!usage) return <p className="mt-3 text-[11px] text-slate-600">Limite não informado</p>
  const pct = usage.limiteTotal > 0 ? (usage.usado / usage.limiteTotal) * 100 : 0
  const alerta = pct >= 80
  return (
    <div className="mt-3">
      <div className="mb-1 flex justify-between text-[11px]">
        <span className="text-slate-500">
          Limite usado
          {usage.estimado && (
            <span className="ml-1 rounded bg-slate-800 px-1 text-[9px] text-slate-400" title="Estimado pelas parcelas futuras — importe uma fatura para o valor exato do banco">
              estim.
            </span>
          )}
        </span>
        <span className={alerta ? 'text-red-400' : 'text-slate-400'}>{pct.toFixed(0)}%</span>
      </div>
      <div className="flex h-2.5 overflow-hidden rounded bg-slate-800" title={`${formatMoney(usage.usado)} de ${formatMoney(usage.limiteTotal)} · disponível ${formatMoney(usage.disponivel)}`}>
        <div className={`h-full ${alerta ? 'bg-red-600' : 'bg-emerald-500'}`} style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
    </div>
  )
}

/** Barras agrupadas: evolução prevista das faturas de todos os cartões nos próximos 6 meses. */
function EvolutionChart() {
  const evo = cardEvolution(6)
  const max = Math.max(1, ...evo.cards.flatMap((c) => c.valores))
  return (
    <Panel title="Evolução prevista das faturas (6 meses)">
      {evo.cards.length === 0 ? (
        <EmptyState>Sem lançamentos futuros para projetar.</EmptyState>
      ) : (
        <>
          <div className="flex h-44 items-end justify-between gap-2">
            {evo.meses.map((m, mi) => (
              <div key={m} className="flex h-full flex-1 flex-col justify-end">
                <div className="flex h-full items-end justify-center gap-0.5">
                  {evo.cards.map((c, ci) => (
                    <div
                      key={c.cardId}
                      className={`min-w-1.5 flex-1 rounded-t-sm ${CARD_PALETTE[ci % CARD_PALETTE.length]}`}
                      style={{ height: `${(c.valores[mi] / max) * 100}%` }}
                      title={`${c.nome} · ${formatMonth(m)}: ${formatMoney(c.valores[mi])}`}
                    />
                  ))}
                </div>
                <span className="mt-1 block text-center text-[9px] text-slate-500">
                  {m.slice(5, 7)}/{m.slice(2, 4)}
                </span>
              </div>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
            {evo.cards.map((c, ci) => (
              <span key={c.cardId} className="flex items-center gap-1">
                <span className={`inline-block h-2.5 w-2.5 rounded-sm ${CARD_PALETTE[ci % CARD_PALETTE.length]}`} />
                <span className={CARD_TEXT[ci % CARD_TEXT.length]}>{c.nome}</span>
              </span>
            ))}
          </div>
        </>
      )}
    </Panel>
  )
}

/** Dropdown de categoria por lançamento — escolher uma vez ensina a regra para os próximos. */
function CategorySelect({ expenseId, value }: { expenseId: string; value: string | null }) {
  const categories = listCategories()
  return (
    <select
      value={value ?? ''}
      onChange={(e) => setExpenseCategory(expenseId, e.target.value || null)}
      className={`w-full max-w-32 rounded border border-transparent bg-transparent px-1 py-0.5 text-xs outline-none hover:border-slate-700 focus:border-emerald-500 ${
        value ? 'text-slate-300' : 'text-slate-600'
      }`}
    >
      <option value="">—</option>
      {categories.map((c) => (
        <option key={c.id} value={c.id} className="bg-slate-900">
          {c.nome}
        </option>
      ))}
    </select>
  )
}

/** Descrição editável inline do lançamento — salva ao sair do campo ou com Enter. */
function DescricaoInput({ expenseId, value }: { expenseId: string; value: string | null }) {
  const [text, setText] = useState(value ?? '')
  // lê o valor direto do elemento ao salvar (robusto a re-renders/closures)
  const salvar = (v: string) => {
    const t = v.trim()
    if (t !== (value ?? '')) setExpenseDescription(expenseId, t || null)
  }
  return (
    <input
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={(e) => salvar(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          setText(value ?? '')
          e.currentTarget.blur()
        }
      }}
      placeholder="adicionar descrição…"
      title="Clique para editar a descrição"
      className={`w-full min-w-32 rounded border border-transparent bg-transparent px-1 py-0.5 text-sm outline-none placeholder-slate-600 hover:border-slate-700 focus:border-emerald-500 ${
        text ? 'text-slate-300' : 'text-slate-500'
      }`}
    />
  )
}

function CardForm({ card, onClose }: { card: Card | null; onClose: () => void }) {
  const [f, setF] = useState({
    nome: card?.nome ?? '',
    emissor: card?.emissor ?? '',
    bandeira: card?.bandeira ?? '',
    final: card?.final ?? '',
    limiteTotal: card?.limiteTotal != null ? (card.limiteTotal / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : '',
    diaVencimento: card?.diaVencimento?.toString() ?? '',
    melhorDiaCompra: card?.melhorDiaCompra?.toString() ?? '',
    diaFechamento: card?.diaFechamento?.toString() ?? '',
  })
  const [error, setError] = useState('')
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value })
  const day = (s: string) => (s.trim() === '' ? null : Math.min(31, Math.max(1, Number(s))))

  return (
    <Panel title={card ? `Editar ${card.nome}` : 'Novo cartão'}>
      <form
        className="grid grid-cols-2 gap-3 md:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (!f.nome.trim()) return setError('Informe o nome do cartão.')
          if (!f.emissor) return setError('Selecione o banco emissor (só damos suporte às faturas desses bancos).')
          saveCard({
            id: card?.id,
            nome: f.nome.trim(),
            emissor: f.emissor as BankId,
            bandeira: f.bandeira.trim() || null,
            final: f.final.trim() || null,
            limiteTotal: parseMoney(f.limiteTotal),
            limiteDisponivel: card?.limiteDisponivel ?? null,
            diaVencimento: day(f.diaVencimento),
            melhorDiaCompra: day(f.melhorDiaCompra),
            diaFechamento: day(f.diaFechamento),
          })
          onClose()
        }}
      >
        <div className="col-span-2">
          <Label>Nome*</Label>
          <Input value={f.nome} onChange={set('nome')} placeholder="Cartão Nubank" autoFocus />
        </div>
        <div>
          <Label>Banco emissor*</Label>
          <Select value={f.emissor} onChange={(e) => setF({ ...f, emissor: e.target.value })}>
            <option value="">— selecione —</option>
            {EMISSORES.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Bandeira</Label>
          <Input value={f.bandeira} onChange={set('bandeira')} placeholder="Mastercard" />
        </div>
        <div>
          <Label>Final (4 dígitos)</Label>
          <Input value={f.final} onChange={set('final')} placeholder="1234" maxLength={4} />
        </div>
        <div>
          <Label>Limite total (R$)</Label>
          <Input value={f.limiteTotal} onChange={set('limiteTotal')} placeholder="10.000,00" />
        </div>
        <div>
          <Label>Dia do vencimento</Label>
          <Input type="number" min={1} max={31} value={f.diaVencimento} onChange={set('diaVencimento')} placeholder="1" />
        </div>
        <div>
          <Label>Melhor dia de compra</Label>
          <Input type="number" min={1} max={31} value={f.melhorDiaCompra} onChange={set('melhorDiaCompra')} placeholder="20" />
        </div>
        <div>
          <Label>Dia de fechamento</Label>
          <Input type="number" min={1} max={31} value={f.diaFechamento} onChange={set('diaFechamento')} placeholder="23" />
        </div>
        <div className="col-span-2 md:col-span-4">
          <ErrorBox>{error}</ErrorBox>
        </div>
        <div className="col-span-2 flex gap-2 md:col-span-4">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit">Salvar cartão</Button>
        </div>
      </form>
    </Panel>
  )
}

function CardDetail({ card, mes, onEdit, onDeleted }: { card: Card; mes: string; onEdit: () => void; onDeleted: () => void }) {
  const [adding, setAdding] = useState(false)
  const [importing, setImporting] = useState(false)
  const expenses = listCardExpenses(card.id, mes)
  const total = expenses.reduce((s, e) => s + e.valorParcela, 0)
  // parcelada = tem informação de parcelas; o resto (inclui à vista e assinaturas) é "à vista"
  const avista = expenses.filter((e) => e.parcelaTotal == null)
  const parceladas = expenses.filter((e) => e.parcelaTotal != null)
  const processed = processedInvoice(card.id, mes)

  return (
    <Panel>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-200">
          <span>
            Fatura — {card.nome} <span className="ml-1 font-semibold text-red-400">{formatMoney(total)}</span>
          </span>
          {processed && (
            <span
              title={`Total oficial do arquivo: ${formatMoney(processed.totalFatura)}${processed.vencimento ? ` · vencimento ${formatDate(processed.vencimento)}` : ''}`}
              className="rounded bg-emerald-900/60 px-1.5 py-0.5 text-[10px] font-normal text-emerald-300"
            >
              ✓ fatura processada (PDF/CSV)
            </span>
          )}
        </h3>
        <div className="flex items-center gap-2">
          <Button
            onClick={() => {
              setImporting((v) => !v)
              setAdding(false)
            }}
          >
            {importing ? 'Fechar fatura' : 'Enviar fatura (PDF/CSV)'}
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setAdding((v) => !v)
              setImporting(false)
            }}
          >
            {adding ? 'Fechar' : '+ Lançamento'}
          </Button>
          <Button variant="ghost" onClick={onEdit}>
            Editar cartão
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              if (!confirm(`Excluir/arquivar o cartão ${card.nome}?`)) return
              const r = deleteCard(card.id)
              alert(r === 'archived' ? 'Cartão tinha lançamentos — foi arquivado.' : 'Cartão excluído.')
              onDeleted()
            }}
          >
            Excluir
          </Button>
        </div>
      </div>

      {importing && <CardInvoiceImport card={card} mesRef={mes} onClose={() => setImporting(false)} />}
      {adding && <PurchaseForm card={card} defaultMes={mes} onClose={() => setAdding(false)} />}

      {expenses.length === 0 ? (
        <EmptyState>Sem lançamentos em {mes}.</EmptyState>
      ) : (
        <div className="space-y-5">
          {avista.length > 0 && <ExpenseSection title="Compras à vista" expenses={avista} showParcela={false} />}
          {parceladas.length > 0 && <ExpenseSection title="Compras parceladas" expenses={parceladas} showParcela />}
        </div>
      )}
    </Panel>
  )
}

/** Cabeçalhos da fatura; "Parcela" só nas parceladas; colunas secundárias somem no mobile. */
const expenseHeaders = (showParcela: boolean) => [
  'Estabelecimento',
  { label: 'Descrição', cls: 'hidden md:table-cell' },
  { label: 'Data compra', cls: 'hidden sm:table-cell' },
  ...(showParcela ? [{ label: 'Parcela', align: 'center' as const }] : []),
  { label: 'Categoria', cls: 'hidden md:table-cell' },
  { label: 'Valor', align: 'right' as const },
  { label: '', align: 'right' as const },
]

/** Uma listagem (à vista ou parcelada) com subtotal; linhas já vêm ordenadas por data da compra. */
function ExpenseSection({
  title,
  expenses,
  showParcela,
}: {
  title: string
  expenses: ReturnType<typeof listCardExpenses>
  showParcela: boolean
}) {
  const subtotal = expenses.reduce((s, e) => s + e.valorParcela, 0)
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <h4 className="text-sm font-medium text-slate-300">
          {title} <span className="font-normal text-slate-500">({expenses.length})</span>
        </h4>
        <span className="text-sm text-slate-400">{formatMoney(subtotal)}</span>
      </div>
      <Table headers={expenseHeaders(showParcela)}>
        {expenses.map((e) => (
          <ExpenseRow key={e.id} e={e} showParcela={showParcela} />
        ))}
      </Table>
    </div>
  )
}

function ExpenseRow({ e, showParcela }: { e: ReturnType<typeof listCardExpenses>[number]; showParcela: boolean }) {
  return (
    <tr>
      <Td>
        {e.estabelecimento}
        {e.recorrente && <span className="ml-2 rounded bg-sky-900/60 px-1.5 py-0.5 text-[10px] text-sky-300">REC</span>}
        {e.origem === 'import' && (
          <span className="ml-2 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">import</span>
        )}
      </Td>
      <Td className="hidden md:table-cell">
        <DescricaoInput expenseId={e.id} value={e.descricao} />
      </Td>
      <Td className="hidden text-slate-400 sm:table-cell">{formatDate(e.dataCompra)}</Td>
      {showParcela && (
        <Td className="text-center">{e.parcelaNum ? `${e.parcelaNum}/${e.parcelaTotal}` : e.recorrente ? 'REC' : 'à vista'}</Td>
      )}
      <Td className="hidden md:table-cell">
        <CategorySelect expenseId={e.id} value={e.categoriaId} />
      </Td>
      <Td className="text-right">{formatMoney(e.valorParcela)}</Td>
      <Td className="text-right">
        <div className="inline-flex items-center gap-0.5">
          <RowAction danger title="Excluir só este lançamento" onClick={() => confirm('Excluir este lançamento?') && deleteExpense(e.id)}>
            <IconTrash />
          </RowAction>
          {e.grupoParcelamentoId && (
            <RowAction
              danger
              title="Excluir este e todos os lançamentos futuros do grupo (cancela parcelamento/recorrência)"
              onClick={() => {
                if (confirm('Excluir este lançamento e todos os futuros deste grupo (parcelas/recorrência)?'))
                  deleteGroupFrom(e.grupoParcelamentoId!, e.invoiceMes)
              }}
            >
              <IconTrashSeries />
              <span className="text-[10px]">+ futuros</span>
            </RowAction>
          )}
        </div>
      </Td>
    </tr>
  )
}

function PurchaseForm({ card, defaultMes, onClose }: { card: Card; defaultMes: string; onClose: () => void }) {
  const [f, setF] = useState({
    estabelecimento: '',
    descricao: '',
    dataCompra: '',
    valor: '',
    tipo: 'avista' as 'avista' | 'parcelado' | 'recorrente',
    parcelaInicio: '1',
    parcelaTotal: '2',
    primeiraFatura: defaultMes,
    categoriaId: '',
  })
  const [error, setError] = useState('')
  const categories = listCategories()
  // edição limpa o aviso de validação anterior (evita "Valor inválido" preso após um envio prematuro)
  const update = (patch: Partial<typeof f>) => {
    setF((prev) => ({ ...prev, ...patch }))
    setError('')
  }

  return (
    <div className="mb-4 rounded-lg border border-slate-700 bg-slate-900 p-4">
      <form
        className="grid grid-cols-2 gap-3 md:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault()
          const valor = parseMoney(f.valor)
          if (!f.estabelecimento.trim()) return setError('Informe o estabelecimento.')
          if (valor == null || valor <= 0) return setError('Valor inválido.')
          const inicio = Number(f.parcelaInicio)
          const total = Number(f.parcelaTotal)
          if (f.tipo === 'parcelado' && (inicio < 1 || total < inicio)) return setError('Parcelas inválidas.')
          addPurchase({
            cardId: card.id,
            estabelecimento: f.estabelecimento.trim(),
            descricao: f.descricao.trim() || null,
            dataCompra: f.dataCompra || null,
            valorParcela: valor,
            primeiraFatura: f.primeiraFatura,
            parcelas: f.tipo === 'parcelado' ? { inicio, total } : null,
            recorrente: f.tipo === 'recorrente',
            categoriaId: f.categoriaId || null,
          })
          onClose()
        }}
      >
        <div className="col-span-2">
          <Label>Estabelecimento*</Label>
          <Input
            value={f.estabelecimento}
            onChange={(e) => update({ estabelecimento: e.target.value })}
            placeholder="Amazon"
            autoFocus
          />
        </div>
        <div className="col-span-2">
          <Label>Descrição</Label>
          <Input value={f.descricao} onChange={(e) => update({ descricao: e.target.value })} placeholder="opcional" />
        </div>
        <div>
          <Label>Data da compra</Label>
          <Input type="date" value={f.dataCompra} onChange={(e) => update({ dataCompra: e.target.value })} />
        </div>
        <div>
          <Label>{f.tipo === 'parcelado' ? 'Valor da parcela (R$)*' : 'Valor (R$)*'}</Label>
          <Input value={f.valor} onChange={(e) => update({ valor: e.target.value })} placeholder="199,90" />
        </div>
        <div>
          <Label>Tipo</Label>
          <select
            value={f.tipo}
            onChange={(e) => update({ tipo: e.target.value as typeof f.tipo })}
            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm"
          >
            <option value="avista">À vista</option>
            <option value="parcelado">Parcelado</option>
            <option value="recorrente">Recorrente (assinatura)</option>
          </select>
        </div>
        <div>
          <Label>1ª fatura (mês)</Label>
          <Input type="month" value={f.primeiraFatura} onChange={(e) => update({ primeiraFatura: e.target.value })} />
        </div>
        <div>
          <Label>Categoria</Label>
          <Select value={f.categoriaId} onChange={(e) => update({ categoriaId: e.target.value })}>
            <option value="">— automática —</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nome}
              </option>
            ))}
          </Select>
        </div>
        {f.tipo === 'parcelado' && (
          <>
            <div>
              <Label>Parcela inicial</Label>
              <Input type="number" min={1} value={f.parcelaInicio} onChange={(e) => update({ parcelaInicio: e.target.value })} />
            </div>
            <div>
              <Label>Total de parcelas</Label>
              <Input type="number" min={1} value={f.parcelaTotal} onChange={(e) => update({ parcelaTotal: e.target.value })} />
            </div>
          </>
        )}
        <div className="col-span-2 md:col-span-4">
          <ErrorBox>{error}</ErrorBox>
        </div>
        <div className="col-span-2 flex gap-2 md:col-span-4">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit">Lançar</Button>
        </div>
      </form>
      <p className="mt-2 text-xs text-slate-500">
        A 1ª fatura já vem com o mês aberto no cartão — ajuste só se a compra cair em outra fatura. Categoria
        “automática” usa as regras que você já ensinou. Parcelado gera uma linha por mês de fatura (ex.: 3/12 até 12/12).
        Recorrente gera 12 meses à frente — cancele quando quiser pelo botão “🗑 + futuros” na linha do lançamento.
      </p>
    </div>
  )
}
