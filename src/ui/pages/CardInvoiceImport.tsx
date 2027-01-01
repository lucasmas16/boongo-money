/**
 * Envio de fatura (PDF/CSV) por dentro de um cartão: já vem amarrado ao cartão e ao mês
 * selecionados. Valida banco (bloqueia se diferente), mês (bloqueia se diferente) e final
 * (só avisa e atualiza o cartão). Depois reaproveita a conciliação fatura × lançamentos.
 */
import { useMemo, useRef, useState } from 'react'
import { type Card } from '../../data/repos'
import { sha256hex } from '../../lib/crypto'
import { assertFileWithinLimit, MAX_STATEMENT_BYTES } from '../../lib/fileLimits'
import { formatMoney } from '../../lib/money'
import { formatDate, formatMonth, suggestInvoiceMonth } from '../../lib/months'
import { PdfPasswordRequiredError, extractDocument } from '../../lib/statements/extract'
import { parseStatement } from '../../lib/statements/parsers'
import { applyPlan, buildPlan, type ApplyResult, type ExistingRow, type OrphanDecision } from '../../lib/statements/reconcile'
import { BANK_LABEL, type ParsedStatement } from '../../lib/statements/types'
import { Button, Card as Panel, ErrorBox, Input, Label, Select, Table, Td } from '../kit'

interface Validation {
  /** motivo de bloqueio (banco ou mês divergente); null = pode aplicar */
  block: string | null
  warnings: string[]
}

/** Banco e mês bloqueiam; final só avisa (e o cartão é atualizado na aplicação). */
function validateForCard(st: ParsedStatement, card: Card, mesRef: string): Validation {
  const warnings: string[] = []
  // só bloqueia quando os dois emissores são conhecidos e diferentes; OFX genérico ('outro') nunca bloqueia
  if (card.emissor && st.bank !== 'outro' && card.emissor !== 'outro' && st.bank !== card.emissor) {
    return {
      block: `Esta fatura é do ${BANK_LABEL[st.bank]}, mas o cartão "${card.nome}" é do ${BANK_LABEL[card.emissor]}. Envie a fatura no cartão certo.`,
      warnings,
    }
  }
  if (!card.emissor) warnings.push(`Primeira fatura deste cartão — ele será vinculado ao ${BANK_LABEL[st.bank]}.`)
  if (st.mesRef && st.mesRef !== mesRef) {
    return {
      block: `Esta fatura é de ${formatMonth(st.mesRef)}, mas você está enviando para ${formatMonth(mesRef)}. Selecione o mês correto no cartão e tente de novo.`,
      warnings,
    }
  }
  if (!st.mesRef) warnings.push(`O arquivo não traz o vencimento — confirme que esta é a fatura de ${formatMonth(mesRef)}.`)
  const docFinal = st.cardFinals.length === 1 ? st.cardFinals[0] : null
  if (st.cardFinals.length) {
    if (card.final && !st.cardFinals.includes(card.final)) {
      warnings.push(
        docFinal
          ? `O final no arquivo (${docFinal}) difere do cadastrado (${card.final}) — o cartão será atualizado para ${docFinal}.`
          : `O arquivo cita os finais ${st.cardFinals.join(', ')}, diferentes do cadastrado (${card.final}). Confira se é o cartão certo.`,
      )
    } else if (!card.final && docFinal) {
      warnings.push(`Final do cartão lido do arquivo: ${docFinal} (será vinculado ao cartão).`)
    }
  }
  return { block: null, warnings }
}

type Step =
  | { id: 'pick' }
  | { id: 'password'; fileName: string; bytes: ArrayBuffer; wrong: boolean }
  | { id: 'review'; fileName: string; statement: ParsedStatement; fileHash: string }
  | { id: 'done'; result: ApplyResult }

export function CardInvoiceImport({ card, mesRef, onClose }: { card: Card; mesRef: string; onClose: () => void }) {
  const [step, setStep] = useState<Step>({ id: 'pick' })
  const [error, setError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const load = async (fileName: string, bytes: ArrayBuffer, password?: string) => {
    setError('')
    try {
      const doc = await extractDocument(fileName, bytes, password)
      const statement = parseStatement(doc)
      const fileHash = await sha256hex(new Uint8Array(bytes))
      setStep({ id: 'review', fileName, statement, fileHash })
    } catch (e) {
      if (e instanceof PdfPasswordRequiredError) {
        setStep({ id: 'password', fileName, bytes, wrong: e.incorrect })
        return
      }
      setStep({ id: 'pick' })
      setError(e instanceof Error ? e.message : 'Falha ao processar o arquivo.')
    }
  }

  return (
    <div className="mb-4 rounded-lg border border-slate-700 bg-slate-900 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-slate-200">
          Enviar fatura — {card.nome} · {formatMonth(mesRef)}
        </h4>
        <Button variant="ghost" onClick={onClose}>
          Fechar
        </Button>
      </div>

      {step.id === 'pick' && (
        <div>
          <p className="mb-3 text-xs text-slate-400">
            <strong>OFX (.ofx)</strong> funciona para qualquer emissor — é o padrão universal de faturas. PDF/CSV são
            suportados para Nubank (CSV e PDF), Caixa, Inter (PDF do app, com senha), Mercado Pago e Itaú. O processamento
            é 100% local — o arquivo não sai do seu dispositivo.
          </p>
          <Button onClick={() => fileRef.current?.click()}>Escolher arquivo (.ofx, .pdf ou .csv)</Button>
          <input
            ref={fileRef}
            type="file"
            accept=".ofx,.pdf,.csv"
            className="hidden"
            onChange={async (e) => {
              const f = e.target.files?.[0]
              if (f) {
                try {
                  assertFileWithinLimit(f, MAX_STATEMENT_BYTES, 'O arquivo')
                  await load(f.name, await f.arrayBuffer())
                } catch (error) {
                  setStep({ id: 'pick' })
                  setError(error instanceof Error ? error.message : 'Falha ao ler o arquivo.')
                }
              }
              e.target.value = ''
            }}
          />
          <div className="mt-3">
            <ErrorBox>{error}</ErrorBox>
          </div>
        </div>
      )}

      {step.id === 'password' && (
        <PasswordForm step={step} onSubmit={(pw) => load(step.fileName, step.bytes, pw)} onCancel={() => setStep({ id: 'pick' })} />
      )}

      {step.id === 'review' && (
        <ReviewStep
          card={card}
          mesRef={mesRef}
          fileName={step.fileName}
          statement={step.statement}
          fileHash={step.fileHash}
          onCancel={() => setStep({ id: 'pick' })}
          onDone={(result) => setStep({ id: 'done', result })}
        />
      )}

      {step.id === 'done' && (
        <div>
          <h4 className="mb-2 text-sm font-semibold text-emerald-400">
            {step.result.alreadyImported ? 'Arquivo já importado' : `Fatura de ${formatMonth(mesRef)} importada ✓`}
          </h4>
          {step.result.alreadyImported ? (
            <p className="text-sm text-amber-300">Este arquivo já foi importado neste cartão (hash idêntico) — nada foi duplicado.</p>
          ) : (
            <ul className="space-y-1 text-sm text-slate-300">
              <li>Lançamentos novos incluídos: <strong>{step.result.inserted}</strong></li>
              <li>Conciliados com lançamentos seus (sem duplicar): <strong>{step.result.matched}</strong></li>
              {step.result.merged > 0 && <li>Mesclados (mesmo valor, data corrigida): <strong>{step.result.merged}</strong></li>}
              {step.result.projected > 0 && <li>Parcelas futuras provisionadas: <strong>{step.result.projected}</strong></li>}
              {step.result.movedFuture > 0 && <li>Movidos para uma fatura futura: <strong>{step.result.movedFuture}</strong></li>}
              {step.result.removed > 0 && <li>Removidos (não constavam na fatura): <strong>{step.result.removed}</strong></li>}
              <li>Só no app, ausentes na fatura: <strong className={step.result.soManual ? 'text-amber-300' : ''}>{step.result.soManual}</strong></li>
              <li>Alertas gerados: <strong className={step.result.alerts ? 'text-amber-300' : ''}>{step.result.alerts}</strong> (veja no Fechamento)</li>
            </ul>
          )}
          <div className="mt-3 flex gap-2">
            <Button variant="ghost" onClick={() => setStep({ id: 'pick' })}>
              Enviar outra
            </Button>
            <Button onClick={onClose}>Concluir</Button>
          </div>
        </div>
      )}
    </div>
  )
}

function PasswordForm({ step, onSubmit, onCancel }: { step: { fileName: string; wrong: boolean }; onSubmit: (pw: string) => void; onCancel: () => void }) {
  const [pw, setPw] = useState('')
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (pw) onSubmit(pw)
      }}
    >
      <p className="text-sm text-slate-400">
        O PDF <strong>{step.fileName}</strong> exige senha (no Inter, são os 6 primeiros dígitos do seu CPF).
      </p>
      {step.wrong && <ErrorBox>Senha incorreta — tente novamente.</ErrorBox>}
      <div className="max-w-xs">
        <Label>Senha do PDF</Label>
        <Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
      </div>
      <div className="flex gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancelar
        </Button>
        <Button type="submit" disabled={!pw}>
          Abrir PDF
        </Button>
      </div>
    </form>
  )
}

function ReviewStep({
  card,
  mesRef,
  fileName,
  statement,
  fileHash,
  onCancel,
  onDone,
}: {
  card: Card
  mesRef: string
  fileName: string
  statement: ParsedStatement
  fileHash: string
  onCancel: () => void
  onDone: (r: ApplyResult) => void
}) {
  const validation = useMemo(() => validateForCard(statement, card, mesRef), [statement, card, mesRef])
  const [excluded, setExcluded] = useState<Set<number>>(new Set())
  const [mergeRejected, setMergeRejected] = useState<Set<number>>(new Set())
  const [orphanDec, setOrphanDec] = useState<Map<string, OrphanDecision>>(new Map())

  const plan = useMemo(
    () => (validation.block ? null : buildPlan(statement, card.id, mesRef, fileHash)),
    [statement, card.id, mesRef, fileHash, validation.block],
  )
  // dia de fechamento: do cartão, do arquivo, ou derivado do melhor dia de compra (≈ fechamento + 1)
  const diaFechamento =
    card.diaFechamento ??
    statement.diaFechamento ??
    (statement.melhorDiaCompra != null ? statement.melhorDiaCompra - 1 : card.melhorDiaCompra != null ? card.melhorDiaCompra - 1 : null)

  const setOrphan = (id: string, d: OrphanDecision) => {
    const next = new Map(orphanDec)
    next.set(id, d)
    setOrphanDec(next)
  }

  const orphanInvalid = (plan?.soManual ?? []).some((m) => {
    const d = orphanDec.get(m.id)
    if (d?.action !== 'future') return false
    return !d.newMes || d.newMes <= mesRef
  })

  if (validation.block) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-slate-400">
          {fileName} — {BANK_LABEL[statement.bank]}
        </p>
        <div className="rounded-lg border border-red-900/60 bg-red-950/30 p-3 text-sm text-red-300">⛔ {validation.block}</div>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={onCancel}>
            Escolher outro arquivo
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm text-slate-300">
          {fileName} — <strong>{BANK_LABEL[statement.bank]}</strong> · vencimento {formatDate(statement.vencimento)} · total{' '}
          <strong className="text-red-400">{formatMoney(statement.totalFatura)}</strong>
        </p>
        {(statement.limiteTotal != null || statement.melhorDiaCompra != null || statement.diaFechamento != null) && (
          <p className="mt-1 text-xs text-slate-500">
            O cartão será atualizado com:
            {statement.limiteTotal != null && ` limite total ${formatMoney(statement.limiteTotal)}`}
            {statement.limiteDisponivel != null && ` · disponível ${formatMoney(statement.limiteDisponivel)}`}
            {statement.melhorDiaCompra != null && ` · melhor dia de compra ${statement.melhorDiaCompra}`}
            {statement.diaFechamento != null && ` · fechamento dia ${statement.diaFechamento}`}
            {statement.vencimento != null && ` · vencimento dia ${Number(statement.vencimento.slice(8, 10))}`}
            {' '}(válidos a partir de {formatMonth(mesRef)}).
          </p>
        )}
        {validation.warnings.map((w, i) => (
          <p key={i} className="mt-1 text-xs text-amber-300">
            ⚠ {w}
          </p>
        ))}
        {statement.warnings.map((w, i) => (
          <p key={`s${i}`} className="mt-1 text-xs text-amber-300">
            ⚠ {w}
          </p>
        ))}
      </div>

      {plan && (
        <>
          <Panel title={`Revisão — ${plan.rows.filter((r) => r.tx.tipo !== 'pagamento').length} lançamentos`}>
            <Table
              headers={[
                { label: 'Incluir', align: 'center' },
                { label: 'Data', cls: 'hidden sm:table-cell' },
                'Descrição',
                { label: 'Parcela', align: 'center', cls: 'hidden sm:table-cell' },
                { label: 'Valor', align: 'right' },
                'Situação',
              ]}
            >
              {plan.rows.map((row, i) => {
                const isPag = row.tx.tipo === 'pagamento'
                const isMerge = row.mergeCandidate != null
                return (
                  <tr key={i} className={isPag ? 'opacity-40' : ''}>
                    <Td className="text-center">
                      {isMerge ? (
                        <input
                          type="checkbox"
                          title="Mesclar com seu lançamento (mantém descrição e categoria; usa valor, data e estabelecimento da fatura)"
                          checked={!mergeRejected.has(i)}
                          onChange={(e) => {
                            const next = new Set(mergeRejected)
                            if (e.target.checked) next.delete(i)
                            else next.add(i)
                            setMergeRejected(next)
                          }}
                          className="accent-sky-500"
                        />
                      ) : (
                        !isPag &&
                        !row.matchId && (
                          <input
                            type="checkbox"
                            checked={!excluded.has(i) && row.include}
                            onChange={(e) => {
                              const next = new Set(excluded)
                              if (e.target.checked) next.delete(i)
                              else next.add(i)
                              setExcluded(next)
                            }}
                            className="accent-emerald-500"
                          />
                        )
                      )}
                    </Td>
                    <Td className="hidden whitespace-nowrap text-slate-400 sm:table-cell">{formatDate(row.tx.data)}</Td>
                    <Td>
                      {row.tx.descricao}
                      {row.tx.cartaoFinal && <span className="ml-1 text-[10px] text-slate-500">•{row.tx.cartaoFinal}</span>}
                    </Td>
                    <Td className="hidden text-center sm:table-cell">{row.tx.parcelaNum ? `${row.tx.parcelaNum}/${row.tx.parcelaTotal}` : ''}</Td>
                    <Td className={`text-right ${row.tx.valor < 0 ? 'text-emerald-400' : ''}`}>{formatMoney(row.tx.valor)}</Td>
                    <Td>
                      {isPag ? (
                        <Chip cls="bg-slate-800 text-slate-400">pagamento (ignorado)</Chip>
                      ) : isMerge ? (
                        mergeRejected.has(i) ? (
                          <Chip cls="bg-emerald-900/50 text-emerald-300" title="Será lançado como novo; seu lançamento fica separado">
                            novo (separado de “{row.matchLabel}”)
                          </Chip>
                        ) : (
                          <Chip cls="bg-amber-900/50 text-amber-300" title="Mesmo valor do seu lançamento, mas data diferente — será mesclado">
                            mesclar com: {row.matchLabel} (data difere)
                          </Chip>
                        )
                      ) : row.matchId ? (
                        <Chip cls="bg-sky-900/50 text-sky-300" title={`Casa com seu lançamento "${row.matchLabel}"`}>
                          ✓ já lançado: {row.matchLabel}
                        </Chip>
                      ) : (
                        <Chip cls="bg-emerald-900/50 text-emerald-300">novo</Chip>
                      )}
                      {row.suspicious && <Chip cls="ml-1 bg-amber-900/50 text-amber-300">⚠ suspeito</Chip>}
                    </Td>
                  </tr>
                )
              })}
            </Table>
          </Panel>

          {plan.soManual.length > 0 && (
            <Panel title="Lançados no app mas ausentes nesta fatura">
              <p className="mb-2 text-xs text-slate-400">
                Estes lançamentos estão na janela desta fatura mas não apareceram no arquivo. Decida um por um:{' '}
                <strong>Manter</strong> (fica nesta fatura como pendência) · <strong>Mover p/ fatura futura</strong> (a
                cobrança ainda vai cair — pré-venda, envio separado) · <strong>Remover</strong> (não vai ser cobrado).
              </p>
              <div className="space-y-2">
                {plan.soManual.map((m) => (
                  <OrphanRow
                    key={m.id}
                    m={m}
                    dec={orphanDec.get(m.id)}
                    mesRef={mesRef}
                    diaFechamento={diaFechamento}
                    onChange={(d) => setOrphan(m.id, d)}
                  />
                ))}
              </div>
            </Panel>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm text-slate-300">
              Soma extraída: <strong>{formatMoney(plan.totalStatement)}</strong>
              {statement.totalFatura != null && Math.abs(plan.totalStatement - statement.totalFatura) > 1 && (
                <span className="ml-2 text-amber-300">≠ total da fatura {formatMoney(statement.totalFatura)} — será gerado alerta</span>
              )}
              <span className="ml-3 text-slate-500">Já lançado no app: {formatMoney(plan.totalExisting)}</span>
            </div>
            <div className="flex items-center gap-2">
              {orphanInvalid && (
                <span className="text-xs text-amber-300">Defina uma data de fatura futura válida nos órfãos confirmados.</span>
              )}
              <Button variant="ghost" onClick={onCancel}>
                Cancelar
              </Button>
              <Button
                disabled={orphanInvalid}
                onClick={() => {
                  const finalPlan = {
                    ...plan,
                    rows: plan.rows.map((r, i) => {
                      if (r.mergeCandidate) {
                        const rejected = mergeRejected.has(i)
                        return { ...r, mergeConfirmed: !rejected, include: rejected }
                      }
                      return { ...r, include: r.include && !excluded.has(i) }
                    }),
                    orphanDecisions: orphanDec,
                  }
                  onDone(applyPlan(finalPlan))
                }}
              >
                Aplicar importação
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

/** Linha de um lançamento órfão (na fatura faltando): manter / confirmar p/ futura / remover. */
function OrphanRow({
  m,
  dec,
  mesRef,
  diaFechamento,
  onChange,
}: {
  m: ExistingRow
  dec: OrphanDecision | undefined
  mesRef: string
  diaFechamento: number | null
  onChange: (d: OrphanDecision) => void
}) {
  const action = dec?.action ?? 'keep'
  const newDate = dec?.newDate ?? ''
  const newMes = dec?.newMes ?? ''
  const onDate = (date: string) => {
    const mes = date && diaFechamento != null ? suggestInvoiceMonth(date, diaFechamento) : newMes || ''
    onChange({ action: 'future', newDate: date || null, newMes: mes || null })
  }
  const targetInvalid = action === 'future' && (!newMes || newMes <= mesRef)

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm text-slate-200">
          {m.estabelecimento} <span className="text-slate-400">— {formatMoney(m.valor)}</span>
          {m.parcelaNum ? (
            <span className="text-slate-500">
              {' '}
              ({m.parcelaNum}/{m.parcelaTotal})
            </span>
          ) : null}
        </span>
        <Select
          className="w-auto"
          value={action}
          onChange={(e) => {
            const a = e.target.value as OrphanDecision['action']
            onChange(a === 'future' ? { action: 'future', newDate: newDate || null, newMes: newMes || null } : { action: a })
          }}
        >
          <option value="keep">Manter nesta fatura</option>
          <option value="future">Mover p/ fatura futura</option>
          <option value="remove">Remover</option>
        </Select>
      </div>

      {action === 'keep' && (
        <p className="mt-1.5 text-xs text-slate-400">
          Continua na fatura de <strong>{formatMonth(mesRef)}</strong>, marcado como “só no app” (gera um alerta no
          Fechamento).
        </p>
      )}
      {action === 'remove' && (
        <p className="mt-1.5 text-xs text-red-400">
          Exclui este lançamento. Use quando a cobrança não vai acontecer (compra cancelada, ou já substituída pelas
          linhas reais da fatura).
        </p>
      )}
      {action === 'future' && (
        <div className="mt-2">
          <p className="mb-1.5 text-xs text-slate-400">
            <strong>Move</strong> o lançamento para uma fatura posterior (ainda vai ser cobrado — pré-venda, envio
            separado). Informe a nova data da cobrança.
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <Label>Nova data da cobrança</Label>
              <Input type="date" value={newDate} onChange={(e) => onDate(e.target.value)} />
            </div>
            {diaFechamento == null && (
              <div>
                <Label>Fatura de destino</Label>
                <Input
                  type="month"
                  value={newMes}
                  onChange={(e) => onChange({ action: 'future', newDate: newDate || null, newMes: e.target.value || null })}
                />
              </div>
            )}
            <p className={`pb-2 text-xs ${targetInvalid ? 'text-amber-300' : 'text-emerald-400'}`}>
              {newMes ? `→ vai para a fatura de ${formatMonth(newMes)}` : 'informe a data da nova cobrança'}
              {targetInvalid && newMes ? ' · precisa ser posterior a esta fatura' : ''}
            </p>
          </div>
        </div>
      )}
    </div>
  )
}

function Chip({ children, cls, title }: { children: React.ReactNode; cls: string; title?: string }) {
  return (
    <span title={title} className={`inline-block rounded px-1.5 py-0.5 text-[10px] ${cls}`}>
      {children}
    </span>
  )
}
