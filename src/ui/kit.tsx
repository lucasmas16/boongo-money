/** Primitivas de UI compartilhadas. */
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react'
import { addMonths, formatMonth, formatMonthShort } from '../lib/months'

export function Button({
  variant = 'primary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' | 'danger' }) {
  const styles = {
    primary: 'bg-emerald-600 hover:bg-emerald-500 text-white disabled:bg-slate-700 disabled:text-slate-400',
    ghost: 'bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:text-slate-500',
    danger: 'bg-red-900/60 hover:bg-red-800 text-red-200',
  }[variant]
  return (
    <button
      className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed ${styles} ${className}`}
      {...props}
    />
  )
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-emerald-500 ${props.className ?? ''}`}
    />
  )
}

export function Label({ children }: { children: ReactNode }) {
  return <label className="mb-1 block text-xs font-medium text-slate-400">{children}</label>
}

export function Card({ title, children, className = '' }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-xl border border-slate-800 bg-slate-900/60 p-5 ${className}`}>
      {title && <h3 className="mb-3 text-sm font-semibold text-slate-300">{title}</h3>}
      {children}
    </div>
  )
}

export function Logo({ size = 'text-2xl' }: { size?: string }) {
  return (
    <div className={`${size} font-bold tracking-tight`}>
      <span className="text-emerald-400">Boongo</span>
      <span className="text-slate-100">Money</span>
    </div>
  )
}

export function ErrorBox({ children }: { children: ReactNode }) {
  if (!children) return null
  return <div className="rounded-lg border border-red-900 bg-red-950/50 px-3 py-2 text-sm text-red-300">{children}</div>
}

export function CenterLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950 p-4">
      <div className="w-full max-w-md space-y-6">{children}</div>
    </div>
  )
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...props}
      className={`w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500 ${props.className ?? ''}`}
    />
  )
}

export function MonthNav({ value, onChange }: { value: string; onChange: (ym: string) => void }) {
  return (
    <div className="flex items-center gap-1 sm:gap-2">
      <Button variant="ghost" className="pointer-coarse:min-h-11" onClick={() => onChange(addMonths(value, -1))} aria-label="Mês anterior">
        ‹
      </Button>
      <span className="min-w-16 text-center text-sm font-medium capitalize text-slate-200 sm:min-w-40">
        {/* rótulo curto no mobile ("jul/26"), completo a partir de sm */}
        <span className="sm:hidden">{formatMonthShort(value)}</span>
        <span className="hidden sm:inline">{formatMonth(value)}</span>
      </span>
      <Button variant="ghost" className="pointer-coarse:min-h-11" onClick={() => onChange(addMonths(value, 1))} aria-label="Próximo mês">
        ›
      </Button>
    </div>
  )
}

type Align = 'left' | 'right' | 'center'
/**
 * Coluna: string (alinha à esquerda) ou { label, align, cls }. Use `cls` (ex.:
 * 'hidden md:table-cell') para ocultar colunas secundárias em telas estreitas —
 * o <Td> correspondente da linha precisa da mesma classe.
 */
export type TableHeader = string | { label: string; align?: Align; cls?: string }
const ALIGN_CLS: Record<Align, string> = { left: 'text-left', right: 'text-right', center: 'text-center' }

export function Table({ headers, children }: { headers: TableHeader[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-slate-800 text-xs text-slate-500">
            {headers.map((h, i) => {
              const label = typeof h === 'string' ? h : h.label
              const align: Align = typeof h === 'string' ? 'left' : (h.align ?? 'left')
              const cls = typeof h === 'string' ? '' : (h.cls ?? '')
              return (
                <th key={i} className={`px-2 py-2 font-medium ${ALIGN_CLS[align]} ${cls}`}>
                  {label}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

export function Td({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <td className={`border-b border-slate-800/60 px-2 py-1.5 ${className}`}>{children}</td>
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-sm text-slate-500">{children}</p>
}

/** Botão pequeno de ação em linha de tabela. */
export function RowAction({
  children,
  onClick,
  title,
  danger,
}: {
  children: ReactNode
  onClick: () => void
  title?: string
  danger?: boolean
}) {
  const hover = danger ? 'hover:bg-red-900/60 hover:text-red-200' : 'hover:bg-slate-700 hover:text-slate-100'
  return (
    <button
      onClick={onClick}
      title={title}
      className={`inline-flex items-center justify-center gap-1 rounded px-1.5 py-1 text-xs text-slate-400 pointer-coarse:min-h-10 pointer-coarse:min-w-10 ${hover}`}
    >
      {children}
    </button>
  )
}

/** Hamburger — abrir o menu lateral no mobile. */
export const IconMenu = (p: { className?: string }) => (
  <Svg {...p}>
    <path d="M3 6h18M3 12h18M3 18h18" />
  </Svg>
)

/** Lixeira — excluir um item. */
export function IconTrash({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m2 0v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6" />
      <path d="M10 11v6M14 11v6" />
    </svg>
  )
}

/** Lixeira com camadas/seta — excluir este item e todos os futuros (a série). */
export function IconTrashSeries({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h13M8 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m1 3v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V9" />
      <path d="M18 9v8M21 12l-3 3-3-3" />
    </svg>
  )
}

/** Wrapper base dos ícones de linha (estilo line, 24px, herda a cor). */
function Svg({ className = 'h-4 w-4', children }: { className?: string; children: ReactNode }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}

/** Lápis — editar. */
export const IconEdit = (p: { className?: string }) => (
  <Svg {...p}>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </Svg>
)

/** Check simples — confirmar. */
export const IconCheck = (p: { className?: string }) => (
  <Svg {...p}>
    <path d="M20 6 9 17l-5-5" />
  </Svg>
)

/** Check em círculo — marcar como pago. */
export const IconPay = (p: { className?: string }) => (
  <Svg {...p}>
    <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
    <path d="m9 11 3 3L22 4" />
  </Svg>
)

/** Seta de retorno — reabrir / desfazer. */
export const IconUndo = (p: { className?: string }) => (
  <Svg {...p}>
    <path d="M3 7v6h6" />
    <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" />
  </Svg>
)

/** Setas circulares — reativar. */
export const IconRefresh = (p: { className?: string }) => (
  <Svg {...p}>
    <path d="M3 2v6h6" />
    <path d="M21 12A9 9 0 0 0 6 5.3L3 8" />
    <path d="M21 22v-6h-6" />
    <path d="M3 12a9 9 0 0 0 15 6.7l3-2.7" />
  </Svg>
)

/** Caixa de arquivo — encerrar/arquivar. */
export const IconArchive = (p: { className?: string }) => (
  <Svg {...p}>
    <rect x="3" y="4" width="18" height="4" rx="1" />
    <path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8" />
    <path d="M10 12h4" />
  </Svg>
)

/** X — fechar / ignorar / desvincular. */
export const IconClose = (p: { className?: string }) => (
  <Svg {...p}>
    <path d="M18 6 6 18M6 6l12 12" />
  </Svg>
)

/** Elo de corrente — vincular. */
export const IconLink = (p: { className?: string }) => (
  <Svg {...p}>
    <path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1.5 1.5" />
    <path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1.5-1.5" />
  </Svg>
)
