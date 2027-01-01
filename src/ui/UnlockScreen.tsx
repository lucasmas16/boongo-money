/** Desbloqueio do cofre local (senha), recuperação por frase ou abertura de arquivo .bgm. */
import { useRef, useState } from 'react'
import { isValidPhrase } from '../lib/recovery'
import { checkPassword, passwordValid } from '../lib/passwordPolicy'
import { useSession } from '../store/session'
import { Button, Card, CenterLayout, ErrorBox, Input, Label, Logo } from './kit'
import { Mascot } from './Mascot'

export function UnlockScreen() {
  const vaultInfo = useSession((s) => s.vaultInfo)
  const vaults = useSession((s) => s.vaults)
  const unlock = useSession((s) => s.unlock)
  const beginCreateVault = useSession((s) => s.beginCreateVault)
  const [mode, setMode] = useState<'password' | 'phrase' | 'picker'>('password')
  const [pw, setPw] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const [fileBytes, setFileBytes] = useState<Uint8Array | null>(null)
  const [fileName, setFileName] = useState('')

  if (fileBytes) {
    return <UnlockFileForm fileName={fileName} fileBytes={fileBytes} onBack={() => setFileBytes(null)} />
  }
  if (mode === 'phrase') return <RecoveryForm onBack={() => setMode('password')} />
  if (mode === 'picker') return <VaultPicker onBack={() => setMode('password')} />

  const lastSaved = vaultInfo?.lastSnapshotAt ? new Date(vaultInfo.lastSnapshotAt).toLocaleString('pt-BR') : null

  return (
    <CenterLayout>
      <div className="flex flex-col items-center text-center">
        <Mascot size={104} mood="neutro" />
        <div className="mt-2">
          <Logo size="text-3xl" />
        </div>
        {vaultInfo && (
          <p className="mt-2 text-sm text-slate-400">
            Cofre de <span className="font-medium text-slate-200">{vaultInfo.profileName}</span>
            {lastSaved && <span className="block text-xs text-slate-500">último salvamento: {lastSaved}</span>}
          </p>
        )}
      </div>
      <Card>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault()
            if (!pw || busy) return
            setBusy(true)
            setError('')
            try {
              await unlock({ password: pw })
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Falha ao desbloquear.')
              setBusy(false)
            }
          }}
        >
          <div>
            <Label>Senha do cofre</Label>
            <Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="••••••••" autoFocus />
          </div>
          <ErrorBox>{error}</ErrorBox>
          <Button type="submit" className="w-full" disabled={!pw || busy}>
            {busy ? 'Desbloqueando…' : 'Desbloquear'}
          </Button>
        </form>
        <div className="mt-4 flex flex-col gap-1 text-center">
          {vaults.length > 1 && (
            <button className="text-xs text-emerald-400 hover:text-emerald-300" onClick={() => setMode('picker')}>
              Trocar de cofre ({vaults.length} cofres)
            </button>
          )}
          <button className="text-xs text-slate-400 hover:text-slate-200" onClick={() => setMode('phrase')}>
            Esqueci minha senha (usar frase de recuperação)
          </button>
          <button className="text-xs text-slate-400 hover:text-slate-200" onClick={() => void beginCreateVault()}>
            Criar novo cofre
          </button>
          <button className="text-xs text-slate-400 hover:text-slate-200" onClick={() => fileRef.current?.click()}>
            Abrir outro arquivo .bgm
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".bgm"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0]
            if (!f) return
            setFileBytes(new Uint8Array(await f.arrayBuffer()))
            setFileName(f.name)
            e.target.value = ''
          }}
        />
      </Card>
    </CenterLayout>
  )
}

/** Desbloqueio de um arquivo .bgm fornecido pelo usuário (também usado no primeiro acesso). */
export function UnlockFileForm({
  fileName,
  fileBytes,
  onBack,
}: {
  fileName: string
  fileBytes: Uint8Array
  onBack: () => void
}) {
  const unlock = useSession((s) => s.unlock)
  const [pw, setPw] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  return (
    <CenterLayout>
      <div className="flex flex-col items-center text-center">
        <Mascot size={88} mood="neutro" />
        <div className="mt-2">
          <Logo />
        </div>
        <p className="mt-1 text-sm text-slate-400">
          Abrir <span className="font-mono text-slate-300">{fileName}</span>
        </p>
      </div>
      <Card>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault()
            if (!pw || busy) return
            setBusy(true)
            setError('')
            try {
              await unlock({ password: pw }, fileBytes)
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Falha ao abrir o arquivo.')
              setBusy(false)
            }
          }}
        >
          <div>
            <Label>Senha do arquivo</Label>
            <Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="••••••••" autoFocus />
          </div>
          <ErrorBox>{error}</ErrorBox>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" onClick={onBack} disabled={busy}>
              Voltar
            </Button>
            <Button type="submit" className="flex-1" disabled={!pw || busy}>
              {busy ? 'Abrindo…' : 'Abrir cofre'}
            </Button>
          </div>
        </form>
      </Card>
    </CenterLayout>
  )
}

/** Seletor de cofres: escolher qual cofre/usuário desbloquear, ou criar um novo. */
function VaultPicker({ onBack }: { onBack: () => void }) {
  const vaults = useSession((s) => s.vaults)
  const activeVaultId = useSession((s) => s.activeVaultId)
  const selectVault = useSession((s) => s.selectVault)
  const beginCreateVault = useSession((s) => s.beginCreateVault)

  return (
    <CenterLayout>
      <div className="flex flex-col items-center text-center">
        <Mascot size={88} mood="neutro" />
        <div className="mt-2">
          <Logo />
        </div>
        <p className="mt-1 text-sm text-slate-400">Escolha um cofre</p>
      </div>
      <Card>
        <div className="space-y-2">
          {vaults.map((v) => {
            const saved = v.lastSavedAt ? new Date(v.lastSavedAt).toLocaleString('pt-BR') : 'nunca salvo'
            const ativo = v.id === activeVaultId
            return (
              <button
                key={v.id}
                onClick={() => void selectVault(v.id)}
                className={`flex w-full items-center justify-between rounded-lg border px-3 py-2.5 text-left transition-colors ${
                  ativo
                    ? 'border-emerald-600 bg-emerald-600/10'
                    : 'border-slate-700 hover:border-slate-600 hover:bg-slate-800'
                }`}
              >
                <span>
                  <span className="block text-sm font-medium text-slate-100">{v.profileName || 'Cofre sem nome'}</span>
                  <span className="block text-xs text-slate-500">último salvamento: {saved}</span>
                </span>
                {ativo && <span className="text-xs font-medium text-emerald-400">atual</span>}
              </button>
            )
          })}
        </div>
        <div className="mt-4 flex flex-col gap-1 text-center">
          <button className="text-xs text-emerald-400 hover:text-emerald-300" onClick={() => void beginCreateVault()}>
            + Criar novo cofre
          </button>
          <button className="text-xs text-slate-400 hover:text-slate-200" onClick={onBack}>
            Voltar
          </button>
        </div>
      </Card>
    </CenterLayout>
  )
}

/** Recuperação: frase de 12 palavras desbloqueia e define nova senha. */
function RecoveryForm({ onBack }: { onBack: () => void }) {
  const unlock = useSession((s) => s.unlock)
  const [phrase, setPhrase] = useState('')
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const phraseOk = isValidPhrase(phrase)
  const checks = checkPassword(pw)
  const canSubmit = phraseOk && passwordValid(pw) && pw === pw2 && !busy

  return (
    <CenterLayout>
      <div className="flex flex-col items-center text-center">
        <Mascot size={88} mood="preocupado" />
        <div className="mt-2">
          <Logo />
        </div>
        <p className="mt-1 text-sm text-slate-400">Recuperar acesso com a frase</p>
      </div>
      <Card>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault()
            if (!canSubmit) return
            setBusy(true)
            setError('')
            try {
              await unlock({ phrase }, undefined, pw)
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Falha na recuperação.')
              setBusy(false)
            }
          }}
        >
          <div>
            <Label>Frase de recuperação (12 palavras)</Label>
            <textarea
              value={phrase}
              onChange={(e) => setPhrase(e.target.value)}
              rows={3}
              placeholder="palavra1 palavra2 palavra3 …"
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-emerald-500"
              autoFocus
            />
            {phrase.trim().length > 0 && !phraseOk && (
              <p className="mt-1 text-xs text-red-400">Frase inválida — confira as 12 palavras.</p>
            )}
          </div>
          <div>
            <Label>Nova senha</Label>
            <Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="••••••••" />
            <ul className="mt-2 space-y-1">
              {checks.map((c) => (
                <li key={c.label} className={`text-xs ${c.ok ? 'text-emerald-400' : 'text-slate-500'}`}>
                  {c.ok ? '✓' : '○'} {c.label}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <Label>Confirme a nova senha</Label>
            <Input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} placeholder="••••••••" />
            {pw2.length > 0 && pw !== pw2 && <p className="mt-1 text-xs text-red-400">As senhas não conferem.</p>}
          </div>
          <ErrorBox>{error}</ErrorBox>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" onClick={onBack} disabled={busy}>
              Voltar
            </Button>
            <Button type="submit" className="flex-1" disabled={!canSubmit}>
              {busy ? 'Recuperando…' : 'Recuperar e definir senha'}
            </Button>
          </div>
        </form>
      </Card>
    </CenterLayout>
  )
}
