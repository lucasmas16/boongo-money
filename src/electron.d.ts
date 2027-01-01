export {}

declare global {
  interface BoongoDesktopBackupRequest {
    vaultId: string
    bytes: ArrayBuffer | Uint8Array
  }

  interface BoongoDesktopBackupResult {
    fileName: string
    filePath: string
    size: number
    sha256: string
    payloadSha256: string
    writtenAt: string
    retainedFiles: number
    retainedBytes: number
    retentionOk: boolean
    directorySynced: boolean
  }

  interface BoongoDesktopBackupDeleteResult {
    vaultId: string
    deleted: boolean
    deletedFiles: number
    deletedBytes: number
  }

  interface BoongoDesktopBackupDeleteAllResult {
    deletedVaults: number
    deletedFiles: number
    deletedBytes: number
  }

  interface BoongoDesktopCloseRequest {
    requestId: string
    deadlineAt: number
  }

  interface BoongoDesktopCloseReady {
    requestId: string
    ok: boolean
    error?: string
  }

  type BoongoDesktopCloseCancelledReason = 'timeout' | 'save-error' | 'request-error' | 'dialog-error'

  interface BoongoDesktopCloseCancelled {
    requestId: string
    reason?: BoongoDesktopCloseCancelledReason
  }

  interface BoongoDesktopApi {
    readonly apiVersion: 1
    writeBackup(request: BoongoDesktopBackupRequest): Promise<BoongoDesktopBackupResult>
    deleteVaultBackups(vaultId: string): Promise<BoongoDesktopBackupDeleteResult>
    deleteAllBackups(): Promise<BoongoDesktopBackupDeleteAllResult>
    onCloseRequest(listener: (request: BoongoDesktopCloseRequest) => void): () => void
    onCloseCancelled(listener: (notice: BoongoDesktopCloseCancelled) => void): () => void
    closeReady(response: BoongoDesktopCloseReady): void
  }

  interface Window {
    readonly boongoDesktop?: BoongoDesktopApi
  }
}
