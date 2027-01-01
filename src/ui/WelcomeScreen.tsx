/** Primeiro acesso: criar um cofre novo ou abrir um arquivo .bgm existente. */
import { useRef, useState } from 'react'
import { useSession } from '../store/session'
import { Button, Card, CenterLayout, ErrorBox, Logo } from './kit'
import { Mascot } from './Mascot'
import { CreateProfileScreen } from './CreateProfileScreen'
import { UnlockFileForm } from './UnlockScreen'

export function WelcomeScreen() {
  const opfsOk = useSession((s) => s.opfsOk)
  const [mode, setMode] = useState<'menu' | 'create' | 'open-file'>('menu')
  const fileRef = useRef<HTMLInputElement>(null)
  const [fileBytes, setFileBytes] = useState<Uint8Array | null>(null)
  const [fileName, setFileName] = useState('')
  const [error, setError] = useState('')

  if (mode === 'create') return <CreateProfileScreen onBack={() => setMode('menu')} />
  if (mode === 'open-file' && fileBytes) {
    return <UnlockFileForm fileName={fileName} fileBytes={fileBytes} onBack={() => setMode('menu')} />
  }

  return (
    <CenterLayout>
      <div className="flex flex-col items-center text-center">
        <Mascot size={120} mood="feliz" />
        <div className="mt-2">
          <Logo size="text-4xl" />
        </div>
        <p className="mt-2 text-sm text-slate-400">Gestão financeira pessoal, privada e local</p>
      </div>
      {!opfsOk && (
        <ErrorBox>
          Este navegador não suporta armazenamento local (OPFS). Você ainda pode usar o app exportando e abrindo
          arquivos .bgm manualmente.
        </ErrorBox>
      )}
      <Card>
        <div className="space-y-3">
          <Button className="w-full" onClick={() => setMode('create')}>
            Criar novo cofre
          </Button>
          <Button
            variant="ghost"
            className="w-full"
            onClick={() => {
              setError('')
              fileRef.current?.click()
            }}
          >
            Abrir arquivo .bgm existente
          </Button>
          <ErrorBox>{error}</ErrorBox>
          <input
            ref={fileRef}
            type="file"
            accept=".bgm"
            className="hidden"
            onChange={async (e) => {
              const f = e.target.files?.[0]
              if (!f) return
              try {
                setFileBytes(new Uint8Array(await f.arrayBuffer()))
                setFileName(f.name)
                setMode('open-file')
              } catch {
                setError('Não foi possível ler o arquivo.')
              }
              e.target.value = ''
            }}
          />
        </div>
      </Card>
      <p className="text-center text-xs text-slate-500">
        Seus dados são criptografados com sua senha e nunca saem do seu dispositivo.
      </p>
    </CenterLayout>
  )
}
