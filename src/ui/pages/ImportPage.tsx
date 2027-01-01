/** Importação de planilhas (template oficial ou planilha antiga). Faturas PDF/CSV chegam na Fase 2. */
import { useRef, useState } from 'react'
import { assertFileWithinLimit, MAX_WORKBOOK_BYTES } from '../../lib/fileLimits'
import { applyImport, parseWorkbook, type ImportResult, type ParsedWorkbook } from '../../lib/importer'
import { Button, Card as Panel, ErrorBox } from '../kit'

export function ImportPage() {
  const fileRef = useRef<HTMLInputElement>(null)
  const [parsed, setParsed] = useState<ParsedWorkbook | null>(null)
  const [fileName, setFileName] = useState('')
  const [result, setResult] = useState<ImportResult | null>(null)
  const [error, setError] = useState('')

  return (
    <div className="max-w-3xl space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Importar planilha</h2>
        <p className="text-sm text-slate-400">
          Aceita o template oficial <code className="text-slate-300">BoongoMoney.xlsx</code> e o formato da planilha
          antiga (abas "Cartão X" + abas mensais). A importação de faturas em PDF/CSV chega na Fase 2.
        </p>
      </div>

      <Panel>
        <div className="space-y-3">
          <Button
            onClick={() => {
              setError('')
              setResult(null)
              fileRef.current?.click()
            }}
          >
            Escolher arquivo .xlsx
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xlsm"
            className="hidden"
            onChange={async (e) => {
              const f = e.target.files?.[0]
              if (!f) return
              try {
                assertFileWithinLimit(f, MAX_WORKBOOK_BYTES, 'A planilha')
                setParsed(await parseWorkbook(await f.arrayBuffer()))
                setFileName(f.name)
              } catch (err) {
                setParsed(null)
                setError(err instanceof Error ? err.message : 'Falha ao ler o arquivo.')
              }
              e.target.value = ''
            }}
          />
          <ErrorBox>{error}</ErrorBox>
        </div>
      </Panel>

      {parsed && !result && (
        <Panel title={`Pré-visualização — ${fileName} (formato: ${parsed.format === 'template' ? 'template oficial' : 'planilha antiga'})`}>
          <ul className="grid grid-cols-2 gap-1 text-sm text-slate-300 md:grid-cols-3">
            <li>Cartões: <strong>{parsed.cards.length}</strong></li>
            <li>Lançamentos de cartão: <strong>{parsed.expenses.length}</strong></li>
            <li>Contas: <strong>{parsed.accounts.length}</strong></li>
            <li>Despesas (mês a mês): <strong>{parsed.instances.length}</strong></li>
            <li>Receitas: <strong>{parsed.incomes.length}</strong></li>
            <li>Investimentos: <strong>{parsed.investments.length}</strong></li>
          </ul>
          {parsed.warnings.length > 0 && (
            <div className="mt-3 rounded-lg border border-amber-900 bg-amber-950/40 p-3 text-xs text-amber-300">
              <p className="mb-1 font-medium">Avisos ({parsed.warnings.length}):</p>
              <ul className="list-inside list-disc space-y-0.5">
                {parsed.warnings.slice(0, 8).map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
                {parsed.warnings.length > 8 && <li>… e mais {parsed.warnings.length - 8}</li>}
              </ul>
            </div>
          )}
          <p className="mt-3 text-xs text-slate-500">
            A importação adiciona registros ao cofre atual (cartões e contas com mesmo nome são reaproveitados). O mesmo
            arquivo não é importado duas vezes.
          </p>
          <div className="mt-3 flex gap-2">
            <Button variant="ghost" onClick={() => setParsed(null)}>
              Cancelar
            </Button>
            <Button
              onClick={() => {
                const res = applyImport(parsed)
                setResult(res)
                if (res.alreadyImported) setError('Este arquivo já foi importado neste cofre (hash idêntico).')
              }}
            >
              Importar agora
            </Button>
          </div>
        </Panel>
      )}

      {result && !result.alreadyImported && (
        <Panel title="Importação concluída ✓">
          <ul className="grid grid-cols-2 gap-1 text-sm text-slate-300 md:grid-cols-3">
            <li>Cartões criados: <strong>{result.cards}</strong></li>
            <li>Lançamentos: <strong>{result.expenses}</strong></li>
            <li>Contas: <strong>{result.accounts}</strong></li>
            <li>Despesas recorrentes: <strong>{result.provisioned}</strong></li>
            <li>Despesas mês a mês: <strong>{result.instances}</strong></li>
            <li>Receitas: <strong>{result.incomes}</strong></li>
          </ul>
          <p className="mt-3 text-sm text-emerald-400">Confira o Fechamento — os totais por mês já estão calculados.</p>
        </Panel>
      )}
    </div>
  )
}
