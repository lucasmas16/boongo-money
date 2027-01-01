/** Shell do app desbloqueado: navegação entre módulos, status de salvamento e página do cofre. */
import { useEffect, useState } from 'react'
import { exec, schemaVersion, tableCounts } from '../db/database'
import { APP_VERSION } from '../lib/bgm'
import { logAudit } from '../data/live'
import { useSession } from '../store/session'
import { useTheme } from '../store/theme'
import { Button, Card, IconClose, IconMenu, Input, Logo } from './kit'
import { Mascot } from './Mascot'
import { ensureDefaultCategories } from '../data/repos'
import { useDataView } from '../data/live'
import { financialMood, monthBalance, type BalanceTone } from '../data/analytics'
import { formatMoney } from '../lib/money'
import { currentMonth } from '../lib/months'
import { AccountsPage } from './pages/AccountsPage'
import { CardsPage } from './pages/CardsPage'
import { DashboardPage } from './pages/DashboardPage'
import { DespesasPage } from './pages/DespesasPage'
import { FechamentoPage } from './pages/FechamentoPage'
import { ImportPage } from './pages/ImportPage'
import { InvestimentosPage } from './pages/InvestimentosPage'
import { MetasPage } from './pages/MetasPage'
import { PersonalizacaoPage } from './pages/PersonalizacaoPage'
import { ReceitasPage } from './pages/ReceitasPage'
import { SimuladorPage } from './pages/SimuladorPage'

type PageId =
  | 'dashboard'
  | 'fechamento'
  | 'cartoes'
  | 'contas'
  | 'despesas'
  | 'receitas'
  | 'investimentos'
  | 'metas'
  | 'simulador'
  | 'importar'
  | 'personalizacao'
  | 'cofre'

const NAV: Array<{ id: PageId; label: string }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'fechamento', label: 'Fechamento' },
  { id: 'cartoes', label: 'Cartões' },
  { id: 'contas', label: 'Contas' },
  { id: 'despesas', label: 'Despesas' },
  { id: 'receitas', label: 'Receitas' },
  { id: 'investimentos', label: 'Investimentos' },
  { id: 'metas', label: 'Metas' },
  { id: 'simulador', label: 'Posso comprar?' },
  { id: 'importar', label: 'Importar planilha' },
  { id: 'personalizacao', label: 'Personalização' },
  { id: 'cofre', label: 'Cofre e backups' },
]

export function AppShell() {
  const { profileName, dirty, saving, saveError, recoveryNotice, lastSavedAt } = useSession()
  const saveNow = useSession((s) => s.saveNow)
  const exportToFile = useSession((s) => s.exportToFile)
  const lock = useSession((s) => s.lock)
  const [page, setPage] = useState<PageId>('fechamento')
  const [menuOpen, setMenuOpen] = useState(false)
  useDataView() // re-renderiza (e atualiza o humor do mascote) a cada mutação
  const { mood, frase } = financialMood(currentMonth())
  const saldoMes = monthBalance(currentMonth())

  // garante as categorias padrão em cofres criados antes da Fase 3
  useEffect(() => {
    ensureDefaultCategories()
  }, [])

  const go = (id: PageId) => {
    setPage(id)
    setMenuOpen(false)
  }

  return (
    <div className="flex min-h-screen bg-slate-950">
      {/* backdrop do drawer no mobile */}
      {menuOpen && <div className="fixed inset-0 z-30 bg-black/60 lg:hidden" onClick={() => setMenuOpen(false)} />}

      {/* sidebar: drawer deslizante abaixo de lg; fixa (layout original) no desktop.
          transform com valor direto (não translate-x-*): a utility do Tailwind v4 troca só a
          custom property --tw-translate-x, e com transition ativa o valor fica preso no Chrome. */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-64 shrink-0 flex-col overflow-y-auto border-r border-slate-800 bg-slate-900 p-4 transition-transform duration-200 lg:static lg:z-auto lg:w-56 lg:bg-slate-900/40 ${
          menuOpen ? 'max-lg:[transform:translateX(0)]' : 'max-lg:[transform:translateX(-100%)]'
        }`}
      >
        <div className="flex items-center justify-between">
          <Logo size="text-xl" />
          <button
            onClick={() => setMenuOpen(false)}
            aria-label="Fechar menu"
            className="rounded-lg p-2 text-slate-400 hover:bg-slate-800 lg:hidden"
          >
            <IconClose />
          </button>
        </div>
        <nav className="mt-6 flex-1 space-y-1">
          {NAV.map((item) => (
            <button
              key={item.label}
              onClick={() => go(item.id)}
              className={`block w-full rounded-lg px-3 py-2 text-left text-sm transition-colors pointer-coarse:py-3 ${
                page === item.id ? 'bg-emerald-600/15 font-medium text-emerald-300' : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
        {/* ações que saem do header em telas muito estreitas */}
        <div className="mt-4 space-y-1 border-t border-slate-800 pt-3 sm:hidden">
          <button
            onClick={() => {
              void saveNow(true).catch(() => {})
              setMenuOpen(false)
            }}
            disabled={saving}
            className="block w-full rounded-lg px-3 py-2 text-left text-sm text-slate-300 hover:bg-slate-800 disabled:text-slate-600 pointer-coarse:py-3"
          >
            💾 Salvar agora
          </button>
          <button
            onClick={() => {
              void exportToFile().catch(() => {})
              setMenuOpen(false)
            }}
            className="block w-full rounded-lg px-3 py-2 text-left text-sm text-slate-300 hover:bg-slate-800 pointer-coarse:py-3"
          >
            📤 Exportar .bgm
          </button>
        </div>
        <button
          onClick={() => void lock().catch(() => {})}
          className="mt-4 rounded-lg px-3 py-2 text-left text-sm text-slate-400 hover:bg-slate-800 pointer-coarse:py-3"
        >
          🔒 Bloquear cofre
        </button>
      </aside>

      <main className="min-w-0 flex-1 p-3 sm:p-6">
        <header className="mb-4 flex flex-wrap items-center justify-between gap-2 sm:gap-3 lg:mb-6">
          <div className="flex min-w-0 items-center gap-2 lg:gap-3">
            <button
              onClick={() => setMenuOpen(true)}
              aria-label="Abrir menu"
              className="rounded-lg border border-slate-700 p-2.5 text-slate-300 hover:bg-slate-800 lg:hidden"
            >
              <IconMenu className="h-5 w-5" />
            </button>
            <span title={frase} className="hidden cursor-default sm:block">
              <Mascot size={52} mood={mood} />
            </span>
            <div className="min-w-0">
              <h1 className="truncate text-base font-semibold sm:text-xl">Olá, {profileName}</h1>
              <p className="text-xs text-slate-400 sm:text-sm">
                Saldo do mês atual:{' '}
                <span className={`font-semibold ${BALANCE_COLOR[saldoMes.tone]}`}>
                  {saldoMes.semDados ? '—' : formatMoney(saldoMes.saldo)}
                </span>
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 lg:gap-3">
            <SaveStatus dirty={dirty} saving={saving} saveError={saveError} lastSavedAt={lastSavedAt} />
            <ThemeToggle />
            <Button
              variant="ghost"
              className="hidden sm:block"
              onClick={() => void saveNow(true).catch(() => {})}
              disabled={saving}
            >
              Salvar agora
            </Button>
            <Button variant="ghost" className="hidden sm:block" onClick={() => void exportToFile().catch(() => {})}>
              Exportar .bgm
            </Button>
          </div>
        </header>

        {saveError && (
          <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-500/40 bg-red-950/40 px-4 py-3 text-sm text-red-100">
            <div>
              <p className="font-semibold">Os dados ainda não foram confirmados no armazenamento.</p>
              <p className="mt-1 text-red-200">{saveError} Mantenha o aplicativo aberto e tente salvar novamente.</p>
            </div>
            <Button variant="ghost" onClick={() => void saveNow(true).catch(() => {})} disabled={saving}>
              Tentar novamente
            </Button>
          </div>
        )}

        {recoveryNotice && (
          <div role="status" className="mb-4 rounded-xl border border-amber-500/40 bg-amber-950/40 px-4 py-3 text-sm text-amber-100">
            <p className="font-semibold">Recuperação automática concluída</p>
            <p className="mt-1 text-amber-200">{recoveryNotice}</p>
          </div>
        )}

        {page === 'dashboard' && <DashboardPage />}
        {page === 'fechamento' && <FechamentoPage />}
        {page === 'cartoes' && <CardsPage />}
        {page === 'contas' && <AccountsPage />}
        {page === 'despesas' && <DespesasPage />}
        {page === 'receitas' && <ReceitasPage />}
        {page === 'investimentos' && <InvestimentosPage />}
        {page === 'metas' && <MetasPage />}
        {page === 'simulador' && <SimuladorPage />}
        {page === 'importar' && <ImportPage />}
        {page === 'personalizacao' && <PersonalizacaoPage />}
        {page === 'cofre' && <CofrePage />}
      </main>
    </div>
  )
}

const BALANCE_COLOR: Record<BalanceTone, string> = {
  verde: 'text-emerald-400',
  laranja: 'text-amber-400',
  vermelho: 'text-red-400',
  neutro: 'text-slate-400',
}

/** Atalho rápido claro/escuro no header (o seletor completo fica em Personalização). */
function ThemeToggle() {
  const theme = useTheme((s) => s.theme)
  const toggleMode = useTheme((s) => s.toggleMode)
  const escuro = theme === 'dracula'
  return (
    <button
      onClick={toggleMode}
      title={escuro ? 'Mudar para Alucard (claro)' : 'Mudar para Dracula (escuro)'}
      aria-label="Alternar entre Dracula e Alucard"
      className="rounded-lg border border-slate-700 px-2.5 py-2 text-sm text-slate-300 hover:bg-slate-800"
    >
      {escuro ? '☀️' : '🌙'}
    </button>
  )
}

function SaveStatus({
  dirty,
  saving,
  saveError,
  lastSavedAt,
}: {
  dirty: boolean
  saving: boolean
  saveError: string | null
  lastSavedAt: Date | null
}) {
  const [color, text] = saveError
    ? ['text-red-400', '● falha ao salvar']
    : saving
    ? ['text-amber-300', 'salvando…']
    : dirty
      ? ['text-amber-300', '● alterações não salvas']
      : ['text-emerald-400', `✓ salvo${lastSavedAt ? ` às ${lastSavedAt.toLocaleTimeString('pt-BR')}` : ''}`]
  return (
    <span className={`text-sm ${color}`}>
      {/* no mobile o texto vira só a bolinha de status (o title conta a história) */}
      <span className="sm:hidden" title={text}>
        ●
      </span>
      <span className="hidden sm:inline">{text}</span>
    </span>
  )
}

function CofrePage() {
  const snapshots = useSession((s) => s.snapshots)
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <ProfileCard />
        <VaultCard />
        <BackupsCard snapshots={snapshots} />
      </div>
      <VaultsManagerCard />
      <DangerZoneCard />
    </div>
  )
}

/** Gestão de cofres/usuários: lista, troca, cria e apaga cofres. */
function VaultsManagerCard() {
  const vaults = useSession((s) => s.vaults)
  const activeVaultId = useSession((s) => s.activeVaultId)
  const switchVault = useSession((s) => s.switchVault)
  const deleteVault = useSession((s) => s.deleteVault)
  const beginCreateVault = useSession((s) => s.beginCreateVault)
  const refreshVaults = useSession((s) => s.refreshVaults)

  useEffect(() => {
    void refreshVaults()
  }, [refreshVaults])

  return (
    <Card title="Gestão de cofres / usuários">
      <p className="mb-3 text-xs text-slate-500">
        Cada cofre é independente e protegido pela sua própria senha. Trocar de cofre bloqueia o atual e pede a senha do
        outro.
      </p>
      <div className="space-y-2">
        {vaults.map((v) => {
          const ativo = v.id === activeVaultId
          const saved = v.lastSavedAt ? new Date(v.lastSavedAt).toLocaleString('pt-BR') : 'nunca salvo'
          return (
            <div
              key={v.id}
              className={`flex items-center justify-between rounded-lg border px-3 py-2 ${
                ativo ? 'border-emerald-700 bg-emerald-600/10' : 'border-slate-800 bg-slate-900/40'
              }`}
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-slate-100">
                  {v.profileName || 'Cofre sem nome'}
                  {ativo && <span className="ml-2 text-xs font-normal text-emerald-400">(atual)</span>}
                </p>
                <p className="text-xs text-slate-500">último salvamento: {saved}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {!ativo && (
                  <Button variant="ghost" onClick={() => void switchVault(v.id)}>
                    Abrir
                  </Button>
                )}
                <Button
                  variant="danger"
                  onClick={() => {
                    const msg = ativo
                      ? `Apagar o cofre ATUAL de "${v.profileName || 'sem nome'}" e todos os seus dados? Esta ação é irreversível.`
                      : `Apagar o cofre de "${v.profileName || 'sem nome'}" e todos os seus dados? Esta ação é irreversível.`
                    if (confirm(msg)) void deleteVault(v.id)
                  }}
                >
                  Apagar
                </Button>
              </div>
            </div>
          )
        })}
        {vaults.length === 0 && <p className="text-sm text-slate-500">Nenhum cofre registrado.</p>}
      </div>
      <div className="mt-4">
        <Button variant="ghost" onClick={() => void beginCreateVault()}>
          + Criar novo cofre
        </Button>
      </div>
    </Card>
  )
}

/** Zona de perigo: limpar a base do cofre atual ou apagar todos os dados locais. */
function DangerZoneCard() {
  const profileName = useSession((s) => s.profileName)
  const destroyVault = useSession((s) => s.destroyVault)
  const wipeAll = useSession((s) => s.wipeAll)
  const vaults = useSession((s) => s.vaults)

  return (
    <Card title="Zona de perigo" className="border-red-900/60">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="space-y-2">
          <p className="text-sm font-medium text-slate-200">Limpar este cofre</p>
          <p className="text-xs text-slate-500">
            Remove o cofre atual ({profileName || 'sem nome'}) e todos os seus dados e backups locais. Os demais cofres
            permanecem.
          </p>
          <Button
            variant="danger"
            onClick={() => {
              if (
                confirm(
                  `Apagar o cofre "${profileName}" e TODOS os seus dados/backups locais? Esta ação não pode ser desfeita.`,
                )
              ) {
                void destroyVault()
              }
            }}
          >
            Apagar este cofre e seus dados
          </Button>
        </div>
        <div className="space-y-2">
          <p className="text-sm font-medium text-slate-200">Apagar tudo</p>
          <p className="text-xs text-slate-500">
            Remove TODOS os cofres ({vaults.length}) e todos os dados/backups locais — o app volta ao estado inicial.
          </p>
          <Button
            variant="danger"
            onClick={() => {
              if (
                confirm(
                  `Apagar TODOS os ${vaults.length} cofres e todos os dados locais? O app voltará ao estado inicial. Esta ação não pode ser desfeita.`,
                )
              ) {
                void wipeAll()
              }
            }}
          >
            Apagar todos os cofres e dados
          </Button>
        </div>
      </div>
    </Card>
  )
}

function ProfileCard() {
  const profileName = useSession((s) => s.profileName)
  const markDirty = useSession((s) => s.markDirty)
  const [name, setName] = useState(profileName)

  return (
    <Card title="Perfil">
      <div className="space-y-2">
        <Input value={name} onChange={(e) => setName(e.target.value)} />
        <Button
          variant="ghost"
          disabled={name.trim() === profileName || name.trim() === ''}
          onClick={() => {
            exec('UPDATE profile SET nome = ?', [name.trim()])
            logAudit('profile', null, 'update', { nome: name.trim() })
            useSession.setState({ profileName: name.trim() })
            markDirty()
          }}
        >
          Renomear
        </Button>
        <p className="text-xs text-slate-500">
          Alterações marcam o cofre como “não salvo”; o autosave grava em até 60 segundos.
        </p>
      </div>
    </Card>
  )
}

function VaultCard() {
  useSession((s) => s.lastSavedAt) // atualiza o diagnóstico após cada snapshot confirmado
  const counts = tableCounts()
  const version = schemaVersion()
  const totalRows = Object.values(counts).reduce((a, b) => a + b, 0)

  return (
    <Card title="Cofre">
      <dl className="space-y-1 text-sm">
        <Row k="Versão do app" v={APP_VERSION} />
        <Row k="Migrations aplicadas" v={String(version)} />
        <Row k="Tabelas" v={String(Object.keys(counts).length)} />
        <Row k="Registros" v={String(totalRows)} />
        <Row k="Criptografia" v="Argon2id + AES-256-GCM" />
      </dl>
    </Card>
  )
}

function BackupsCard({ snapshots }: { snapshots: { name: string; kind: string; size: number; lastModified: number }[] }) {
  const byKind = { auto: 0, daily: 0, monthly: 0 } as Record<string, number>
  for (const s of snapshots) byKind[s.kind] = (byKind[s.kind] ?? 0) + 1
  const latest = snapshots[0]

  return (
    <Card title="Backups locais (criptografados)">
      <dl className="space-y-1 text-sm">
        <Row k="Automáticos" v={`${byKind.auto} / 10`} />
        <Row k="Diários" v={`${byKind.daily} / 30`} />
        <Row k="Mensais" v={`${byKind.monthly} / 12`} />
        {latest && (
          <>
            <Row k="Mais recente" v={new Date(latest.lastModified).toLocaleString('pt-BR')} />
            <Row k="Tamanho" v={`${(latest.size / 1024).toFixed(1)} KB`} />
          </>
        )}
      </dl>
    </Card>
  )
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between">
      <dt className="text-slate-400">{k}</dt>
      <dd className="text-slate-200">{v}</dd>
    </div>
  )
}
