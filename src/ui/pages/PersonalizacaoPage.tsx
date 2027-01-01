/** Personalização: tema (par claro/escuro Dracula↔Alucard + alternativo Suave) e o mascote Conde Boongo. */
import { THEMES, useTheme, type ThemeId } from '../../store/theme'
import { Card as Panel } from '../kit'
import { Mascot } from '../Mascot'

export function PersonalizacaoPage() {
  const theme = useTheme((s) => s.theme)
  const setTheme = useTheme((s) => s.setTheme)
  const par = THEMES.filter((t) => t.id === 'dracula' || t.id === 'alucard')
  const extra = THEMES.filter((t) => t.id === 'suave')

  const ThemeCard = ({ id }: { id: ThemeId }) => {
    const t = THEMES.find((x) => x.id === id)!
    const ativo = t.id === theme
    return (
      <button
        onClick={() => setTheme(t.id)}
        className={`rounded-xl border p-3 text-left transition-colors ${
          ativo ? 'border-emerald-500 ring-1 ring-emerald-500/50' : 'border-slate-800 hover:border-slate-600'
        }`}
      >
        <div className="mb-2 flex h-16 overflow-hidden rounded-lg" style={{ background: t.swatches[0] }}>
          <div className="flex w-full items-end gap-1 p-2">
            <span className="h-7 flex-1 rounded" style={{ background: t.swatches[1] }} />
            <span className="h-9 flex-1 rounded" style={{ background: t.swatches[2] }} />
            <span className="h-5 flex-1 rounded" style={{ background: t.swatches[3] }} />
          </div>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium">
            {t.modo === 'escuro' ? '🌙' : '☀️'} {t.nome}
          </span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">{t.modo}</span>
        </div>
        <p className="mt-1 text-xs text-slate-500">{t.descricao}</p>
        {ativo && <p className="mt-1 text-xs font-medium text-emerald-400">✓ em uso</p>}
      </button>
    )
  }

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">Personalização</h2>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Panel title="Modo claro / escuro">
            <p className="mb-3 text-sm text-slate-400">
              O par oficial: <strong className="text-slate-200">Dracula</strong> no escuro e{' '}
              <strong className="text-slate-200">Alucard</strong> no claro. O atalho ☀️/🌙 no topo alterna entre os dois.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {par.map((t) => (
                <ThemeCard key={t.id} id={t.id} />
              ))}
            </div>
          </Panel>

          <Panel title="Tema alternativo">
            <p className="mb-3 text-sm text-slate-400">Prefere algo mais sóbrio? O Suave é um claro neutro e clean.</p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {extra.map((t) => (
                <ThemeCard key={t.id} id={t.id} />
              ))}
            </div>
            <p className="mt-3 text-xs text-slate-500">
              O tema é uma preferência deste dispositivo (guardada no navegador), não vai dentro do cofre.
            </p>
          </Panel>
        </div>

        <Panel title="Conde Boongo">
          <div className="flex flex-col items-center text-center">
            <Mascot size={150} />
            <p className="mt-3 text-sm font-medium text-slate-200">Conde Boongo</p>
            <p className="mt-1 text-xs text-slate-500">
              Seu mordomo das finanças: imortal como uma dívida no rotativo, mas aqui pra te ajudar a fugir dela.
            </p>
          </div>
        </Panel>
      </div>
    </div>
  )
}
