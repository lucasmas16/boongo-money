'use strict'

const { contextBridge, ipcRenderer } = require('electron')

const CHANNELS = Object.freeze({
  backupWrite: 'boongomoney:backup:write',
  backupDeleteVault: 'boongomoney:backup:delete-vault',
  backupDeleteAll: 'boongomoney:backup:delete-all',
  beforeClose: 'boongomoney:before-close',
  closeCancelled: 'boongomoney:close-cancelled',
  closeReady: 'boongomoney:close-ready',
  rendererLog: 'boongomoney:renderer-log',
})

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const CLOSE_CANCELLED_REASONS = new Set(['timeout', 'save-error', 'request-error', 'dialog-error'])

function copyToArrayBuffer(value) {
  if (value instanceof ArrayBuffer) return value.slice(0)
  if (ArrayBuffer.isView(value)) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
  }
  throw new TypeError('bytes deve ser ArrayBuffer ou Uint8Array.')
}

function validateRequestId(value) {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw new TypeError('requestId inválido.')
  return value
}

const api = Object.freeze({
  apiVersion: 1,

  writeBackup(request) {
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      return Promise.reject(new TypeError('Solicitação de backup inválida.'))
    }
    if (typeof request.vaultId !== 'string' || !UUID_RE.test(request.vaultId)) {
      return Promise.reject(new TypeError('vaultId inválido.'))
    }
    let bytes
    try {
      bytes = copyToArrayBuffer(request.bytes)
    } catch (error) {
      return Promise.reject(error)
    }
    return ipcRenderer.invoke(CHANNELS.backupWrite, {
      vaultId: request.vaultId.toLowerCase(),
      bytes,
    })
  },

  deleteVaultBackups(vaultId) {
    if (typeof vaultId !== 'string' || !UUID_RE.test(vaultId)) {
      return Promise.reject(new TypeError('vaultId inválido.'))
    }
    return ipcRenderer.invoke(CHANNELS.backupDeleteVault, {
      vaultId: vaultId.toLowerCase(),
    })
  },

  deleteAllBackups() {
    return ipcRenderer.invoke(CHANNELS.backupDeleteAll)
  },

  onCloseRequest(listener) {
    if (typeof listener !== 'function') throw new TypeError('listener deve ser uma função.')
    const wrapped = (_event, request) => {
      if (!request || typeof request !== 'object' || !UUID_RE.test(request.requestId || '')) return
      try {
        listener({ requestId: request.requestId, deadlineAt: request.deadlineAt })
      } catch (error) {
        ipcRenderer.send(CHANNELS.rendererLog, {
          kind: 'error',
          message: error instanceof Error ? error.message : 'Falha no listener de fechamento.',
        })
      }
    }
    ipcRenderer.on(CHANNELS.beforeClose, wrapped)
    return () => ipcRenderer.removeListener(CHANNELS.beforeClose, wrapped)
  },

  onCloseCancelled(listener) {
    if (typeof listener !== 'function') throw new TypeError('listener deve ser uma função.')
    const wrapped = (_event, notice) => {
      if (!notice || typeof notice !== 'object' || !UUID_RE.test(notice.requestId || '')) return
      const reason = CLOSE_CANCELLED_REASONS.has(notice.reason) ? notice.reason : undefined
      try {
        listener({
          requestId: notice.requestId,
          ...(reason ? { reason } : {}),
        })
      } catch (error) {
        ipcRenderer.send(CHANNELS.rendererLog, {
          kind: 'error',
          message: error instanceof Error ? error.message : 'Falha no listener de cancelamento do fechamento.',
        })
      }
    }
    ipcRenderer.on(CHANNELS.closeCancelled, wrapped)
    return () => ipcRenderer.removeListener(CHANNELS.closeCancelled, wrapped)
  },

  closeReady(response) {
    if (!response || typeof response !== 'object' || Array.isArray(response)) {
      throw new TypeError('Resposta de fechamento inválida.')
    }
    const requestId = validateRequestId(response.requestId)
    if (typeof response.ok !== 'boolean') throw new TypeError('ok deve ser boolean.')
    ipcRenderer.send(CHANNELS.closeReady, {
      requestId,
      ok: response.ok,
      ...(response.ok || typeof response.error !== 'string'
        ? {}
        : { error: response.error.slice(0, 1_000) }),
    })
  },
})

window.addEventListener('error', (event) => {
  ipcRenderer.send(CHANNELS.rendererLog, {
    kind: 'error',
    message: typeof event.message === 'string' ? event.message.slice(0, 1_000) : 'Erro global sem mensagem.',
    source: typeof event.filename === 'string' ? event.filename.slice(0, 2_000) : undefined,
    line: Number.isSafeInteger(event.lineno) ? event.lineno : undefined,
    column: Number.isSafeInteger(event.colno) ? event.colno : undefined,
  })
})

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason
  ipcRenderer.send(CHANNELS.rendererLog, {
    kind: 'unhandledrejection',
    message: reason instanceof Error
      ? reason.message.slice(0, 1_000)
      : typeof reason === 'string'
        ? reason.slice(0, 1_000)
        : 'Promessa rejeitada sem mensagem segura.',
  })
})

contextBridge.exposeInMainWorld('boongoDesktop', api)
