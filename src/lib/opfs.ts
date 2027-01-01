/**
 * Armazenamento de snapshots .bgm no OPFS (Origin Private File System).
 *
 * Suporta múltiplos cofres ("gestão de cofres/usuários"): cada cofre tem seu
 * próprio diretório de snapshots sob `boongomoney/<dirName>/`, e um registro em
 * claro (`boongomoney/vaults.json`) lista os cofres existentes para que a tela
 * de bloqueio possa enumerá-los sem decifrar nada.
 *
 * Dentro de cada cofre há rotação GFS:
 *   - auto-*.bgm     últimos 10 salvamentos automáticos
 *   - daily-*.bgm    1 por dia, últimos 30
 *   - monthly-*.bgm  1 por mês, últimos 12
 * Todos os arquivos são criptografados; nada em claro toca o disco — exceto o
 * registro de metadados (nome do perfil/datas), que já constam em claro no
 * cabeçalho .bgm pelo design atual.
 */

import {
  decodeBgm,
  decodeBgmHeader,
  MAX_BGM_FILE_BYTES,
  MAX_BGM_HEADER_BYTES,
  type BgmHeader,
} from './bgm'
import { sha256hex } from './crypto'

const ROOT_DIR = 'boongomoney'
const LEGACY_DIR = 'snapshots'
const REGISTRY_FILE = 'vaults.json'
const ACTIVE_KEY = 'bgm_active_vault'

const LIMITS = { auto: 10, daily: 30, monthly: 12 } as const

export interface SnapshotInfo {
  name: string
  kind: 'auto' | 'daily' | 'monthly'
  size: number
  lastModified: number
  backupSeq: number | null
}

/** Metadados em claro de um cofre (não contém segredos). */
export interface VaultMeta {
  id: string
  dirName: string
  profileName: string
  createdAt: string
  lastSavedAt: string | null
  appVersion: string
}

interface Registry {
  version: 1
  vaults: VaultMeta[]
}

export interface ValidSnapshot {
  snapshot: SnapshotInfo
  bytes: Uint8Array
  header: BgmHeader
}

let registryMutationQueue: Promise<void> = Promise.resolve()
const liveReservations = new Set<string>()

/** Serializa toda operação read-modify-write do índice para não perder atualizações concorrentes. */
function withRegistryMutation<T>(work: () => Promise<T>): Promise<T> {
  const operation = registryMutationQueue.then(work, work)
  registryMutationQueue = operation.then(
    () => undefined,
    () => undefined,
  )
  return operation
}

export function opfsAvailable(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.storage?.getDirectory
}

export function getActiveVaultId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_KEY)
  } catch {
    return null
  }
}

export function setActiveVaultId(id: string | null): void {
  try {
    if (id) localStorage.setItem(ACTIVE_KEY, id)
    else localStorage.removeItem(ACTIVE_KEY)
  } catch {
    /* ignore */
  }
}

async function appRoot(create = false): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory()
  return root.getDirectoryHandle(ROOT_DIR, { create })
}

function assertSafeDirName(dirName: string): void {
  if (dirName === LEGACY_DIR || /^v_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(dirName)) {
    return
  }
  throw new Error('Identificador de diretório de cofre inválido.')
}

function isNotFoundError(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'name' in error && error.name === 'NotFoundError'
}

async function vaultDir(dirName: string, create = false): Promise<FileSystemDirectoryHandle> {
  assertSafeDirName(dirName)
  const app = await appRoot(create)
  return app.getDirectoryHandle(dirName, { create })
}

async function readHeaderFromFile(file: File): Promise<BgmHeader> {
  if (file.size > MAX_BGM_FILE_BYTES) throw new Error('Arquivo .bgm excede o limite de 512 MiB.')
  const fixed = new Uint8Array(await file.slice(0, 8).arrayBuffer())
  if (fixed.byteLength < 8) throw new Error('Arquivo .bgm truncado ou corrompido.')
  const headerLength = new DataView(fixed.buffer, fixed.byteOffset, fixed.byteLength).getUint32(4, true)
  if (headerLength === 0 || headerLength > MAX_BGM_HEADER_BYTES || 8 + headerLength >= file.size) {
    throw new Error('Cabeçalho .bgm ausente, truncado ou excede o limite permitido.')
  }
  const prefix = new Uint8Array(await file.slice(0, 8 + headerLength).arrayBuffer())
  return decodeBgmHeader(prefix)
}

async function snapshotPresence(dirName: string): Promise<'present' | 'absent' | 'unknown'> {
  try {
    const dir = await vaultDir(dirName, false)
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind === 'file' && name.endsWith('.bgm')) return 'present'
    }
    return 'absent'
  } catch (error) {
    return isNotFoundError(error) ? 'absent' : 'unknown'
  }
}

async function writeFile(dir: FileSystemDirectoryHandle, name: string, bytes: Uint8Array): Promise<void> {
  const handle = await dir.getFileHandle(name, { create: true })
  const writable = await handle.createWritable()
  const buffer =
    bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer
  try {
    await writable.write(buffer as ArrayBuffer)
    await writable.close()
  } catch (error) {
    await writable.abort().catch(() => {})
    throw error
  }
}

// ---------------------------------------------------------------------------
// Registro de cofres
// ---------------------------------------------------------------------------

function isVaultMeta(value: unknown): value is VaultMeta {
  if (!value || typeof value !== 'object') return false
  const v = value as Partial<VaultMeta>
  if (
    typeof v.id !== 'string' ||
    typeof v.dirName !== 'string' ||
    typeof v.profileName !== 'string' ||
    typeof v.createdAt !== 'string' ||
    (v.lastSavedAt !== null && typeof v.lastSavedAt !== 'string') ||
    typeof v.appVersion !== 'string'
  ) {
    return false
  }
  return v.dirName === LEGACY_DIR || v.dirName === `v_${v.id}`
}

async function readRegistryFile(): Promise<Registry | null> {
  try {
    const app = await appRoot(false)
    const handle = await app.getFileHandle(REGISTRY_FILE)
    const text = await (await handle.getFile()).text()
    const value = JSON.parse(text) as Partial<Registry>
    if (!value || value.version !== 1 || !Array.isArray(value.vaults) || !value.vaults.every(isVaultMeta)) return null
    const seenIds = new Set<string>()
    const seenDirs = new Set<string>()
    const vaults = value.vaults.filter((v) => {
      if (seenIds.has(v.id) || seenDirs.has(v.dirName)) return false
      seenIds.add(v.id)
      seenDirs.add(v.dirName)
      return true
    })
    return { version: 1, vaults }
  } catch {
    return null
  }
}

async function writeRegistry(reg: Registry): Promise<void> {
  const app = await appRoot(true)
  await writeFile(app, REGISTRY_FILE, new TextEncoder().encode(JSON.stringify(reg, null, 2)))
}

/**
 * O índice é derivado: se sumir ou ficar inválido, reconstrói os cofres a partir do
 * snapshot estrutural e criptograficamente íntegro mais recente de cada diretório.
 */
async function rebuildRegistry(): Promise<Registry> {
  const reg: Registry = { version: 1, vaults: [] }
  let app: FileSystemDirectoryHandle
  try {
    app = await appRoot(false)
  } catch {
    return reg
  }

  for await (const [dirName, handle] of app.entries()) {
    if (handle.kind !== 'directory' || (dirName !== LEGACY_DIR && !dirName.startsWith('v_'))) continue
    try {
      assertSafeDirName(dirName)
      const valid = await readLatestValidSnapshot(dirName)
      if (!valid) continue
      const id = dirName === LEGACY_DIR ? crypto.randomUUID() : dirName.slice(2)
      reg.vaults.push({
        id,
        dirName,
        profileName: valid.header.profile_name,
        createdAt: valid.header.created_at,
        lastSavedAt: valid.header.created_at,
        appVersion: valid.header.app_version,
      })
    } catch {
      // Um cofre danificado não impede a recuperação independente dos demais.
    }
  }

  if (reg.vaults.length > 0) await writeRegistry(reg)
  return reg
}

async function readRegistryRaw(): Promise<Registry> {
  const stored = await readRegistryFile()
  let fallback = stored
  if (stored && stored.vaults.length > 0) {
    let changed = false
    const committed: VaultMeta[] = []
    for (const vault of stored.vaults) {
      if (vault.lastSavedAt !== null || liveReservations.has(vault.id)) {
        committed.push(vault)
        continue
      }

      // Entradas sem snapshot confirmado são reservas de uma criação/importação em andamento.
      // Após uma queda, só as promove se o primeiro snapshot realmente chegou ao OPFS.
      const valid = await readLatestValidSnapshot(vault.dirName)
      if (!valid) {
        // Snapshot corrompido ou erro transitório deve continuar visível para
        // diagnóstico/recuperação; só reservas realmente vazias são descartadas.
        if ((await snapshotPresence(vault.dirName)) !== 'absent') committed.push(vault)
        else changed = true
        continue
      }
      changed = true
      committed.push({
        ...vault,
        profileName: valid.header.profile_name,
        lastSavedAt: valid.header.created_at,
        appVersion: valid.header.app_version,
      })
    }
    if (changed) {
      fallback = { version: 1, vaults: committed }
      await writeRegistry(fallback)
    }
    if (committed.length > 0) return { version: 1, vaults: committed }
  }
  const rebuilt = await rebuildRegistry()
  return rebuilt.vaults.length > 0 ? rebuilt : (fallback ?? { version: 1, vaults: [] })
}

/** Detecta o cofre do layout antigo (boongomoney/snapshots) e o registra uma vez. */
async function migrateLegacy(reg: Registry): Promise<Registry> {
  if (reg.vaults.some((v) => v.dirName === LEGACY_DIR)) return reg
  const valid = await readLatestValidSnapshot(LEGACY_DIR).catch(() => null)
  if (!valid) return reg
  const entry: VaultMeta = {
    id: crypto.randomUUID(),
    dirName: LEGACY_DIR,
    profileName: valid.header.profile_name,
    createdAt: valid.header.created_at,
    lastSavedAt: valid.header.created_at,
    appVersion: valid.header.app_version,
  }
  reg.vaults.push(entry)
  await writeRegistry(reg)
  // adota como ativo se nada estiver selecionado
  if (!getActiveVaultId()) setActiveVaultId(entry.id)
  return reg
}

export async function listVaults(): Promise<VaultMeta[]> {
  if (!opfsAvailable()) return []
  const reg = await withRegistryMutation(async () => migrateLegacy(await readRegistryRaw()))
  return reg.vaults.slice().sort((a, b) => (b.lastSavedAt ?? '').localeCompare(a.lastSavedAt ?? ''))
}

export async function getVault(id: string): Promise<VaultMeta | null> {
  return withRegistryMutation(async () => {
    const reg = await readRegistryRaw()
    return reg.vaults.find((v) => v.id === id) ?? null
  })
}

/** Cria um novo cofre no registro (diretório próprio); não toca nos demais. */
export async function addVault(profileName: string): Promise<VaultMeta> {
  return withRegistryMutation(async () => {
    const reg = await readRegistryRaw()
    const id = crypto.randomUUID()
    const entry: VaultMeta = {
      id,
      dirName: `v_${id}`,
      profileName,
      createdAt: new Date().toISOString(),
      lastSavedAt: null,
      appVersion: '',
    }
    reg.vaults.push(entry)
    await writeRegistry(reg)
    liveReservations.add(id)
    return entry
  })
}

export async function updateVault(id: string, patch: Partial<Omit<VaultMeta, 'id' | 'dirName'>>): Promise<void> {
  await withRegistryMutation(async () => {
    const reg = await readRegistryRaw()
    const v = reg.vaults.find((x) => x.id === id)
    if (!v) return
    Object.assign(v, patch)
    await writeRegistry(reg)
    if (patch.lastSavedAt) liveReservations.delete(id)
  })
}

/** Remove um cofre: apaga seu diretório de snapshots e tira do registro. */
export async function removeVault(id: string): Promise<void> {
  await withRegistryMutation(async () => {
    const reg = await readRegistryRaw()
    const v = reg.vaults.find((x) => x.id === id)
    const dirName = v?.dirName ?? `v_${id}`
    assertSafeDirName(dirName)
    try {
      const app = await appRoot(false)
      await app.removeEntry(dirName, { recursive: true })
    } catch (error) {
      if (!isNotFoundError(error)) throw error
    }
    if (v) {
      reg.vaults = reg.vaults.filter((x) => x.id !== id)
      await writeRegistry(reg)
    }
    liveReservations.delete(id)
    if (getActiveVaultId() === id) setActiveVaultId(null)
  })
}

/** Apaga TODOS os cofres e o registro (ação destrutiva explícita do usuário). */
export async function clearAllVaults(): Promise<void> {
  await withRegistryMutation(async () => {
    const reg = await readRegistryRaw()
    let app: FileSystemDirectoryHandle
    try {
      app = await appRoot(false)
    } catch (error) {
      if (isNotFoundError(error)) {
        liveReservations.clear()
        setActiveVaultId(null)
        return
      }
      throw error
    }

    // Inclui diretórios órfãos válidos, mesmo que o registro tenha sido perdido/corrompido.
    const targets = new Set(reg.vaults.map((vault) => vault.dirName))
    for await (const [name, handle] of app.entries()) {
      if (handle.kind !== 'directory') continue
      try {
        assertSafeDirName(name)
        targets.add(name)
      } catch {
        // Não remove entradas que não pertencem ao layout conhecido do BoongoMoney.
      }
    }

    const failed = new Set<string>()
    const failures: unknown[] = []
    for (const dirName of targets) {
      try {
        await app.removeEntry(dirName, { recursive: true })
      } catch (error) {
        if (!isNotFoundError(error)) {
          failed.add(dirName)
          failures.push(error)
        }
      }
    }

    if (failures.length > 0) {
      // Não esconda cofres cuja remoção falhou; os já removidos saem do índice.
      reg.vaults = reg.vaults.filter((vault) => failed.has(vault.dirName))
      await writeRegistry(reg)
      throw new Error(`Não foi possível apagar ${failures.length} diretório(s) de cofre.`)
    }

    try {
      await app.removeEntry(REGISTRY_FILE)
    } catch (error) {
      if (!isNotFoundError(error)) throw error
    }
    liveReservations.clear()
    setActiveVaultId(null)
  })
}

// ---------------------------------------------------------------------------
// Snapshots por cofre
// ---------------------------------------------------------------------------

export async function listSnapshots(dirName: string): Promise<SnapshotInfo[]> {
  if (!opfsAvailable()) return []
  let dir: FileSystemDirectoryHandle
  try {
    dir = await vaultDir(dirName, false)
  } catch {
    return []
  }
  const out: SnapshotInfo[] = []
  for await (const [name, handle] of dir.entries()) {
    if (handle.kind !== 'file' || !name.endsWith('.bgm')) continue
    const kind = name.split('-')[0] as SnapshotInfo['kind']
    if (kind !== 'auto' && kind !== 'daily' && kind !== 'monthly') continue
    const file = await (handle as FileSystemFileHandle).getFile()
    let backupSeq: number | null = null
    try {
      backupSeq = (await readHeaderFromFile(file)).backup_seq
    } catch {
      // Mantém o arquivo visível para diagnóstico; a abertura validará seu conteúdo.
    }
    out.push({ name, kind, size: file.size, lastModified: file.lastModified, backupSeq })
  }
  // Primeiro fixa uma ordem física total (mtime + nome). Os arquivos sem cabeçalho
  // válido permanecem nesses slots; apenas os slots válidos são preenchidos pela
  // sequência lógica. Isso evita misturar dois critérios num comparador não transitivo.
  const physicalOrder = out.slice().sort(
    (a, b) => b.lastModified - a.lastModified || a.name.localeCompare(b.name),
  )
  const validOrder = out
    .filter((snapshot) => snapshot.backupSeq !== null)
    .sort(
      (a, b) =>
        b.backupSeq! - a.backupSeq! ||
        b.lastModified - a.lastModified ||
        a.name.localeCompare(b.name),
    )
  let validIndex = 0
  return physicalOrder.map((snapshot) =>
    snapshot.backupSeq === null ? snapshot : validOrder[validIndex++],
  )
}

export async function readSnapshot(dirName: string, name: string): Promise<Uint8Array> {
  const dir = await vaultDir(dirName, false)
  const handle = await dir.getFileHandle(name, { create: false })
  const file = await handle.getFile()
  if (file.size > MAX_BGM_FILE_BYTES) throw new Error('Arquivo .bgm excede o limite de 512 MiB.')
  return new Uint8Array(await file.arrayBuffer())
}

/** Snapshot mais recente do cofre (autosaves vêm primeiro por serem os mais novos). */
export async function latestSnapshot(dirName: string): Promise<SnapshotInfo | null> {
  const all = await listSnapshots(dirName)
  return all[0] ?? null
}

/** Valida estrutura e SHA-256, tentando snapshots anteriores quando o mais novo falha. */
export async function readLatestValidSnapshot(dirName: string): Promise<ValidSnapshot | null> {
  for (const snapshot of await listSnapshots(dirName)) {
    try {
      const bytes = await readSnapshot(dirName, snapshot.name)
      const { header, payload } = decodeBgm(bytes)
      if (payload.length === 0 || (await sha256hex(payload)) !== header.payload_hash) continue
      return { snapshot, bytes, header }
    } catch {
      // Preserva o candidato inválido para diagnóstico e tenta o histórico anterior.
    }
  }
  return null
}

/**
 * Grava um snapshot automático e mantém a rotação:
 * o autosave mais novo também vira o daily do dia e o monthly do mês (sobrescrevendo).
 */
export async function saveSnapshot(dirName: string, bytes: Uint8Array): Promise<void> {
  const { header, payload } = decodeBgm(bytes)
  if (payload.length === 0 || (await sha256hex(payload)) !== header.payload_hash) {
    throw new Error('O snapshot gerado não passou na validação de integridade.')
  }
  const dir = await vaultDir(dirName, true)
  const now = new Date()
  const stamp = now.toISOString().replace(/[:.]/g, '-')
  const day = now.toISOString().slice(0, 10)
  const month = now.toISOString().slice(0, 7)
  await writeFile(dir, `auto-${stamp}.bgm`, bytes)
  await writeFile(dir, `daily-${day}.bgm`, bytes)
  await writeFile(dir, `monthly-${month}.bgm`, bytes)
  await prune(dir, dirName)
}

async function prune(dir: FileSystemDirectoryHandle, dirName: string): Promise<void> {
  const all = await listSnapshots(dirName)
  for (const kind of ['auto', 'daily', 'monthly'] as const) {
    // nomes ordenam cronologicamente (timestamp/data no nome) — mais novo por último
    const ofKind = all
      .filter((s) => s.kind === kind)
      .sort((a, b) => (a.backupSeq ?? -1) - (b.backupSeq ?? -1) || a.lastModified - b.lastModified)
    const excess = ofKind.length - LIMITS[kind]
    for (let i = 0; i < excess; i++) {
      await dir.removeEntry(ofKind[i].name)
    }
  }
}
