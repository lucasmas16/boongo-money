import { useEffect } from 'react'
import { startSessionDaemons, useSession } from './store/session'
import { AppShell } from './ui/AppShell'
import { CreateProfileScreen } from './ui/CreateProfileScreen'
import { PhraseScreen } from './ui/PhraseScreen'
import { UnlockScreen } from './ui/UnlockScreen'
import { WelcomeScreen } from './ui/WelcomeScreen'

export default function App() {
  const status = useSession((s) => s.status)
  const pendingPhrase = useSession((s) => s.pendingPhrase)
  const pendingCreate = useSession((s) => s.pendingCreate)
  const cancelCreate = useSession((s) => s.cancelCreate)
  const boot = useSession((s) => s.boot)

  useEffect(() => {
    void boot()
    return startSessionDaemons()
  }, [boot])

  // criar um novo cofre mesmo já havendo cofres (a partir da gestão de cofres)
  if (pendingCreate && status !== 'unlocked') {
    return <CreateProfileScreen onBack={cancelCreate} />
  }

  switch (status) {
    case 'boot':
      return (
        <div className="flex min-h-screen items-center justify-center text-slate-400">
          <span className="animate-pulse">Carregando…</span>
        </div>
      )
    case 'no-vault':
      return <WelcomeScreen />
    case 'locked':
      return <UnlockScreen />
    case 'unlocked':
      return pendingPhrase ? <PhraseScreen /> : <AppShell />
  }
}
