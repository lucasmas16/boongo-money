/**
 * Sessão do cofre: criação, desbloqueio (senha/frase/arquivo), autosave com dirty-flag,
 * dedupe por hash do conteúdo, exportação e bloqueio automático por inatividade.
 *
 * Suporta múltiplos cofres ("gestão de cofres/usuários"): cada cofre vive em seu
 * próprio diretório de snapshots; o cofre ativo é escolhido por id e os segredos
 * pertencem sempre ao cofre desbloqueado no momento.
 *
 * Segredos (chave-mestra, envelopes) ficam em variáveis de módulo — fora do estado React,
 * que pode ser inspecionado por devtools.
 */
import { create } from 'zustand'
import { createKeyEnvelopes, openBgm, sealBgm, WrongSecretError, type BgmHeader } from '../lib/bgm'
import { KDF_DEFAULT, randomBytes, sha256hex, type KdfParams } from '../lib/crypto'
import { generatePhrase } from '../lib/recovery'
import { passwordValid } from '../lib/passwordPolicy'
import {
  addVault,
  clearAllVaults,
  getActiveVaultId,
  getVault,
  listSnapshots,
  listVaults,
  opfsAvailable,
  readLatestValidSnapshot,
  readSnapshot,
  removeVault,
  saveSnapshot,
  setActiveVaultId,
  updateVault,
  type SnapshotInfo,
  type VaultMeta,
} from '../lib/opfs'
import {
  closeDatabase,
  createDatabase,
  exec,
  exportDatabase,
  loadDatabase,
  schemaVersion,
  supportedSchemaVersion,
  UnsupportedDatabaseSchemaError,
} from '../db/database'

export const AUTOSAVE_INTERVAL_MS = 60_000
export const AUTOLOCK_AFTER_MS = 5 * 60_000

// ---- segredos e metadados fora do estado React ----
let masterKey: Uint8Array | null = null
let keyEnvelopes: BgmHeader['keys'] | null = null
let keyKdf: KdfParams = { ...KDF_DEFAULT }
let backupSeq = 0
let parentHash: string | null = null
let lastDbHash: string | null = null
let autosaveTimer: ReturnType<typeof setInterval> | null = null
let lastActivity = Date.now()
let changeRevision = 0
let savePromise: Promise<boolean> | null = null
let sessionEpoch = 0
let transitionInProgress = false
let closeRequestInProgress = false
/** Diretório de snapshots do cofre ativo (definido ao selecionar/criar/desbloquear). */
let activeDirName: string | null = null

function getDeviceId(): string {
  let id = localStorage.getItem('bgm_device_id')
  if (!id) {
    id = crypto.randomUUID()
    localStorage.setItem('bgm_device_id', id)
  }
  return id
}

function wipeSecrets(): void {
  sessionEpoch += 1
  masterKey?.fill(0)
  masterKey = null
  keyEnvelopes = null
  keyKdf = { ...KDF_DEFAULT }
  backupSeq = 0
  parentHash = null
  lastDbHash = null
  changeRevision = 0
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Falha desconhecida ao salvar o cofre.'
}

class UnsupportedSchemaError extends Error {}
class SessionChangedError extends Error {
  constructor() {
    super('A operação foi cancelada porque o cofre ativo mudou.')
  }
}

function assertSessionEpoch(expected: number): void {
  if (sessionEpoch !== expected) throw new SessionChangedError()
}

function beginSessionTransition(): number {
  if (transitionInProgress) throw new Error('Já existe uma operação de cofre em andamento.')
  transitionInProgress = true
  return ++sessionEpoch
}

function endSessionTransition(): void {
  transitionInProgress = false
}

function assertSupportedSchema(header: BgmHeader): void {
  const supported = supportedSchemaVersion()
  if (header.schema_version > supported) {
    throw new UnsupportedSchemaError(
      `Este cofre usa uma versão de dados mais nova (${header.schema_version}) que este aplicativo suporta (${supported}). Atualize o BoongoMoney para abri-lo com segurança.`,
    )
  }
}

export interface VaultInfo {
  profileName: string
  lastSnapshotAt: string | null
  appVersion: string
}

interface SessionState {
  status: 'boot' | 'no-vault' | 'locked' | 'unlocked'
  vaults: VaultMeta[]
  activeVaultId: string | null
  vaultInfo: VaultInfo | null
  profileName: string
  dirty: boolean
  saving: boolean
  saveError: string | null
  recoveryNotice: string | null
  lastSavedAt: Date | null
  snapshots: SnapshotInfo[]
  opfsOk: boolean
  /** Sinaliza ao App para abrir a tela de criação mesmo havendo cofres. */
  pendingCreate: boolean
  /** Frase de recuperação recém-gerada, aguardando confirmação de guarda pelo usuário. */
  pendingPhrase: string | null

  boot: () => Promise<void>
  ackPhrase: () => void
  refreshVaults: () => Promise<void>
  selectVault: (id: string) => Promise<void>
  switchVault: (id: string) => Promise<void>
  beginCreateVault: () => Promise<void>
  cancelCreate: () => void
  createVault: (name: string, password: string) => Promise<string>
  unlock: (
    secret: { password: string } | { phrase: string },
    fileBytes?: Uint8Array,
    replacementPassword?: string,
  ) => Promise<void>
  markDirty: () => void
  saveNow: (force?: boolean) => Promise<boolean>
  flush: (force?: boolean) => Promise<void>
  exportToFile: () => Promise<void>
  lock: () => Promise<void>
  destroyVault: () => Promise<void>
  deleteVault: (id: string) => Promise<void>
  wipeAll: () => Promise<void>
  touch: () => void
  refreshSnapshots: () => Promise<void>
}

/** Lê o cabeçalho do snapshot mais recente de um cofre (sem decifrar o payload). */
async function readVaultInfo(dirName: string): Promise<VaultInfo | null> {
  const valid = await readLatestValidSnapshot(dirName)
  if (!valid) return null
  const { header } = valid
  return { profileName: header.profile_name, lastSnapshotAt: header.created_at, appVersion: header.app_version }
}

export const useSession = create<SessionState>((set, get) => ({
  status: 'boot',
  vaults: [],
  activeVaultId: null,
  vaultInfo: null,
  profileName: '',
  dirty: false,
  saving: false,
  saveError: null,
  recoveryNotice: null,
  lastSavedAt: null,
  snapshots: [],
  opfsOk: opfsAvailable(),
  pendingCreate: false,
  pendingPhrase: null,

  ackPhrase: () => set({ pendingPhrase: null }),

  refreshVaults: async () => {
    const operationEpoch = sessionEpoch
    const vaults = await listVaults()
    if (sessionEpoch === operationEpoch) set({ vaults })
  },

  boot: async () => {
    const operationEpoch = ++sessionEpoch
    if (!opfsAvailable()) {
      set({ status: 'no-vault', opfsOk: false, saving: false, saveError: null, recoveryNotice: null })
      return
    }
    const vaults = await listVaults()
    if (sessionEpoch !== operationEpoch) return
    set({ vaults })
    if (vaults.length === 0) {
      set({ status: 'no-vault', activeVaultId: null, vaultInfo: null, dirty: false, saving: false, saveError: null, recoveryNotice: null })
      activeDirName = null
      return
    }
    // escolhe o cofre ativo: o salvo em localStorage (se existir) ou o mais recente
    const savedId = getActiveVaultId()
    const active = vaults.find((v) => v.id === savedId) ?? vaults[0]
    const info = await readVaultInfo(active.dirName)
    if (sessionEpoch !== operationEpoch) return
    // mantém o nome do perfil no registro sincronizado com o cabeçalho
    if (info && info.profileName && info.profileName !== active.profileName) {
      await updateVault(active.id, { profileName: info.profileName, appVersion: info.appVersion })
      if (sessionEpoch !== operationEpoch) return
    }
    setActiveVaultId(active.id)
    activeDirName = active.dirName
    set({
      status: 'locked',
      activeVaultId: active.id,
      dirty: false,
      saving: false,
      saveError: null,
      recoveryNotice: null,
      vaultInfo: info ?? { profileName: active.profileName, lastSnapshotAt: active.lastSavedAt, appVersion: active.appVersion },
    })
  },

  /** Apenas troca qual cofre está selecionado na tela de bloqueio (sem desbloquear). */
  selectVault: async (id) => {
    if (transitionInProgress) throw new Error('Aguarde a operação de cofre em andamento.')
    if (get().status === 'unlocked') throw new Error('Bloqueie ou troque o cofre antes de selecioná-lo.')
    const operationEpoch = ++sessionEpoch
    const v = await getVault(id)
    assertSessionEpoch(operationEpoch)
    if (!v) return
    const info = await readVaultInfo(v.dirName)
    assertSessionEpoch(operationEpoch)
    setActiveVaultId(id)
    activeDirName = v.dirName
    set({
      status: 'locked',
      activeVaultId: id,
      pendingCreate: false,
      dirty: false,
      saving: false,
      saveError: null,
      recoveryNotice: null,
      vaultInfo: info ?? { profileName: v.profileName, lastSnapshotAt: v.lastSavedAt, appVersion: v.appVersion },
    })
  },

  /** Bloqueia o cofre atual (salvando se preciso) e seleciona outro para desbloquear. */
  switchVault: async (id) => {
    if (get().status === 'unlocked') {
      await get().flush()
      wipeSecrets()
      closeDatabase()
    }
    set({ status: 'boot', profileName: '', dirty: false, saving: false, saveError: null })
    await get().selectVault(id)
  },

  /** Bloqueia o cofre atual e abre o fluxo de criação de um novo cofre. */
  beginCreateVault: async () => {
    const operationEpoch = beginSessionTransition()
    try {
      if (get().status === 'unlocked') {
        await get().flush()
        assertSessionEpoch(operationEpoch)
        wipeSecrets()
        closeDatabase()
      }
      // status sai de 'unlocked' para o App desmontar o AppShell (banco fechado) e mostrar a criação
      set({ status: 'boot', pendingCreate: true, profileName: '', dirty: false, saving: false, saveError: null })
    } finally {
      endSessionTransition()
    }
  },

  cancelCreate: () => {
    set({ pendingCreate: false })
    void get().boot()
  },

  createVault: async (name, password) => {
    if (!passwordValid(password)) throw new Error('A senha não atende à política de segurança do BoongoMoney.')
    const operationEpoch = beginSessionTransition()
    let entry: VaultMeta | null = null
    try {
      entry = await addVault(name)
      assertSessionEpoch(operationEpoch)
      setActiveVaultId(entry.id)
      activeDirName = entry.dirName
      masterKey = randomBytes(32)
      keyKdf = { ...KDF_DEFAULT }
      const phrase = generatePhrase()
      keyEnvelopes = await createKeyEnvelopes(masterKey, password, phrase)
      assertSessionEpoch(operationEpoch)
      backupSeq = 0
      parentHash = null
      lastDbHash = null
      changeRevision = 0
      await createDatabase()
      assertSessionEpoch(operationEpoch)
      const now = new Date().toISOString()
      exec('INSERT INTO profile (id, nome, moeda, created_at) VALUES (?, ?, ?, ?)', [
        crypto.randomUUID(),
        name,
        'BRL',
        now,
      ])
      exec('INSERT INTO app_meta (key, value) VALUES (?, ?), (?, ?)', ['created_at', now, 'device_id', getDeviceId()])
      set({
        status: 'boot',
        activeVaultId: entry.id,
        profileName: name,
        dirty: true,
        saving: false,
        saveError: null,
        recoveryNotice: null,
        pendingCreate: true,
        pendingPhrase: null,
      })
      await get().saveNow(true)
      assertSessionEpoch(operationEpoch)
      set({ status: 'unlocked', dirty: false, pendingCreate: false, pendingPhrase: phrase })
      await Promise.allSettled([get().refreshVaults(), get().refreshSnapshots()])
      return phrase
    } catch (error) {
      wipeSecrets()
      closeDatabase()
      let cleanupError: unknown = null
      if (entry) {
        try {
          await removeVault(entry.id)
        } catch (failure) {
          cleanupError = failure
        }
      }
      setActiveVaultId(null)
      activeDirName = null
      set({
        status: 'boot',
        activeVaultId: null,
        profileName: '',
        dirty: false,
        saving: false,
        saveError: null,
        recoveryNotice: null,
        pendingCreate: true,
      })
      if (cleanupError) {
        throw new Error(`${errorMessage(error)} A limpeza do cofre incompleto também falhou: ${errorMessage(cleanupError)}`, {
          cause: error,
        })
      }
      throw error
    } finally {
      endSessionTransition()
    }
  },

  unlock: async (secret, fileBytes, replacementPassword) => {
    if ('phrase' in secret && (!replacementPassword || !passwordValid(replacementPassword))) {
      throw new Error('Defina uma nova senha que atenda à política de segurança para concluir a recuperação.')
    }
    const operationEpoch = beginSessionTransition()
    const selectedDir = activeDirName
    const previousVaultId = get().activeVaultId
    const previousVaultInfo = get().vaultInfo
    let opened: Awaited<ReturnType<typeof openBgm>> | null = null
    let installed = false
    let recoveredFromOlderSnapshot = false
    let importedEntry: VaultMeta | null = null

    try {
      if (fileBytes) {
        opened = await openBgm(fileBytes, secret)
        assertSessionEpoch(operationEpoch)
        try {
          assertSupportedSchema(opened.header)
          await loadDatabase(opened.dbBytes)
          assertSessionEpoch(operationEpoch)
        } catch (error) {
          opened.masterKey.fill(0)
          closeDatabase()
          throw error
        }
      } else {
        if (!selectedDir) throw new Error('Nenhum cofre selecionado.')
        let lastFailure: unknown = null
        const snapshots = await listSnapshots(selectedDir)
        assertSessionEpoch(operationEpoch)
        for (let snapshotIndex = 0; snapshotIndex < snapshots.length; snapshotIndex += 1) {
          const snapshot = snapshots[snapshotIndex]
          try {
            const candidate = await readSnapshot(selectedDir, snapshot.name)
            const candidateOpened = await openBgm(candidate, secret)
            try {
              assertSupportedSchema(candidateOpened.header)
              await loadDatabase(candidateOpened.dbBytes)
              assertSessionEpoch(operationEpoch)
              opened = candidateOpened
              recoveredFromOlderSnapshot = snapshotIndex > 0
              break
            } catch (error) {
              candidateOpened.masterKey.fill(0)
              closeDatabase()
              if (error instanceof UnsupportedSchemaError || error instanceof UnsupportedDatabaseSchemaError) throw error
              lastFailure = error
            }
          } catch (error) {
            // Senha/frase incorreta não autoriza abrir silenciosamente uma versão antiga.
            if (
              error instanceof WrongSecretError ||
              error instanceof UnsupportedSchemaError ||
              error instanceof UnsupportedDatabaseSchemaError
            ) {
              throw error
            }
            lastFailure = error
          }
        }
        if (!opened) {
          throw new Error(
            `Nenhum snapshot local restaurável foi encontrado.${lastFailure ? ` ${errorMessage(lastFailure)}` : ''}`,
          )
        }
      }

      const { header, masterKey: mk, dbBytes } = opened
      let nextEnvelopes = header.keys
      const passwordChanged = 'phrase' in secret && !!replacementPassword
      if (passwordChanged) {
        const phraseEnvelope = header.keys.phrase
        if (!phraseEnvelope) throw new WrongSecretError()
        nextEnvelopes = await createKeyEnvelopes(mk, replacementPassword, null, header.kdf)
        nextEnvelopes.phrase = phraseEnvelope
        assertSessionEpoch(operationEpoch)
      }

      // Uma importação externa nunca reutiliza o diretório atualmente selecionado.
      if (fileBytes) {
        try {
          importedEntry = await addVault(header.profile_name)
          assertSessionEpoch(operationEpoch)
          setActiveVaultId(importedEntry.id)
          activeDirName = importedEntry.dirName
          set({ activeVaultId: importedEntry.id })
        } catch (error) {
          mk.fill(0)
          closeDatabase()
          if (importedEntry) {
            try {
              await removeVault(importedEntry.id)
            } catch (cleanupError) {
              throw new Error(
                `${errorMessage(error)} A limpeza da importação reservada também falhou: ${errorMessage(cleanupError)}`,
                { cause: cleanupError },
              )
            }
          }
          throw error
        }
      }

      const migrated = schemaVersion() > header.schema_version
      const mustPersistRecovery = migrated || recoveredFromOlderSnapshot || passwordChanged
      const mustSaveBeforePublish = !!fileBytes || recoveredFromOlderSnapshot || passwordChanged
      const openedDbHash = fileBytes || mustPersistRecovery ? null : await sha256hex(dbBytes)
      assertSessionEpoch(operationEpoch)

      // Só instala o material secreto global após todas as etapas assíncronas
      // anteriores terem concluído e a transição ainda ser a mesma.
      masterKey = mk
      keyEnvelopes = nextEnvelopes
      keyKdf = { ...header.kdf }
      backupSeq = header.backup_seq
      parentHash = header.payload_hash
      lastDbHash = openedDbHash
      changeRevision = mustPersistRecovery ? 1 : 0
      lastActivity = Date.now()
      set({
        status: mustSaveBeforePublish ? 'boot' : 'unlocked',
        profileName: header.profile_name,
        dirty: mustPersistRecovery,
        saving: false,
        saveError: null,
        recoveryNotice: null,
        lastSavedAt: fileBytes ? null : new Date(header.created_at),
      })
      installed = true

      if (fileBytes) {
        try {
          const saved = await get().saveNow(true)
          if (!saved) throw new Error('A importação não foi confirmada no armazenamento local.')
        } catch (error) {
          wipeSecrets()
          closeDatabase()
          let cleanupError: unknown = null
          try {
            await removeVault(importedEntry!.id)
          } catch (failure) {
            cleanupError = failure
          }
          setActiveVaultId(previousVaultId)
          activeDirName = selectedDir
          set({
            status: previousVaultId ? 'locked' : 'no-vault',
            activeVaultId: previousVaultId,
            vaultInfo: previousVaultInfo,
            profileName: '',
            dirty: false,
            saving: false,
            saveError: null,
            recoveryNotice: null,
          })
          if (cleanupError) {
            throw new Error(
              `${errorMessage(error)} A limpeza da importação incompleta também falhou: ${errorMessage(cleanupError)}`,
              { cause: error },
            )
          }
          throw error
        }
      } else if (recoveredFromOlderSnapshot || passwordChanged) {
        try {
          const saved = await get().saveNow(true)
          if (!saved) throw new Error('A nova versão do cofre não foi confirmada no armazenamento.')
        } catch (error) {
          if (passwordChanged) {
            wipeSecrets()
            closeDatabase()
            installed = false
            set({
              status: 'locked',
              profileName: '',
              dirty: false,
              saving: false,
              saveError: null,
              recoveryNotice: null,
            })
          } else {
            set({ status: 'unlocked' })
          }
          throw error
        }
      }

      if (mustSaveBeforePublish) {
        set({
          status: 'unlocked',
          recoveryNotice: recoveredFromOlderSnapshot
            ? 'O snapshot mais recente estava corrompido. Uma versão íntegra anterior foi recuperada e salva como nova cópia.'
            : null,
        })
      }
      await Promise.allSettled([get().refreshVaults(), get().refreshSnapshots()])
    } catch (error) {
      if (!installed) {
        opened?.masterKey.fill(0)
        wipeSecrets()
        closeDatabase()
      }
      throw error
    } finally {
      endSessionTransition()
    }
  },

  markDirty: () => {
    if (get().status === 'unlocked') {
      changeRevision += 1
      set({ dirty: true })
    }
  },

  saveNow: async (force = false) => {
    if (savePromise) {
      const pending = savePromise
      const previousResult = await pending
      if (savePromise === pending) savePromise = null
      if (force || get().dirty) return get().saveNow(force)
      return previousResult
    }

    const operation = (async (): Promise<boolean> => {
      const { status, profileName, activeVaultId, dirty, pendingCreate } = get()
      const canSave = status === 'unlocked' || (status === 'boot' && (pendingCreate || transitionInProgress))
      if (!canSave || (!force && !dirty) || !masterKey || !keyEnvelopes || !activeDirName) return false

      const sessionAtStart = sessionEpoch
      const revisionAtStart = changeRevision
      const keyAtStart = masterKey
      const envelopesAtStart = keyEnvelopes
      const kdfAtStart = { ...keyKdf }
      const backupSeqAtStart = backupSeq
      const parentHashAtStart = parentHash
      const lastDbHashAtStart = lastDbHash
      const dirAtStart = activeDirName
      set({ saving: true, saveError: null })
      try {
        const dbBytes = exportDatabase()
        const dbHash = await sha256hex(dbBytes)
        assertSessionEpoch(sessionAtStart)
        if (!force && dbHash === lastDbHashAtStart) {
          set({ dirty: changeRevision !== revisionAtStart, saveError: null })
          return false
        }
        const { header, bytes } = await sealBgm(
          keyAtStart,
          envelopesAtStart,
          dbBytes,
          {
            schemaVersion: schemaVersion(),
            profileName,
            deviceId: getDeviceId(),
            backupSeq: backupSeqAtStart + 1,
            parentHash: parentHashAtStart,
          },
          kdfAtStart,
        )
        await saveSnapshot(dirAtStart, bytes)

        if (activeVaultId) {
          await updateVault(activeVaultId, {
            profileName,
            lastSavedAt: header.created_at,
            appVersion: header.app_version,
          })
        }
        assertSessionEpoch(sessionAtStart)
        // Só confirma a linhagem em memória depois que snapshot e índice foram persistidos.
        backupSeq = header.backup_seq
        parentHash = header.payload_hash
        lastDbHash = dbHash
        set({
          dirty: changeRevision !== revisionAtStart,
          lastSavedAt: new Date(header.created_at),
          saveError: null,
        })
        await get().refreshSnapshots()
        return true
      } catch (error) {
        if (sessionEpoch === sessionAtStart) set({ dirty: true, saveError: errorMessage(error) })
        throw error
      } finally {
        if (sessionEpoch === sessionAtStart) set({ saving: false })
      }
    })()

    savePromise = operation
    try {
      return await operation
    } finally {
      if (savePromise === operation) savePromise = null
    }
  },

  flush: async (force = false) => {
    if (savePromise) await savePromise
    let mustForce = force
    while (get().status === 'unlocked' && (mustForce || get().dirty)) {
      await get().saveNow(mustForce)
      mustForce = false
    }
    if (get().status === 'unlocked' && get().dirty) {
      throw new Error(get().saveError ?? 'Existem alterações que ainda não foram salvas.')
    }
  },

  exportToFile: async () => {
    if (!masterKey || !keyEnvelopes) throw new Error('Cofre não está desbloqueado.')
    await get().flush()
    const dbBytes = exportDatabase()
    const { bytes } = await sealBgm(
      masterKey,
      keyEnvelopes,
      dbBytes,
      {
        schemaVersion: schemaVersion(),
        profileName: get().profileName,
        deviceId: getDeviceId(),
        backupSeq: backupSeq + 1,
        parentHash,
      },
      keyKdf,
    )
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/octet-stream' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `boongomoney-${new Date().toISOString().slice(0, 10)}.bgm`
    a.click()
    URL.revokeObjectURL(url)
  },

  lock: async () => {
    await get().flush()
    wipeSecrets()
    closeDatabase()
    set({ status: 'boot', profileName: '', dirty: false, saving: false, saveError: null })
    await get().boot()
  },

  /** Apaga o cofre ATIVO (diretório + registro) e seus dados. */
  destroyVault: async () => {
    const id = get().activeVaultId
    if (savePromise) await savePromise.catch(() => false)
    const previousStatus = get().status
    let deletionCommitted = false
    beginSessionTransition()
    set({ status: 'boot' })
    try {
      if (id) {
        await window.boongoDesktop?.deleteVaultBackups(id)
        await removeVault(id)
      }
      wipeSecrets()
      closeDatabase()
      deletionCommitted = true
      activeDirName = null
      set({
        status: 'boot',
        vaultInfo: null,
        profileName: '',
        dirty: false,
        saving: false,
        saveError: null,
        recoveryNotice: null,
        snapshots: [],
        activeVaultId: null,
      })
      await get().boot()
    } catch (error) {
      set({ status: deletionCommitted ? 'boot' : previousStatus })
      throw error
    } finally {
      endSessionTransition()
    }
  },

  /** Apaga um cofre pelo id. Se for o ativo, comporta-se como destroyVault. */
  deleteVault: async (id) => {
    if (id === get().activeVaultId && get().status === 'unlocked') {
      await get().destroyVault()
      return
    }
    beginSessionTransition()
    try {
      await window.boongoDesktop?.deleteVaultBackups(id)
      await removeVault(id)
      await get().refreshVaults()
      // se apagou o ativo (estando bloqueado), re-boota para escolher outro
      if (id === get().activeVaultId) {
        activeDirName = null
        set({ status: 'boot', activeVaultId: null, vaultInfo: null, recoveryNotice: null })
        await get().boot()
      }
    } finally {
      endSessionTransition()
    }
  },

  /** Apaga TODOS os cofres e dados locais. */
  wipeAll: async () => {
    if (savePromise) await savePromise.catch(() => false)
    const previousStatus = get().status
    beginSessionTransition()
    set({ status: 'boot' })
    try {
      await window.boongoDesktop?.deleteAllBackups()
      await clearAllVaults()
      wipeSecrets()
      closeDatabase()
      activeDirName = null
      set({
        status: 'no-vault',
        vaults: [],
        activeVaultId: null,
        vaultInfo: null,
        profileName: '',
        dirty: false,
        saving: false,
        saveError: null,
        recoveryNotice: null,
        snapshots: [],
        pendingCreate: false,
      })
    } catch (error) {
      set({ status: previousStatus })
      throw error
    } finally {
      endSessionTransition()
    }
  },

  touch: () => {
    lastActivity = Date.now()
  },

  refreshSnapshots: async () => {
    const operationEpoch = sessionEpoch
    const dirName = activeDirName
    const snapshots = dirName ? await listSnapshots(dirName) : []
    if (sessionEpoch === operationEpoch) set({ snapshots })
  },
}))

async function backupAllVaultsForDesktop(): Promise<void> {
  const desktop = window.boongoDesktop
  if (!desktop) return

  const failures: string[] = []
  for (const vault of await listVaults()) {
    try {
      const valid = await readLatestValidSnapshot(vault.dirName)
      if (!valid) throw new Error('nenhum snapshot íntegro encontrado')
      await desktop.writeBackup({ vaultId: vault.id, bytes: valid.bytes })
    } catch (error) {
      failures.push(`${vault.profileName || vault.id}: ${errorMessage(error)}`)
    }
  }

  if (failures.length > 0) {
    throw new Error(`Falha no backup físico de ${failures.length} cofre(s): ${failures.join(' | ')}`)
  }
}

/** Liga autosave (60s), auto-lock por inatividade e aviso ao fechar com alterações pendentes. */
export function startSessionDaemons(): () => void {
  const session = () => useSession.getState()
  let frozenCloseRequestId: string | null = null
  const cancelledCloseRequestIds = new Set<string>()

  autosaveTimer = setInterval(() => {
    const s = session()
    if (s.status !== 'unlocked') return
    if (Date.now() - lastActivity > AUTOLOCK_AFTER_MS) {
      void s.lock().catch(() => {})
      return
    }
    if (s.dirty) void s.saveNow().catch(() => {})
  }, AUTOSAVE_INTERVAL_MS)

  const onActivity = () => session().touch()
  const activityEvents = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const
  for (const ev of activityEvents) window.addEventListener(ev, onActivity, { passive: true })

  const onBeforeUnload = (e: BeforeUnloadEvent) => {
    const s = session()
    if (s.status === 'unlocked' && s.dirty) {
      void s.saveNow().catch(() => {}) // melhor esforço — pode não concluir antes do unload
      e.preventDefault()
    }
  }
  window.addEventListener('beforeunload', onBeforeUnload)

  const removeDesktopCloseListener = window.boongoDesktop?.onCloseRequest(({ requestId }) => {
    void (async () => {
      if (closeRequestInProgress) {
        window.boongoDesktop?.closeReady({ requestId, ok: false, error: 'Já existe um fechamento seguro em andamento.' })
        return
      }
      if (transitionInProgress) {
        window.boongoDesktop?.closeReady({ requestId, ok: false, error: 'Há uma operação de cofre em andamento.' })
        return
      }
      closeRequestInProgress = true
      const wasUnlocked = session().status === 'unlocked'
      try {
        await session().flush(true)
        if (cancelledCloseRequestIds.has(requestId)) return
        // Desmonta a UI depois do flush para impedir novas mutações durante a cópia física.
        if (wasUnlocked) {
          frozenCloseRequestId = requestId
          useSession.setState({ status: 'boot' })
        }
        const frozenRevision = changeRevision
        await backupAllVaultsForDesktop()
        if (cancelledCloseRequestIds.has(requestId)) return
        if (changeRevision !== frozenRevision || session().dirty) {
          throw new Error('Os dados mudaram durante o fechamento seguro.')
        }
        window.boongoDesktop?.closeReady({ requestId, ok: true })
      } catch (error) {
        if (cancelledCloseRequestIds.has(requestId)) return
        if (wasUnlocked && session().status === 'boot') useSession.setState({ status: 'unlocked' })
        if (frozenCloseRequestId === requestId) frozenCloseRequestId = null
        window.boongoDesktop?.closeReady({ requestId, ok: false, error: errorMessage(error) })
      } finally {
        closeRequestInProgress = false
        cancelledCloseRequestIds.delete(requestId)
      }
    })()
  })

  const removeDesktopCloseCancelledListener = window.boongoDesktop?.onCloseCancelled(({ requestId }) => {
    cancelledCloseRequestIds.add(requestId)
    if (frozenCloseRequestId !== requestId) return
    frozenCloseRequestId = null
    if (session().status === 'boot') useSession.setState({ status: 'unlocked' })
  })

  return () => {
    if (autosaveTimer) clearInterval(autosaveTimer)
    for (const ev of activityEvents) window.removeEventListener(ev, onActivity)
    window.removeEventListener('beforeunload', onBeforeUnload)
    removeDesktopCloseListener?.()
    removeDesktopCloseCancelledListener?.()
  }
}
