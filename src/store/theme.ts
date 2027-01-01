/** Tema visual do app — preferência de UI, persistida em localStorage (não vai no cofre). */
import { create } from 'zustand'

export type ThemeId = 'dracula' | 'alucard' | 'suave'

export interface ThemeMeta {
  id: ThemeId
  nome: string
  modo: 'escuro' | 'claro'
  descricao: string
  /** [fundo, superfície, destaque, texto] para o preview no seletor */
  swatches: [string, string, string, string]
}

export const THEMES: ThemeMeta[] = [
  {
    id: 'dracula',
    nome: 'Dracula',
    modo: 'escuro',
    descricao: 'Escuro roxo-noturno, a paleta clássica.',
    swatches: ['#282a36', '#44475a', '#50fa7b', '#f8f8f2'],
  },
  {
    id: 'alucard',
    nome: 'Alucard',
    modo: 'claro',
    descricao: 'Claro cor de pergaminho, o par diurno do Dracula.',
    swatches: ['#fffbeb', '#ece7d2', '#14710a', '#1f1f1f'],
  },
  {
    id: 'suave',
    nome: 'Suave',
    modo: 'claro',
    descricao: 'Claro neutro e clean, sem distrações.',
    swatches: ['#f6f8fb', '#e2e8f0', '#059669', '#0f172a'],
  },
]

const STORAGE_KEY = 'bgm_theme'

export function storedTheme(): ThemeId {
  const v = localStorage.getItem(STORAGE_KEY)
  return v === 'dracula' || v === 'alucard' || v === 'suave' ? v : 'dracula'
}

/** Aplica o tema no <html> imediatamente (chamado também antes do React montar). */
export function applyTheme(id: ThemeId): void {
  document.documentElement.setAttribute('data-theme', id)
}

interface ThemeState {
  theme: ThemeId
  setTheme: (id: ThemeId) => void
  toggleMode: () => void
}

export const useTheme = create<ThemeState>((set, get) => ({
  theme: storedTheme(),
  setTheme: (id) => {
    localStorage.setItem(STORAGE_KEY, id)
    applyTheme(id)
    set({ theme: id })
  },
  /** Interruptor claro/escuro: alterna estritamente entre Dracula (escuro) e Alucard (claro). */
  toggleMode: () => {
    get().setTheme(get().theme === 'dracula' ? 'alucard' : 'dracula')
  },
}))
