/**
 * Reatividade da camada de dados: as queries são síncronas (sqlite em memória),
 * então as páginas consultam direto no render e re-renderizam quando `bump()` é chamado
 * após qualquer mutação. `bump` também marca o cofre como sujo para o autosave.
 */
import { create } from 'zustand'
import { exec } from '../db/database'
import { useSession } from '../store/session'

const useDataVersion = create<{ v: number }>(() => ({ v: 0 }))

/** Assine nas páginas: re-render a cada mutação. */
export function useDataView(): number {
  return useDataVersion((s) => s.v)
}

export function bump(): void {
  useSession.getState().markDirty()
  useDataVersion.setState((s) => ({ v: s.v + 1 }))
}

export function logAudit(entidade: string, entidadeId: string | null, acao: 'insert' | 'update' | 'delete', payload?: unknown): void {
  exec('INSERT INTO audit_log (ts, entidade, entidade_id, acao, payload) VALUES (?, ?, ?, ?, ?)', [
    new Date().toISOString(),
    entidade,
    entidadeId,
    acao,
    payload === undefined ? null : JSON.stringify(payload),
  ])
}

export function uid(): string {
  return crypto.randomUUID()
}
