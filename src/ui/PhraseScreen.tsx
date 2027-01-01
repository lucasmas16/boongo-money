/** Exibe a frase de recuperação recém-gerada e exige confirmação de guarda antes de entrar. */
import { useState } from 'react'
import { useSession } from '../store/session'
import { Button, Card, CenterLayout, Logo } from './kit'
import { Mascot } from './Mascot'

export function PhraseScreen() {
  const phrase = useSession((s) => s.pendingPhrase)
  const ackPhrase = useSession((s) => s.ackPhrase)
  const [confirmed, setConfirmed] = useState(false)
  const [copied, setCopied] = useState(false)

  if (!phrase) return null
  const words = phrase.split(' ')

  const share = async () => {
    const text = `Frase de recuperação do meu cofre BoongoMoney:\n\n${phrase}\n\nGuarde em local seguro. Quem tiver esta frase acessa os dados.`
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Frase de recuperação — BoongoMoney', text })
        return
      } catch {
        /* usuário cancelou — cai para copiar */
      }
    }
    await navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2500)
  }

  return (
    <CenterLayout>
      <div className="flex flex-col items-center text-center">
        <Mascot size={80} mood="feliz" />
        <div className="mt-2">
          <Logo />
        </div>
        <p className="mt-1 text-sm text-slate-400">Sua frase de recuperação</p>
      </div>
      <Card>
        <p className="mb-4 text-sm text-slate-300">
          Estas 12 palavras são a <strong>única</strong> forma de recuperar seus dados se você esquecer a senha.
          Compartilhe com você mesmo (e-mail, notas) ou anote em papel.
        </p>
        <ol className="mb-4 grid grid-cols-3 gap-2">
          {words.map((w, i) => (
            <li key={i} className="rounded-lg bg-slate-800 px-2 py-1.5 text-center text-sm">
              <span className="mr-1 text-xs text-slate-500">{i + 1}.</span>
              {w}
            </li>
          ))}
        </ol>
        <div className="space-y-3">
          <Button variant="ghost" className="w-full" onClick={share}>
            {copied ? 'Copiado para a área de transferência ✓' : 'Compartilhar / copiar frase'}
          </Button>
          <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-300">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              className="mt-0.5 accent-emerald-500"
            />
            Guardei minha frase de recuperação em local seguro.
          </label>
          <Button className="w-full" disabled={!confirmed} onClick={ackPhrase}>
            Entrar no app
          </Button>
        </div>
      </Card>
      <p className="text-center text-xs text-amber-400/80">
        ⚠️ Sem a senha e sem a frase, os dados são irrecuperáveis — nem nós conseguimos abri-los.
      </p>
    </CenterLayout>
  )
}
