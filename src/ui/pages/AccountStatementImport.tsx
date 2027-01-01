/**
 * Envio de extrato (OFX/CSV/PDF) por dentro de uma conta. O arquivo determina os meses
 * (pode cobrir vários); dedup automático por conta, marcação de suspeitos, saldo atualizado
 * pelo extrato e status de mês completo/pendente. 100% local.
 */
import { useMemo, useRef, useState } from 'react'
import { type Account } from '../../data/repos'
import { sha256hex } from '../../lib/crypto'
import { assertFileWithinLimit, MAX_STATEMENT_BYTES } from '../../lib/fileLimits'
import { formatMoney } from '../../lib/money'
import { formatDate, formatMonth } from '../../lib/months'
import { parseAccountStatement } from '../../lib/statements/accountStatement'
import { applyAccountImport, buildAccountImportPlan, type AccountImportPlan, type AccountImportResult } from '../../lib/statements/accountImport'
import { PdfPasswordRequiredError, extractDocument } from '../../lib/statements/extract'
import { BANK_LABEL } from '../../lib/statements/types'
import { Button, Card as Panel, ErrorBox, Input, Label, Table, Td } from '../kit'

type Step =
  | { id: 'pick' }
  | { id: 'password'; fileName: string; bytes: ArrayBuffer; wrong: boolean }
  | { id: 'review'; fileName: string; plan: AccountImportPlan }
  | { id: 'done'; result: AccountImportResult }

export function AccountStatementImport({ account, onClose }: { account: Account; onClose: () => void }) {
  const [step, setStep] = useState<Step>({ id: 'pick' })
  const [error, setError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const load = async (fileName: string, bytes: ArrayBuffer, password?: string) => {
    setError('')
    try {
      const doc = await extractDocument(fileName, bytes, password)
      const statement = parseAccountStatement(doc)
      const fileHash = await sha256hex(new Uint8Array(bytes))
      const plan = buildAccountImportPlan(account.id, statement, fileHash)
      setStep({ id: 'review', fileName, plan })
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
        <h4 className="text-sm font-semibold text-slate-200">Enviar extrato — {account.banco}</h4>
        <Button variant="ghost" onClick={onClose}>
          Fechar
        </Button>
      </div>

      {step.id === 'pick' && (
        <div>
          <p className="mb-3 text-xs text-slate-400">
            <strong>OFX (.ofx)</strong> funciona para qualquer banco — é o padrão universal de extratos, com dedup por
            identificador único (FITID). CSV é suportado para Nubank e Inter; PDF é best-effort. O arquivo pode cobrir um
            mês (mês em curso fica <strong>pendente</strong> se não chegou ao fim do mês) ou vários meses de uma vez. 100%
            local.
          </p>
          <Button onClick={() => fileRef.current?.click()}>Escolher arquivo (.ofx, .csv ou .pdf)</Button>
          <input
            ref={fileRef}
            type="file"
            accept=".ofx,.csv,.pdf"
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
          fileName={step.fileName}
          plan={step.plan}
          onCancel={() => setStep({ id: 'pick' })}
          onDone={(result) => setStep({ id: 'done', result })}
        />
      )}

      {step.id === 'done' && (
        <div>
          <h4 className="mb-2 text-sm font-semibold text-emerald-400">
            {step.result.alreadyImported ? 'Arquivo já importado' : 'Extrato importado ✓'}
          </h4>
          {step.result.alreadyImported ? (
            <p className="text-sm text-amber-300">Este arquivo já foi importado nesta conta (hash idêntico) — nada foi duplicado.</p>
          ) : (
            <ul className="space-y-1 text-sm text-slate-300">
              <li>Lançamentos novos: <strong>{step.result.inserted}</strong></li>
              <li>Duplicados ignorados: <strong>{step.result.duplicates}</strong></li>
              <li>Suspeitos marcados: <strong className={step.result.suspeitos ? 'text-amber-300' : ''}>{step.result.suspeitos}</strong></li>
              <li>Meses completos: <strong>{step.result.monthsComplete}</strong> · pendentes: <strong className={step.result.monthsPending ? 'text-amber-300' : ''}>{step.result.monthsPending}</strong></li>
              <li>Saldo da conta {step.result.saldoAtualizado ? 'atualizado pelo extrato' : 'mantido (extrato mais antigo)'}</li>
            </ul>
          )}
          <div className="mt-3 flex gap-2">
            <Button variant="ghost" onClick={() => setStep({ id: 'pick' })}>
              Enviar outro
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
  fileName,
  plan,
  onCancel,
  onDone,
}: {
  fileName: string
  plan: AccountImportPlan
  onCancel: () => void
  onDone: (r: AccountImportResult) => void
}) {
  const st = plan.statement
  const fonte = st.source.toUpperCase()
  const bancoLabel = st.bank ? BANK_LABEL[st.bank] : 'banco não identificado'
  const applied = useMemo(() => plan, [plan])

  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm text-slate-300">
          {fileName} — <strong>{fonte}</strong> · {bancoLabel}
          {st.dtStart && st.dtEnd && (
            <>
              {' '}
              · período {formatDate(st.dtStart)} a {formatDate(st.dtEnd)}
            </>
          )}
        </p>
        <p className="mt-1 text-xs text-slate-400">
          Novos: <strong className="text-slate-200">{plan.novos}</strong> · duplicados (ignorados):{' '}
          <strong className="text-slate-200">{plan.duplicados}</strong> · suspeitos:{' '}
          <strong className={plan.suspeitos ? 'text-amber-300' : 'text-slate-200'}>{plan.suspeitos}</strong>
          {plan.saldoAplicar != null ? (
            <> · saldo do extrato: <strong className="text-emerald-300">{formatMoney(plan.saldoAplicar)}</strong> (será aplicado)</>
          ) : st.ledgerBal != null ? (
            <> · saldo do extrato {formatMoney(st.ledgerBal)} (não aplicado — extrato mais antigo que o saldo atual)</>
          ) : null}
        </p>
        {st.warnings.map((w, i) => (
          <p key={i} className="mt-1 text-xs text-amber-300">
            ⚠ {w}
          </p>
        ))}
        {plan.alreadyImported && (
          <p className="mt-1 text-xs text-amber-300">⚠ Este arquivo já foi importado nesta conta — nada será duplicado.</p>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        {plan.months.map((m) => (
          <span
            key={m.mesRef}
            className={`rounded-lg border px-2 py-1 text-xs ${
              m.completo ? 'border-emerald-800 bg-emerald-950/30 text-emerald-300' : 'border-amber-800 bg-amber-950/30 text-amber-300'
            }`}
            title={`Entradas ${formatMoney(m.entradas)} · saídas ${formatMoney(m.saidas)}`}
          >
            <span className="capitalize">{formatMonth(m.mesRef)}</span> · {m.novos} novos · {m.completo ? 'completo' : 'pendente'}
          </span>
        ))}
      </div>

      <Panel title={`Lançamentos (${plan.rows.length})`}>
        <div className="max-h-96 overflow-y-auto">
          <Table
            headers={[
              'Data',
              'Descrição',
              { label: 'Valor', align: 'right' },
              { label: 'Situação', align: 'center' },
            ]}
          >
            {plan.rows.map((row, i) => (
              <tr key={i} className={row.duplicate ? 'opacity-40' : ''}>
                <Td className="whitespace-nowrap text-slate-400">{formatDate(row.tx.data)}</Td>
                <Td>
                  {row.tx.descricao}
                  {row.tx.suspeito && <span className="ml-1.5 rounded bg-amber-900/50 px-1.5 py-0.5 text-[10px] text-amber-300">⚠ suspeito</span>}
                </Td>
                <Td className={`text-right ${row.tx.valor >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{formatMoney(row.tx.valor)}</Td>
                <Td className="text-center">
                  {row.duplicate ? (
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">duplicado</span>
                  ) : (
                    <span className="rounded bg-emerald-900/50 px-1.5 py-0.5 text-[10px] text-emerald-300">novo</span>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        </div>
      </Panel>

      <div className="flex items-center justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          Cancelar
        </Button>
        <Button onClick={() => onDone(applyAccountImport(applied))}>
          {plan.alreadyImported ? 'Fechar' : `Importar ${plan.novos} lançamento(s)`}
        </Button>
      </div>
    </div>
  )
}
