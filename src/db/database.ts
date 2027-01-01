/**
 * Banco SQLite em memória (sqlite-wasm).
 * Os dados em repouso existem APENAS como snapshots .bgm criptografados (OPFS ou arquivo
 * exportado) — o banco aberto vive só na memória da aba enquanto o cofre está desbloqueado.
 */
import sqlite3InitModule, { type Database, type Sqlite3Static } from '@sqlite.org/sqlite-wasm'
import { drizzle, type SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy'
import * as schema from './schema'

// Migrations geradas pelo drizzle-kit, embutidas no bundle como texto.
const migrationFiles = import.meta.glob('../../drizzle/*.sql', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

let sqlite3: Sqlite3Static | null = null
let db: Database | null = null
let transactionDepth = 0
let transactionSequence = 0

export class UnsupportedDatabaseSchemaError extends Error {}

async function getSqlite3(): Promise<Sqlite3Static> {
  sqlite3 ??= await sqlite3InitModule()
  return sqlite3
}

function requireDb(): Database {
  if (!db) throw new Error('Banco não está aberto.')
  return db
}

export function isOpen(): boolean {
  return db !== null
}

export function closeDatabase(): void {
  db?.close()
  db = null
  transactionDepth = 0
}

function configureDatabase(): void {
  exec('PRAGMA foreign_keys = ON')
  if (exec('PRAGMA foreign_keys')[0]?.[0] !== 1) {
    throw new Error('Não foi possível ativar a proteção de integridade referencial do SQLite.')
  }
}

/** Cria um banco vazio em memória e aplica as migrations. */
export async function createDatabase(): Promise<void> {
  const s = await getSqlite3()
  closeDatabase()
  db = new s.oo1.DB(':memory:')
  try {
    configureDatabase()
    runMigrations()
    assertDatabaseIntegrity()
  } catch (error) {
    closeDatabase()
    throw error
  }
}

/** Carrega uma imagem SQLite (payload decifrado de um .bgm) e aplica migrations pendentes. */
export async function loadDatabase(bytes: Uint8Array): Promise<void> {
  const s = await getSqlite3()
  closeDatabase()
  db = new s.oo1.DB(':memory:')
  try {
    const p = s.wasm.allocFromTypedArray(bytes)
    const rc = s.capi.sqlite3_deserialize(
      db.pointer!,
      'main',
      p,
      bytes.byteLength,
      bytes.byteLength,
      s.capi.SQLITE_DESERIALIZE_FREEONCLOSE | s.capi.SQLITE_DESERIALIZE_RESIZEABLE,
    )
    if (rc !== 0) throw new Error(`Falha ao carregar o banco (sqlite3_deserialize rc=${rc}).`)
    configureDatabase()
    assertDatabaseIntegrity()
    runMigrations()
    assertDatabaseIntegrity()
  } catch (error) {
    closeDatabase()
    throw error
  }
}

/** Serializa o banco aberto para bytes (imagem SQLite). */
export function exportDatabase(): Uint8Array {
  const s = sqlite3
  if (!s) throw new Error('SQLite não inicializado.')
  assertDatabaseIntegrity()
  return s.capi.sqlite3_js_db_export(requireDb().pointer!)
}

export function exec(sql: string, params: unknown[] = []): unknown[][] {
  const rows: unknown[][] = []
  requireDb().exec({
    sql,
    bind: params.length ? (params as never[]) : undefined,
    rowMode: 'array',
    resultRows: rows as never[],
  })
  return rows
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' && value !== null) || typeof value === 'function'
  ) && typeof (value as { then?: unknown }).then === 'function'
}

/**
 * Executa mutações síncronas de forma atômica. Chamadas aninhadas usam SAVEPOINT;
 * isso também permite usar o helper dentro de uma transação aberta pelo chamador.
 */
export function transaction<T>(
  work: () => T & (T extends PromiseLike<unknown> ? never : unknown),
): T {
  const database = requireDb()
  const s = sqlite3
  if (!s) throw new Error('SQLite não inicializado.')

  const useSavepoint = transactionDepth > 0 || s.capi.sqlite3_get_autocommit(database.pointer!) === 0
  const savepoint = `bgm_tx_${++transactionSequence}`

  if (useSavepoint) database.exec(`SAVEPOINT "${savepoint}"`)
  else database.exec('BEGIN IMMEDIATE')
  transactionDepth += 1

  try {
    const result = work()
    if (isPromiseLike(result)) throw new Error('Transações do banco devem ser síncronas.')

    if (useSavepoint) database.exec(`RELEASE SAVEPOINT "${savepoint}"`)
    else database.exec('COMMIT')
    return result
  } catch (error) {
    try {
      if (useSavepoint) {
        database.exec(`ROLLBACK TO SAVEPOINT "${savepoint}"`)
        database.exec(`RELEASE SAVEPOINT "${savepoint}"`)
      } else {
        database.exec('ROLLBACK')
      }
    } catch {
      // Preserva a exceção original.
    }
    throw error
  } finally {
    transactionDepth = Math.max(0, transactionDepth - 1)
  }
}

/** Interrompe importação/exportação se o SQLite detectar páginas ou índices inconsistentes. */
export function assertDatabaseIntegrity(): void {
  const result = exec('PRAGMA quick_check')
  if (!(result.length === 1 && result[0]?.[0] === 'ok')) {
    const detail = result
      .map((row) => String(row[0] ?? ''))
      .filter(Boolean)
      .join('; ')
    throw new Error(`O banco de dados não passou na verificação de integridade${detail ? `: ${detail}` : '.'}`)
  }

  const foreignKeyViolations = exec('PRAGMA foreign_key_check')
  if (foreignKeyViolations.length > 0) {
    const detail = foreignKeyViolations
      .slice(0, 10)
      .map((row) => `${String(row[0] ?? '?')}#${String(row[1] ?? '?')} → ${String(row[2] ?? '?')}`)
      .join('; ')
    throw new Error(`O banco contém referências órfãs${detail ? `: ${detail}` : '.'}`)
  }
}

function runMigrations(): void {
  exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)')
  const applied = new Set(exec('SELECT name FROM schema_migrations').map((r) => r[0] as string))
  const files = Object.entries(migrationFiles).sort(([a], [b]) => a.localeCompare(b))
  const supportedNames = new Set(files.map(([path]) => path.split('/').pop()!))
  const unknown = [...applied].filter((name) => !supportedNames.has(name))
  if (unknown.length > 0) {
    throw new UnsupportedDatabaseSchemaError(
      `O banco foi criado por uma versão mais nova do BoongoMoney (${unknown.join(', ')}). Atualize o aplicativo.`,
    )
  }
  for (const [path, sql] of files) {
    const name = path.split('/').pop()!
    if (applied.has(name)) continue
    transaction(() => {
      for (const stmt of sql.split('--> statement-breakpoint')) {
        const trimmed = stmt.trim()
        if (trimmed) requireDb().exec(trimmed)
      }
      exec('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)', [name, new Date().toISOString()])
    })
  }
}

/** Versão do schema = número de migrations aplicadas. */
export function schemaVersion(): number {
  return exec('SELECT COUNT(*) FROM schema_migrations')[0][0] as number
}

/** Maior versão de schema que este bundle sabe criar/migrar. */
export function supportedSchemaVersion(): number {
  return Object.keys(migrationFiles).length
}

export function tableCounts(): Record<string, number> {
  const tables = exec(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations' ORDER BY name",
  ).map((r) => r[0] as string)
  const counts: Record<string, number> = {}
  for (const t of tables) counts[t] = exec(`SELECT COUNT(*) FROM "${t}"`)[0][0] as number
  return counts
}

export type Orm = SqliteRemoteDatabase<typeof schema>

let orm: Orm | null = null

/** Drizzle ORM tipado sobre o banco em memória. */
export function getOrm(): Orm {
  orm ??= drizzle(
    async (sql, params, method) => {
      const rows = exec(sql, params)
      if (method === 'get') return { rows: (rows[0] ?? []) as unknown[] }
      return { rows }
    },
    { schema },
  )
  return orm
}

export { schema }
