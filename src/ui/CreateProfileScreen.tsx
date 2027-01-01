/** Criação do cofre: nome + senha (com política). A frase de recuperação é exibida em seguida pelo App. */
import { useState } from 'react'
import { checkPassword, passwordValid } from '../lib/passwordPolicy'
import { useSession } from '../store/session'
import { Button, Card, CenterLayout, ErrorBox, Input, Label, Logo } from './kit'
import { Mascot } from './Mascot'

export function CreateProfileScreen({ onBack }: { onBack: () => void }) {
  const createVault = useSession((s) => s.createVault)
  const [name, setName] = useState('')
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const checks = checkPassword(pw)
  const canSubmit = name.trim().length > 0 && passwordValid(pw) && pw === pw2 && !busy

  return (
    <CenterLayout>
      <div className="flex flex-col items-center text-center">
        <Mascot size={96} mood="feliz" />
        <div className="mt-2">
          <Logo />
        </div>
        <p className="mt-1 text-sm text-slate-400">Criar novo cofre</p>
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
              await createVault(name.trim(), pw)
              // App detecta pendingPhrase e mostra a tela da frase de recuperação
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Erro ao criar o cofre.')
              setBusy(false)
            }
          }}
        >
          <div>
            <Label>Seu nome</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Como quer ser chamado" autoFocus />
          </div>
          <div>
            <Label>Senha do cofre</Label>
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
            <Label>Confirme a senha</Label>
            <Input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} placeholder="••••••••" />
            {pw2.length > 0 && pw !== pw2 && <p className="mt-1 text-xs text-red-400">As senhas não conferem.</p>}
          </div>
          <ErrorBox>{error}</ErrorBox>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" onClick={onBack} disabled={busy}>
              Voltar
            </Button>
            <Button type="submit" className="flex-1" disabled={!canSubmit}>
              {busy ? 'Criando cofre…' : 'Criar cofre'}
            </Button>
          </div>
        </form>
      </Card>
    </CenterLayout>
  )
}
