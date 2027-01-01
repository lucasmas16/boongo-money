'use strict'

/**
 * Processo principal do Electron para o BoongoMoney.
 *
 * A origem HTTP local permanece fixa porque o OPFS pertence à origem. O processo
 * principal, porém, nunca confia em outro servidor que já esteja usando a porta:
 * falhar ao abrir a porta é fatal e nenhuma janela é criada nesse caso.
 */
const { app, BrowserWindow, dialog, ipcMain, Menu, powerMonitor, shell } = require('electron')
const { createHash, randomUUID, timingSafeEqual } = require('node:crypto')
const fs = require('node:fs')
const fsp = fs.promises
const http = require('node:http')
const path = require('node:path')
const { TextDecoder } = require('node:util')

const DIST = path.resolve(__dirname, '..', 'dist')
const PRELOAD = path.join(__dirname, 'preload.cjs')
const HOST = '127.0.0.1'
const PORT = 47823
const APP_ORIGIN = `http://${HOST}:${PORT}`
const APP_URL = `${APP_ORIGIN}/`
const EXPECTED_HOST_HEADER = `${HOST}:${PORT}`

const CHANNELS = Object.freeze({
  backupWrite: 'boongomoney:backup:write',
  backupDeleteVault: 'boongomoney:backup:delete-vault',
  backupDeleteAll: 'boongomoney:backup:delete-all',
  beforeClose: 'boongomoney:before-close',
  closeCancelled: 'boongomoney:close-cancelled',
  closeReady: 'boongomoney:close-ready',
  rendererLog: 'boongomoney:renderer-log',
})

const CLOSE_TIMEOUT_MS = 15_000
const MAX_URL_LENGTH = 4_096
const MAX_BGM_HEADER_BYTES = 1024 * 1024
const MAX_BACKUP_INPUT_BYTES = 1024 * 1024 * 1024
const MAX_BACKUP_FILES = 50
const MAX_BACKUP_TOTAL_BYTES = 500 * 1024 * 1024
const STALE_TEMP_AFTER_MS = 24 * 60 * 60 * 1000
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SHA256_RE = /^[0-9a-f]{64}$/
const LOG_MAX_BYTES = 1024 * 1024
const LOG_ARCHIVES = 4
const RENDERER_LOG_LIMIT_PER_MINUTE = 60

const MIME = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
})

const COMMON_HEADERS = Object.freeze({
  'Cache-Control': 'no-cache',
  'Content-Security-Policy': "default-src 'self'; base-uri 'none'; connect-src 'self'; font-src 'self' data:; form-action 'none'; frame-ancestors 'none'; frame-src 'none'; img-src 'self' data: blob:; media-src 'none'; object-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
})

let mainWindow = null
let windowCreationPromise = null
let localServer = null
let serverPromise = null
let distRealPath = null
let startupFailed = false
let logFilePath = null
let logQueue = Promise.resolve()
let knownSensitivePaths = []
let fatalExitScheduled = false
let quitRequested = false
let quitReady = false

let physicalBackupQueue = Promise.resolve()
const pendingCloseRequests = new Map()
const closeAllowedWindowIds = new Set()
const rendererLogWindows = new Map()
const utf8 = new TextDecoder('utf-8', { fatal: true })

class PublicIpcError extends Error {
  constructor(message) {
    super(message)
    this.name = 'PublicIpcError'
  }
}

class HttpStatusError extends Error {
  constructor(statusCode, message) {
    super(message)
    this.statusCode = statusCode
  }
}

function truncate(value, maxLength = 2_000) {
  const text = String(value ?? '')
  return text.length <= maxLength ? text : `${text.slice(0, maxLength)}…`
}

function redactKnownPaths(text) {
  let redacted = text
  for (const item of knownSensitivePaths) {
    if (!item.value) continue
    redacted = redacted.split(item.value).join(item.label)
    if (process.platform === 'win32') {
      redacted = redacted.toLowerCase().includes(item.value.toLowerCase())
        ? redacted.replace(new RegExp(escapeRegExp(item.value), 'gi'), item.label)
        : redacted
    }
  }
  return redacted
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function sanitizeText(value, maxLength = 2_000) {
  let text = truncate(value, maxLength)
  text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
  text = text.replace(/[\r\n\t]+/g, ' ')
  text = text.replace(/\b(Bearer)\s+[^\s]+/gi, '$1 [REDACTED]')
  text = text.replace(/\b(password|senha|passphrase|frase|token|secret|segredo|chave)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')

  if (/^https?:\/\//i.test(text)) {
    try {
      const parsed = new URL(text)
      text = `${parsed.protocol}//${parsed.host}${parsed.pathname}`
    } catch {
      // Mantém a forma já limitada e sem caracteres de controle.
    }
  }

  return redactKnownPaths(text)
}

function isSensitiveField(key) {
  const normalized = String(key ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
  return [
    'authorization',
    'buffer',
    'bytes',
    'cookie',
    'data',
    'masterkey',
    'nonce',
    'passphrase',
    'password',
    'payload',
    'phrase',
    'secret',
    'token',
    'wrappedkey',
  ].includes(normalized)
}

function sanitizeLogValue(value, key = '', depth = 0, seen = new WeakSet()) {
  if (isSensitiveField(key)) return '[REDACTED]'
  if (value == null || typeof value === 'boolean' || typeof value === 'number') return value
  if (typeof value === 'string') return sanitizeText(value)
  if (typeof value === 'bigint') return value.toString()
  if (Buffer.isBuffer(value)) return `[binary:${value.byteLength}]`
  if (value instanceof ArrayBuffer) return `[binary:${value.byteLength}]`
  if (ArrayBuffer.isView(value)) return `[binary:${value.byteLength}]`
  if (depth >= 4) return '[max-depth]'

  if (value instanceof Error) {
    return {
      name: sanitizeText(value.name, 100),
      code: typeof value.code === 'string' ? sanitizeText(value.code, 100) : undefined,
      message: sanitizeText(value.message),
      stack: value.stack ? sanitizeText(value.stack, 4_000) : undefined,
    }
  }

  if (typeof value !== 'object') return sanitizeText(value)
  if (seen.has(value)) return '[circular]'
  seen.add(value)

  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => sanitizeLogValue(item, '', depth + 1, seen))
  }

  const output = {}
  for (const [entryKey, entryValue] of Object.entries(value).slice(0, 40)) {
    output[sanitizeText(entryKey, 100)] = sanitizeLogValue(entryValue, entryKey, depth + 1, seen)
  }
  return output
}

async function rotateLogIfNeeded(incomingBytes) {
  if (!logFilePath) return
  let currentSize = 0
  try {
    currentSize = (await fsp.stat(logFilePath)).size
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  if (currentSize + incomingBytes <= LOG_MAX_BYTES) return

  const oldest = `${logFilePath}.${LOG_ARCHIVES}`
  await fsp.unlink(oldest).catch((error) => {
    if (error?.code !== 'ENOENT') throw error
  })
  for (let index = LOG_ARCHIVES - 1; index >= 1; index -= 1) {
    const source = `${logFilePath}.${index}`
    const destination = `${logFilePath}.${index + 1}`
    try {
      await fsp.rename(source, destination)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
  }
  try {
    await fsp.rename(logFilePath, `${logFilePath}.1`)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

function writePersistentLog(level, area, message, metadata) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    area: sanitizeText(area, 80),
    message: sanitizeText(message),
    ...(metadata === undefined ? {} : { metadata: sanitizeLogValue(metadata) }),
  }
  const line = `${JSON.stringify(entry)}\n`
  const operation = logQueue.then(
    async () => {
      if (!logFilePath) {
        if (level === 'error' || level === 'fatal') console.error(`[BoongoMoney] ${entry.area}: ${entry.message}`)
        return
      }
      await rotateLogIfNeeded(Buffer.byteLength(line))
      await fsp.appendFile(logFilePath, line, { encoding: 'utf8', mode: 0o600 })
    },
    async () => {
      if (!logFilePath) return
      await rotateLogIfNeeded(Buffer.byteLength(line))
      await fsp.appendFile(logFilePath, line, { encoding: 'utf8', mode: 0o600 })
    },
  )
  logQueue = operation.catch(() => {})
  return operation.catch(() => {
    console.error('[BoongoMoney] Falha ao gravar o log persistente.')
  })
}

function writeEmergencyLogSync(level, area, message, metadata) {
  try {
    const entry = {
      ts: new Date().toISOString(),
      level,
      area: sanitizeText(area, 80),
      message: sanitizeText(message),
      ...(metadata === undefined ? {} : { metadata: sanitizeLogValue(metadata) }),
    }
    if (logFilePath) {
      fs.appendFileSync(logFilePath, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 })
    } else {
      console.error(`[BoongoMoney] ${entry.area}: ${entry.message}`)
    }
  } catch {
    console.error('[BoongoMoney] Falha ao registrar uma exceção fatal antes do encerramento.')
  }
}

async function initializePersistentLog() {
  const userData = app.getPath('userData')
  const logsDirectory = path.join(userData, 'logs')
  logFilePath = path.join(logsDirectory, 'boongomoney.log')
  knownSensitivePaths = [
    { value: userData, label: '<userData>' },
    { value: app.getPath('home'), label: '<home>' },
  ]
  await fsp.mkdir(logsDirectory, { recursive: true, mode: 0o700 })
  await rotateLogIfNeeded(0)
  await writePersistentLog('info', 'lifecycle', 'Processo principal iniciado.', {
    appVersion: app.getVersion(),
    platform: process.platform,
  })
}

function isPathInside(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

function safeUrlForLog(rawUrl) {
  try {
    const parsed = new URL(rawUrl)
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`
  } catch {
    return sanitizeText(rawUrl, 500)
  }
}

function parseSafeUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > MAX_URL_LENGTH) return null
  try {
    const parsed = new URL(rawUrl)
    if (parsed.username || parsed.password) return null
    return parsed
  } catch {
    return null
  }
}

function isInternalUrl(rawUrl) {
  const parsed = parseSafeUrl(rawUrl)
  return !!parsed && parsed.origin === APP_ORIGIN
}

function isAllowedExternalUrl(rawUrl) {
  const parsed = parseSafeUrl(rawUrl)
  return !!parsed && (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.origin !== APP_ORIGIN
}

async function openExternalSafely(rawUrl) {
  if (!isAllowedExternalUrl(rawUrl)) {
    await writePersistentLog('warn', 'navigation', 'URL externa bloqueada por protocolo ou formato.', {
      url: safeUrlForLog(rawUrl),
    })
    return
  }
  try {
    await shell.openExternal(rawUrl)
    await writePersistentLog('info', 'navigation', 'URL externa encaminhada ao navegador do sistema.', {
      url: safeUrlForLog(rawUrl),
    })
  } catch (error) {
    await writePersistentLog('error', 'navigation', 'Falha ao abrir URL externa.', {
      url: safeUrlForLog(rawUrl),
      error,
    })
  }
}

function writeSmallHttpResponse(response, statusCode, body) {
  const bytes = Buffer.from(body, 'utf8')
  response.writeHead(statusCode, {
    ...COMMON_HEADERS,
    'Content-Length': bytes.byteLength,
    'Content-Type': 'text/plain; charset=utf-8',
  })
  response.end(bytes)
}

async function resolveFileInsideDist(requestPath) {
  const relativePath = requestPath.replace(/^[/\\]+/, '')
  const candidate = path.resolve(distRealPath, relativePath)
  if (!isPathInside(distRealPath, candidate)) throw new HttpStatusError(403, 'Forbidden')

  let realCandidate
  try {
    realCandidate = await fsp.realpath(candidate)
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null
    throw error
  }
  if (!isPathInside(distRealPath, realCandidate)) throw new HttpStatusError(403, 'Forbidden')
  const stat = await fsp.stat(realCandidate)
  return stat.isFile() ? { filePath: realCandidate, stat } : null
}

async function serveStaticRequest(request, response) {
  try {
    if (request.headers.host !== EXPECTED_HOST_HEADER) throw new HttpStatusError(400, 'Bad Request')
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.setHeader('Allow', 'GET, HEAD')
      throw new HttpStatusError(405, 'Method Not Allowed')
    }
    const rawTarget = request.url || '/'
    if (rawTarget.length > MAX_URL_LENGTH) throw new HttpStatusError(414, 'URI Too Long')

    const parsed = new URL(rawTarget, APP_ORIGIN)
    if (parsed.origin !== APP_ORIGIN) throw new HttpStatusError(400, 'Bad Request')

    let decodedPath
    try {
      decodedPath = decodeURIComponent(parsed.pathname)
    } catch {
      throw new HttpStatusError(400, 'Bad Request')
    }
    if (decodedPath.includes('\0')) throw new HttpStatusError(400, 'Bad Request')
    if (decodedPath === '/') decodedPath = '/index.html'

    let resolved = await resolveFileInsideDist(decodedPath)
    if (!resolved) {
      const acceptsHtml = String(request.headers.accept || '').includes('text/html')
      const isSpaRoute = path.extname(decodedPath) === ''
      if (acceptsHtml && isSpaRoute) resolved = await resolveFileInsideDist('/index.html')
    }
    if (!resolved) throw new HttpStatusError(404, 'Not Found')

    const extension = path.extname(resolved.filePath).toLowerCase()
    response.writeHead(200, {
      ...COMMON_HEADERS,
      'Content-Length': resolved.stat.size,
      'Content-Type': MIME[extension] || 'application/octet-stream',
    })
    if (request.method === 'HEAD') {
      response.end()
      return
    }

    const stream = fs.createReadStream(resolved.filePath)
    stream.on('error', (error) => {
      void writePersistentLog('error', 'http', 'Falha ao transmitir arquivo estático.', { error })
      response.destroy()
    })
    stream.pipe(response)
  } catch (error) {
    const statusCode = error instanceof HttpStatusError ? error.statusCode : 500
    if (statusCode >= 500) {
      await writePersistentLog('error', 'http', 'Falha ao atender requisição local.', { error })
    } else if (statusCode === 403 || statusCode === 400) {
      await writePersistentLog('warn', 'http', 'Requisição local inválida ou bloqueada.', {
        statusCode,
        target: sanitizeText(request.url || '/', 500),
      })
    }
    if (!response.headersSent) writeSmallHttpResponse(response, statusCode, statusCode === 500 ? 'Internal Server Error' : error.message)
    else response.destroy()
  }
}

function startServer() {
  if (serverPromise) return serverPromise

  serverPromise = (async () => {
    distRealPath = await fsp.realpath(DIST)
    const index = await resolveFileInsideDist('/index.html')
    if (!index) throw new Error('O build do aplicativo não contém dist/index.html.')

    const candidate = http.createServer({ maxHeaderSize: 16 * 1024 }, (request, response) => {
      void serveStaticRequest(request, response)
    })
    candidate.headersTimeout = 5_000
    candidate.requestTimeout = 15_000
    candidate.keepAliveTimeout = 5_000
    candidate.maxRequestsPerSocket = 100
    candidate.on('clientError', (_error, socket) => {
      if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
      else socket.destroy()
    })

    await new Promise((resolve, reject) => {
      const onStartupError = (error) => reject(error)
      candidate.once('error', onStartupError)
      candidate.listen({ host: HOST, port: PORT, exclusive: true }, () => {
        candidate.removeListener('error', onStartupError)
        candidate.on('error', (error) => {
          void handleRuntimeServerFailure(error)
        })
        resolve()
      })
    })

    localServer = candidate
    await writePersistentLog('info', 'http', 'Servidor local iniciado.', { origin: APP_ORIGIN })
    return candidate
  })()

  return serverPromise
}

async function handleRuntimeServerFailure(error) {
  await writePersistentLog('fatal', 'http', 'O servidor local falhou depois de iniciado.', { error })
  if (mainWindow && !mainWindow.isDestroyed()) {
    await dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: 'Falha no servidor local',
      message: 'O servidor interno do BoongoMoney falhou.',
      detail: 'O aplicativo solicitará o fechamento seguro. Mantenha-o aberto se o salvamento não puder ser confirmado.',
      buttons: ['Continuar'],
      defaultId: 0,
      noLink: true,
    })
    mainWindow.close()
  } else {
    app.exit(1)
  }
}

function publicStartupMessage(error) {
  if (error?.code === 'EADDRINUSE') {
    return `A porta local ${PORT} já está em uso. Por segurança, o BoongoMoney não se conectou ao processo existente. Feche a outra instância ou o programa que usa essa porta e tente novamente.`
  }
  if (error?.code === 'EACCES') {
    return `O sistema não permitiu abrir a porta local ${PORT}. Verifique as permissões e tente novamente.`
  }
  return 'Não foi possível iniciar o servidor local seguro do BoongoMoney. O aplicativo será encerrado sem abrir o cofre.'
}

async function failStartupSafely(error) {
  if (startupFailed) return
  startupFailed = true
  await writePersistentLog('fatal', 'startup', 'Falha fatal durante a inicialização.', { error })
  dialog.showErrorBox('BoongoMoney não pôde iniciar', publicStartupMessage(error))
  app.exit(1)
}

function normalizeVaultId(value) {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new PublicIpcError('O identificador do cofre é inválido.')
  }
  return value.toLowerCase()
}

function physicalBackupRoot() {
  const userData = path.resolve(app.getPath('userData'))
  const root = path.resolve(userData, 'backups')
  if (path.dirname(root) !== userData || !isPathInside(userData, root)) {
    throw new PublicIpcError('A raiz de backups físicos é inválida.')
  }
  return root
}

function physicalVaultDirectory(root, vaultId) {
  const directory = path.resolve(root, `vault-${vaultId}`)
  if (path.dirname(directory) !== root || !isPathInside(root, directory)) {
    throw new PublicIpcError('O diretório de backups do cofre é inválido.')
  }
  return directory
}

async function ensureDirectoryWithoutSymlink(directory) {
  try {
    await fsp.mkdir(directory, { mode: 0o700 })
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
  }
  const stat = await fsp.lstat(directory)
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new PublicIpcError('O caminho reservado aos backups físicos não é um diretório seguro.')
  }
}

async function existingPhysicalBackupRoot() {
  const root = physicalBackupRoot()
  let stat
  try {
    stat = await fsp.lstat(root)
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new PublicIpcError('A raiz de backups físicos não é um diretório seguro.')
  }
  return root
}

function normalizeBackupBytes(value) {
  let bytes
  if (Buffer.isBuffer(value)) {
    bytes = Buffer.from(value)
  } else if (value instanceof ArrayBuffer) {
    bytes = Buffer.from(value)
  } else if (ArrayBuffer.isView(value)) {
    bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  } else {
    throw new PublicIpcError('Os bytes do backup não foram enviados em um formato válido.')
  }
  if (bytes.byteLength === 0) throw new PublicIpcError('O backup está vazio.')
  if (bytes.byteLength > MAX_BACKUP_INPUT_BYTES) throw new PublicIpcError('O backup excede o limite de segurança de 1 GB.')
  return bytes
}

function validateBgmBytes(bytes) {
  if (bytes.byteLength < 9 || bytes.subarray(0, 4).toString('ascii') !== 'BGM1') {
    throw new PublicIpcError('O arquivo não é um backup .bgm válido.')
  }
  const headerLength = bytes.readUInt32LE(4)
  if (headerLength === 0 || headerLength > MAX_BGM_HEADER_BYTES) {
    throw new PublicIpcError('O cabeçalho do backup .bgm é inválido.')
  }
  const payloadOffset = 8 + headerLength
  if (payloadOffset >= bytes.byteLength) throw new PublicIpcError('O backup .bgm está truncado ou sem payload.')

  let header
  try {
    header = JSON.parse(utf8.decode(bytes.subarray(8, payloadOffset)))
  } catch {
    throw new PublicIpcError('O cabeçalho do backup .bgm está corrompido.')
  }
  if (!header || typeof header !== 'object' || header.app !== 'boongomoney' || header.v !== 1) {
    throw new PublicIpcError('A versão do backup .bgm não é suportada.')
  }
  if (typeof header.payload_hash !== 'string' || !SHA256_RE.test(header.payload_hash)) {
    throw new PublicIpcError('O backup .bgm não contém um hash de payload válido.')
  }

  const payload = bytes.subarray(payloadOffset)
  const actualPayloadHash = createHash('sha256').update(payload).digest()
  const expectedPayloadHash = Buffer.from(header.payload_hash, 'hex')
  if (!timingSafeEqual(actualPayloadHash, expectedPayloadHash)) {
    throw new PublicIpcError('O backup .bgm foi recusado porque o payload está corrompido.')
  }

  return {
    fileHash: createHash('sha256').update(bytes).digest('hex'),
    payloadHash: header.payload_hash,
  }
}

async function cleanupStaleTemporaryFiles(directory) {
  const now = Date.now()
  let entries
  try {
    entries = await fsp.readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return
    throw error
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.includes('.tmp-')) continue
    const temporaryPath = path.join(directory, entry.name)
    try {
      const stat = await fsp.stat(temporaryPath)
      if (now - stat.mtimeMs >= STALE_TEMP_AFTER_MS) await fsp.unlink(temporaryPath)
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        await writePersistentLog('warn', 'backup', 'Não foi possível limpar um temporário antigo de backup.', {
          code: error?.code,
        })
      }
    }
  }
}

async function syncDirectoryBestEffort(directory) {
  let handle
  try {
    handle = await fsp.open(directory, 'r')
    await handle.sync()
    return true
  } catch (error) {
    if (!['EACCES', 'EBADF', 'EINVAL', 'EISDIR', 'ENOSYS', 'ENOTSUP', 'EPERM'].includes(error?.code)) {
      await writePersistentLog('warn', 'backup', 'Não foi possível sincronizar o diretório após o rename.', {
        code: error?.code,
      })
    }
    return false
  } finally {
    await handle?.close().catch(() => {})
  }
}

async function writeAtomicBackup(directory, finalName, bytes) {
  const finalPath = path.join(directory, finalName)
  const temporaryPath = path.join(directory, `.${finalName}.tmp-${process.pid}-${randomUUID()}`)
  let handle
  let renamed = false

  try {
    handle = await fsp.open(temporaryPath, 'wx', 0o600)
    await handle.writeFile(bytes)
    await handle.sync()
    await handle.close()
    handle = null

    try {
      await fsp.lstat(finalPath)
      throw new Error('Colisão inesperada no nome final do backup.')
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }

    await fsp.rename(temporaryPath, finalPath)
    renamed = true
    const directorySynced = await syncDirectoryBestEffort(directory)
    return { finalPath, directorySynced }
  } finally {
    await handle?.close().catch(() => {})
    if (!renamed) await fsp.unlink(temporaryPath).catch(() => {})
  }
}

async function listPhysicalBackups(directory) {
  const entries = await fsp.readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.bgm')) continue
    const filePath = path.join(directory, entry.name)
    try {
      const stat = await fsp.stat(filePath)
      files.push({ name: entry.name, filePath, size: stat.size, mtimeMs: stat.mtimeMs })
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
  }
  return files
}

async function enforceBackupRetention(directory, protectedName) {
  const initial = await listPhysicalBackups(directory)
  let retainedFiles = initial.length
  let retainedBytes = initial.reduce((sum, file) => sum + file.size, 0)
  const failures = []
  const deletionCandidates = initial
    .filter((file) => file.name !== protectedName)
    .sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name))

  for (const candidate of deletionCandidates) {
    if (retainedFiles <= MAX_BACKUP_FILES && retainedBytes <= MAX_BACKUP_TOTAL_BYTES) break
    // A cópia recém-gravada nunca participa da poda desta rodada.
    if (retainedFiles <= 1) break
    try {
      await fsp.unlink(candidate.filePath)
      retainedFiles -= 1
      retainedBytes -= candidate.size
    } catch (error) {
      if (error?.code !== 'ENOENT') failures.push(error?.code || 'UNKNOWN')
      else {
        retainedFiles -= 1
        retainedBytes -= candidate.size
      }
    }
  }

  if (retainedFiles !== initial.length) await syncDirectoryBestEffort(directory)
  const retentionOk = retainedFiles <= MAX_BACKUP_FILES && (retainedBytes <= MAX_BACKUP_TOTAL_BYTES || retainedFiles === 1)
  return { retainedFiles, retainedBytes, retentionOk: retentionOk && failures.length === 0, failures }
}

function enqueuePhysicalBackupOperation(operation) {
  const current = physicalBackupQueue.catch(() => {}).then(operation)
  physicalBackupQueue = current.catch(() => {})
  return current
}

async function writePhysicalBackup(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new PublicIpcError('A solicitação de backup é inválida.')
  }
  const vaultId = normalizeVaultId(request.vaultId)
  const bytes = normalizeBackupBytes(request.bytes)
  const hashes = validateBgmBytes(bytes)

  return enqueuePhysicalBackupOperation(async () => {
    const root = physicalBackupRoot()
    await ensureDirectoryWithoutSymlink(root)
    const directory = physicalVaultDirectory(root, vaultId)
    await ensureDirectoryWithoutSymlink(directory)
    await cleanupStaleTemporaryFiles(directory)

    const writtenAt = new Date().toISOString()
    const stamp = writtenAt.replace(/[:.]/g, '-')
    const finalName = `boongomoney-${stamp}-${randomUUID()}.bgm`
    const { finalPath, directorySynced } = await writeAtomicBackup(directory, finalName, bytes)
    const retention = await enforceBackupRetention(directory, finalName)

    if (!retention.retentionOk) {
      await writePersistentLog('warn', 'backup', 'O backup foi gravado, mas a retenção não atingiu todos os limites.', {
        vaultRef: vaultId.slice(0, 8),
        retainedFiles: retention.retainedFiles,
        retainedBytes: retention.retainedBytes,
        failures: retention.failures,
      })
    }
    await writePersistentLog('info', 'backup', 'Backup físico confirmado.', {
      vaultRef: vaultId.slice(0, 8),
      size: bytes.byteLength,
      fileHashPrefix: hashes.fileHash.slice(0, 12),
      retainedFiles: retention.retainedFiles,
      retainedBytes: retention.retainedBytes,
    })

    return {
      fileName: finalName,
      filePath: finalPath,
      size: bytes.byteLength,
      sha256: hashes.fileHash,
      payloadSha256: hashes.payloadHash,
      writtenAt,
      retainedFiles: retention.retainedFiles,
      retainedBytes: retention.retainedBytes,
      retentionOk: retention.retentionOk,
      directorySynced,
    }
  })
}

function emptyDeletionResult() {
  return { deleted: false, deletedFiles: 0, deletedBytes: 0 }
}

async function removeTreeWithoutFollowingSymlinks(target, confinementRoot) {
  const resolvedTarget = path.resolve(target)
  if (resolvedTarget === confinementRoot || !isPathInside(confinementRoot, resolvedTarget)) {
    throw new PublicIpcError('A exclusão de backup foi bloqueada por sair da área permitida.')
  }

  let stat
  try {
    stat = await fsp.lstat(resolvedTarget)
  } catch (error) {
    if (error?.code === 'ENOENT') return emptyDeletionResult()
    throw error
  }

  if (stat.isSymbolicLink()) {
    await fsp.unlink(resolvedTarget)
    return { deleted: true, deletedFiles: 0, deletedBytes: 0 }
  }
  if (!stat.isDirectory()) {
    await fsp.unlink(resolvedTarget)
    return {
      deleted: true,
      deletedFiles: stat.isFile() ? 1 : 0,
      deletedBytes: stat.isFile() ? stat.size : 0,
    }
  }

  const result = { deleted: true, deletedFiles: 0, deletedBytes: 0 }
  for (const name of await fsp.readdir(resolvedTarget)) {
    const child = path.resolve(resolvedTarget, name)
    if (path.dirname(child) !== resolvedTarget || !isPathInside(confinementRoot, child)) {
      throw new PublicIpcError('Uma entrada de backup possui um caminho inválido.')
    }
    const removed = await removeTreeWithoutFollowingSymlinks(child, confinementRoot)
    result.deletedFiles += removed.deletedFiles
    result.deletedBytes += removed.deletedBytes
  }
  await fsp.rmdir(resolvedTarget)
  return result
}

async function deletePhysicalBackupsForVault(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new PublicIpcError('A solicitação de exclusão de backup é inválida.')
  }
  const vaultId = normalizeVaultId(request.vaultId)

  return enqueuePhysicalBackupOperation(async () => {
    const root = await existingPhysicalBackupRoot()
    if (!root) return { vaultId, ...emptyDeletionResult() }
    const directory = physicalVaultDirectory(root, vaultId)
    const removed = await removeTreeWithoutFollowingSymlinks(directory, root)
    await writePersistentLog('info', 'backup', 'Backups físicos do cofre apagados.', {
      vaultRef: vaultId.slice(0, 8),
      deleted: removed.deleted,
      deletedFiles: removed.deletedFiles,
      deletedBytes: removed.deletedBytes,
    })
    return { vaultId, ...removed }
  })
}

async function deleteAllPhysicalBackups(request) {
  if (request !== undefined) {
    throw new PublicIpcError('A solicitação para apagar todos os backups é inválida.')
  }

  return enqueuePhysicalBackupOperation(async () => {
    const root = await existingPhysicalBackupRoot()
    if (!root) return { deletedVaults: 0, deletedFiles: 0, deletedBytes: 0 }

    const result = { deletedVaults: 0, deletedFiles: 0, deletedBytes: 0 }
    for (const name of await fsp.readdir(root)) {
      if (!name.startsWith('vault-')) continue
      const vaultIdText = name.slice('vault-'.length)
      if (!UUID_RE.test(vaultIdText)) continue
      const directory = path.resolve(root, name)
      if (path.dirname(directory) !== root || !isPathInside(root, directory)) {
        throw new PublicIpcError('Uma entrada de cofre possui um caminho inválido.')
      }
      const removed = await removeTreeWithoutFollowingSymlinks(directory, root)
      if (removed.deleted) result.deletedVaults += 1
      result.deletedFiles += removed.deletedFiles
      result.deletedBytes += removed.deletedBytes
    }
    await writePersistentLog('info', 'backup', 'Todos os backups físicos de cofres foram apagados.', result)
    return result
  })
}

function assertTrustedIpcSender(event) {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
    throw new PublicIpcError('Origem IPC não autorizada.')
  }
  const frameUrl = event.senderFrame?.url
  if (!frameUrl || !isInternalUrl(frameUrl)) throw new PublicIpcError('Origem IPC não autorizada.')
}

function publicBackupFailure(error) {
  if (error instanceof PublicIpcError) return error
  if (error?.code === 'ENOSPC') return new PublicIpcError('Não há espaço em disco para concluir o backup físico.')
  if (error?.code === 'EACCES' || error?.code === 'EPERM') {
    return new PublicIpcError('O sistema não permitiu gravar o backup físico no perfil do BoongoMoney.')
  }
  return new PublicIpcError('Não foi possível concluir o backup físico. Mantenha o aplicativo aberto e tente novamente.')
}

function publicBackupDeletionFailure(error) {
  if (error instanceof PublicIpcError) return error
  if (error?.code === 'EACCES' || error?.code === 'EPERM') {
    return new PublicIpcError('O sistema não permitiu apagar os backups físicos do perfil do BoongoMoney.')
  }
  return new PublicIpcError('Não foi possível apagar os backups físicos. Feche outros processos e tente novamente.')
}

function rendererLogAllowed(senderId) {
  const now = Date.now()
  const current = rendererLogWindows.get(senderId)
  if (!current || now - current.startedAt >= 60_000) {
    rendererLogWindows.set(senderId, { startedAt: now, count: 1 })
    return true
  }
  current.count += 1
  return current.count <= RENDERER_LOG_LIMIT_PER_MINUTE
}

function registerIpcHandlers() {
  ipcMain.handle(CHANNELS.backupWrite, async (event, request) => {
    try {
      assertTrustedIpcSender(event)
      return await writePhysicalBackup(request)
    } catch (error) {
      await writePersistentLog('error', 'backup', 'Falha na solicitação de backup físico.', { error })
      throw publicBackupFailure(error)
    }
  })

  ipcMain.handle(CHANNELS.backupDeleteVault, async (event, request) => {
    try {
      assertTrustedIpcSender(event)
      return await deletePhysicalBackupsForVault(request)
    } catch (error) {
      await writePersistentLog('error', 'backup', 'Falha ao apagar backups físicos de um cofre.', { error })
      throw publicBackupDeletionFailure(error)
    }
  })

  ipcMain.handle(CHANNELS.backupDeleteAll, async (event, request) => {
    try {
      assertTrustedIpcSender(event)
      return await deleteAllPhysicalBackups(request)
    } catch (error) {
      await writePersistentLog('error', 'backup', 'Falha ao apagar todos os backups físicos.', { error })
      throw publicBackupDeletionFailure(error)
    }
  })

  ipcMain.on(CHANNELS.closeReady, (event, response) => {
    try {
      assertTrustedIpcSender(event)
      handleCloseReady(event.sender.id, response)
    } catch (error) {
      void writePersistentLog('warn', 'close', 'Resposta close-ready rejeitada.', { error })
    }
  })

  ipcMain.on(CHANNELS.rendererLog, (event, report) => {
    try {
      assertTrustedIpcSender(event)
      if (!rendererLogAllowed(event.sender.id)) return
      const kind = report?.kind === 'unhandledrejection' ? 'unhandledrejection' : 'error'
      void writePersistentLog('error', 'renderer', `Falha global do renderer (${kind}).`, {
        message: sanitizeText(report?.message || 'Sem mensagem.', 1_000),
        source: report?.source ? safeUrlForLog(report.source) : undefined,
        line: Number.isSafeInteger(report?.line) ? report.line : undefined,
        column: Number.isSafeInteger(report?.column) ? report.column : undefined,
      })
    } catch (error) {
      void writePersistentLog('warn', 'renderer', 'Relato de renderer rejeitado.', { error })
    }
  })
}

function clearPendingClose(record) {
  if (!record) return
  clearTimeout(record.timer)
  pendingCloseRequests.delete(record.requestId)
}

function notifyCloseCancelled(record, reason) {
  if (!record || record.cancelNotified) return
  record.cancelNotified = true
  const win = record.window
  if (!win || win.isDestroyed()) return
  try {
    win.webContents.send(CHANNELS.closeCancelled, {
      requestId: record.requestId,
      ...(reason ? { reason } : {}),
    })
  } catch (error) {
    void writePersistentLog('warn', 'close', 'Não foi possível avisar o renderer sobre o cancelamento do fechamento.', {
      requestId: record.requestId,
      error,
    })
  }
}

function restoreWindowAfterCancelledClose(win) {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

async function promptCloseDecision(record, reason, detail) {
  if (record.settled) return
  record.settled = true
  clearTimeout(record.timer)
  const win = record.window
  if (!win || win.isDestroyed()) {
    clearPendingClose(record)
    return
  }

  if (record.systemShutdown) {
    clearPendingClose(record)
    await writePersistentLog('warn', 'close', 'O sistema está encerrando; fechamento seguirá após tentativa de persistência.', {
      reason,
      detail,
    })
    closeAllowedWindowIds.add(win.id)
    win.close()
    return
  }

  const reasonText = reason === 'timeout'
    ? 'O aplicativo não recebeu a confirmação de salvamento dentro do prazo.'
    : reason === 'request-error'
      ? 'Não foi possível solicitar ao renderer a confirmação do salvamento.'
      : 'O renderer informou que o salvamento ou o backup de fechamento falhou.'
  const safeDetail = detail ? `\n\nDetalhe: ${sanitizeText(detail, 500)}` : ''
  let result
  try {
    result = await dialog.showMessageBox(win, {
      type: 'warning',
      title: 'Fechamento não confirmado',
      message: 'Os dados ainda podem não estar confirmados no disco.',
      detail: `${reasonText}${safeDetail}\n\nDeseja manter o programa aberto ou fechar mesmo assim, assumindo o risco?`,
      buttons: ['Manter aberto', 'Fechar mesmo assim'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
  } catch (error) {
    clearPendingClose(record)
    quitRequested = false
    quitReady = false
    notifyCloseCancelled(record, 'dialog-error')
    restoreWindowAfterCancelledClose(win)
    await writePersistentLog('error', 'close', 'Falha ao exibir a decisão de fechamento; a janela foi mantida aberta.', {
      error,
    })
    return
  }
  if (win.isDestroyed()) {
    clearPendingClose(record)
    return
  }
  clearPendingClose(record)

  if (result.response === 1) {
    await writePersistentLog('warn', 'close', 'Usuário autorizou fechamento sem confirmação de persistência.', { reason })
    closeAllowedWindowIds.add(win.id)
    win.close()
  } else {
    quitRequested = false
    quitReady = false
    notifyCloseCancelled(record, reason)
    restoreWindowAfterCancelledClose(win)
    await writePersistentLog('info', 'close', 'Fechamento cancelado para preservar a sessão.', { reason })
  }
}

function requestCloseHandshake(win, options = {}) {
  const systemShutdown = options.systemShutdown === true
  for (const record of pendingCloseRequests.values()) {
    if (record.window === win) {
      if (systemShutdown) record.systemShutdown = true
      return
    }
  }

  const requestId = randomUUID()
  const deadlineAt = Date.now() + CLOSE_TIMEOUT_MS
  const record = { requestId, window: win, timer: null, settled: false, cancelNotified: false, systemShutdown }
  record.timer = setTimeout(() => {
    void promptCloseDecision(record, 'timeout')
  }, CLOSE_TIMEOUT_MS)
  pendingCloseRequests.set(requestId, record)

  try {
    win.webContents.send(CHANNELS.beforeClose, { requestId, deadlineAt })
    void writePersistentLog('info', 'close', 'Handshake de fechamento solicitado.', { requestId, deadlineAt })
  } catch (error) {
    void promptCloseDecision(record, 'request-error', error?.message)
  }
}

function handleCloseReady(senderId, response) {
  if (!response || typeof response !== 'object' || !UUID_RE.test(response.requestId || '')) return
  const record = pendingCloseRequests.get(response.requestId)
  if (!record || record.settled || record.window.webContents.id !== senderId) return

  if (response.ok === true) {
    record.settled = true
    clearPendingClose(record)
    closeAllowedWindowIds.add(record.window.id)
    void writePersistentLog('info', 'close', 'Renderer confirmou o fechamento seguro.', {
      requestId: response.requestId,
    })
    record.window.close()
    return
  }

  void promptCloseDecision(record, 'save-error', typeof response.error === 'string' ? response.error : undefined)
}

function configureWindowSecurity(win) {
  if (app.isPackaged) {
    win.webContents.on('before-input-event', (event, input) => {
      const key = String(input.key || '').toLowerCase()
      if (key === 'f5' || ((input.control || input.meta) && key === 'r')) event.preventDefault()
    })
  }

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) void openExternalSafely(url)
    else {
      void writePersistentLog('warn', 'navigation', 'Criação de nova janela bloqueada.', {
        url: safeUrlForLog(url),
      })
    }
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event) => {
    if (isInternalUrl(event.url)) return
    event.preventDefault()
    if (isAllowedExternalUrl(event.url)) void openExternalSafely(event.url)
    else {
      void writePersistentLog('warn', 'navigation', 'Navegação do renderer bloqueada.', {
        url: safeUrlForLog(event.url),
      })
    }
  })

  win.webContents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) return
    event.preventDefault()
    void writePersistentLog('warn', 'navigation', 'Navegação de subframe bloqueada.', {
      url: safeUrlForLog(event.url),
    })
  })

  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault()
    void writePersistentLog('warn', 'navigation', 'Tentativa de anexar webview bloqueada.')
  })

  // Todo pedido é negado, exceto escrita sanitizada no clipboard pela janela
  // principal e pela origem HTTP fixa do aplicativo.
  win.webContents.session.setPermissionRequestHandler((requestingWebContents, permission, callback, details) => {
    callback(
      requestingWebContents === win.webContents
      && permission === 'clipboard-sanitized-write'
      && isInternalUrl(details?.requestingUrl),
    )
  })
  win.webContents.session.setPermissionCheckHandler((requestingWebContents, permission, requestingOrigin) => {
    return requestingWebContents === win.webContents
      && permission === 'clipboard-sanitized-write'
      && isInternalUrl(requestingOrigin)
  })
}

function installApplicationMenu() {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null)
    return
  }

  // Preserva atalhos nativos de edição/janela no macOS, sem expor reload,
  // force reload ou DevTools no aplicativo empacotado.
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'windowMenu' },
  ]))
}

function installWindowDiagnostics(win) {
  win.webContents.on('render-process-gone', (_event, details) => {
    void writePersistentLog('fatal', 'renderer', 'Processo renderer encerrado inesperadamente.', {
      reason: details.reason,
      exitCode: details.exitCode,
    })
  })
  win.webContents.on('unresponsive', () => {
    void writePersistentLog('error', 'renderer', 'Janela renderer sem resposta.')
  })
  win.webContents.on('responsive', () => {
    void writePersistentLog('info', 'renderer', 'Janela renderer voltou a responder.')
  })
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return
    void writePersistentLog('error', 'renderer', 'Falha ao carregar a página local.', {
      errorCode,
      errorDescription,
      url: safeUrlForLog(validatedUrl),
    })
  })
  win.webContents.on('preload-error', (_event, preloadPath, error) => {
    void writePersistentLog('fatal', 'renderer', 'Falha ao carregar o preload seguro.', {
      preloadPath,
      error,
    })
  })
}

async function createWindow() {
  if (windowCreationPromise) return windowCreationPromise
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow

  const operation = createWindowInternal()
  windowCreationPromise = operation
  try {
    return await operation
  } finally {
    if (windowCreationPromise === operation) windowCreationPromise = null
  }
}

async function createWindowInternal() {
  await startServer()

  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 640,
    show: false,
    title: 'BoongoMoney',
    backgroundColor: '#0f172a',
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      devTools: !app.isPackaged,
    },
  })
  const webContentsId = win.webContents.id
  mainWindow = win
  configureWindowSecurity(win)
  installWindowDiagnostics(win)

  win.on('close', (event) => {
    if (closeAllowedWindowIds.has(win.id)) return
    event.preventDefault()
    requestCloseHandshake(win)
  })
  win.webContents.on('will-prevent-unload', (event) => {
    if (!closeAllowedWindowIds.has(win.id)) return
    // O usuário já confirmou o risco ou o renderer concluiu o handshake.
    // Neste ponto o beforeunload não pode transformar o fechamento em limbo.
    event.preventDefault()
  })
  if (process.platform === 'win32') {
    win.on('query-session-end', (event) => {
      event.preventDefault()
      quitRequested = true
      requestCloseHandshake(win, { systemShutdown: true })
      void writePersistentLog('warn', 'close', 'Encerramento de sessão do Windows aguardando persistência segura.')
    })
    win.on('session-end', (_event) => {
      writeEmergencyLogSync('warn', 'close', 'Sessão do Windows encerrada sem possibilidade de novo adiamento.')
    })
  }
  win.on('closed', () => {
    closeAllowedWindowIds.delete(win.id)
    rendererLogWindows.delete(webContentsId)
    for (const record of pendingCloseRequests.values()) {
      if (record.window === win) clearPendingClose(record)
    }
    if (mainWindow === win) mainWindow = null
    if (quitRequested && BrowserWindow.getAllWindows().length === 0) {
      quitReady = true
      setImmediate(() => app.quit())
    }
  })
  win.once('ready-to-show', () => win.show())

  try {
    await win.loadURL(APP_URL)
    await writePersistentLog('info', 'lifecycle', 'Janela principal carregada.')
    return win
  } catch (error) {
    if (!win.isDestroyed()) win.destroy()
    if (mainWindow === win) mainWindow = null
    throw error
  }
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function installProcessDiagnostics() {
  process.on('uncaughtExceptionMonitor', (error, origin) => {
    // O monitor não altera a política fatal padrão do Node: registra de forma
    // síncrona e permite que a exceção encerre o processo com código não zero.
    writeEmergencyLogSync('fatal', 'main', 'Exceção não tratada no processo principal.', { error, origin })
  })
  process.on('unhandledRejection', (reason) => {
    if (fatalExitScheduled) return
    fatalExitScheduled = true

    let exited = false
    const exitOnce = () => {
      if (exited) return
      exited = true
      app.exit(1)
    }
    const forcedExit = setTimeout(exitOnce, 1_000)
    forcedExit.unref?.()

    try {
      void writePersistentLog('fatal', 'main', 'Promessa rejeitada sem tratamento no processo principal.', { reason })
        .finally(() => {
          clearTimeout(forcedExit)
          exitOnce()
        })
    } catch (error) {
      clearTimeout(forcedExit)
      writeEmergencyLogSync('fatal', 'main', 'Falha ao registrar uma promessa rejeitada sem tratamento.', { error })
      exitOnce()
    }
  })
}

async function bootstrap() {
  await initializePersistentLog()
  installApplicationMenu()
  registerIpcHandlers()
  powerMonitor.on('shutdown', (event) => {
    const win = mainWindow
    if (!win || win.isDestroyed()) {
      app.quit()
      return
    }
    event.preventDefault()
    quitRequested = true
    requestCloseHandshake(win, { systemShutdown: true })
    void writePersistentLog('warn', 'close', 'Desligamento do macOS aguardando persistência segura.')
  })
  await startServer()
  await createWindow()
}

const hasSingleInstanceLock = app.requestSingleInstanceLock()

if (!hasSingleInstanceLock) {
  app.quit()
} else {
  installProcessDiagnostics()

  app.on('second-instance', () => {
    void writePersistentLog('info', 'lifecycle', 'Segunda instância bloqueada; focando a janela existente.')
    focusMainWindow()
  })

  app.on('before-quit', (event) => {
    if (quitReady) return
    quitRequested = true
    const win = mainWindow
    if (!win || win.isDestroyed()) return
    event.preventDefault()
    requestCloseHandshake(win)
  })

  app.whenReady().then(bootstrap).catch((error) => {
    void failStartupSafely(error)
  })

  app.on('activate', () => {
    if (quitRequested) return
    if (BrowserWindow.getAllWindows().length === 0 && !startupFailed) {
      void createWindow().catch((error) => failStartupSafely(error))
    } else {
      focusMainWindow()
    }
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' || quitRequested) app.quit()
  })

  app.on('will-quit', () => {
    ipcMain.removeHandler(CHANNELS.backupWrite)
    ipcMain.removeHandler(CHANNELS.backupDeleteVault)
    ipcMain.removeHandler(CHANNELS.backupDeleteAll)
    ipcMain.removeAllListeners(CHANNELS.closeReady)
    ipcMain.removeAllListeners(CHANNELS.rendererLog)
    if (localServer) {
      localServer.close()
      localServer = null
    }
    void writePersistentLog('info', 'lifecycle', 'Processo principal encerrando.')
  })
}
