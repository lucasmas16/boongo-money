/**
 * Container .bgm — formato de arquivo do cofre BoongoMoney.
 *
 * Layout binário:
 *   bytes 0..3   magic "BGM1"
 *   bytes 4..7   tamanho do header JSON (uint32 little-endian)
 *   header JSON em claro (permite validar senha/versão sem decifrar o payload)
 *   payload = AES-256-GCM( deflate( imagem SQLite ) ) com a chave-mestra
 */
import { deflateSync, Inflate } from 'fflate'
import {
  KDF_DEFAULT,
  aesDecrypt,
  aesEncrypt,
  b64,
  sha256hex,
  unwrapMasterKey,
  wrapMasterKey,
  type KdfParams,
  type WrappedKey,
} from './crypto'
import { normalizePhrase } from './recovery'

export const APP_VERSION = import.meta.env.VITE_APP_VERSION

export interface BgmHeader {
  v: 1
  app: 'boongomoney'
  app_version: string
  schema_version: number
  profile_name: string
  created_at: string
  device_id: string
  backup_seq: number
  /** sha256 do payload do backup anterior — encadeia a linhagem dos backups */
  parent_hash: string | null
  /** sha256 do payload deste arquivo (preenchido ao selar) */
  payload_hash: string
  compression: 'deflate'
  kdf: KdfParams
  cipher: { alg: 'aes-256-gcm'; nonce: string }
  keys: { pw: WrappedKey; phrase?: WrappedKey }
}

const MAGIC = 'BGM1'
export const MAX_BGM_FILE_BYTES = 512 * 1024 * 1024
export const MAX_BGM_HEADER_BYTES = 1024 * 1024
const MAX_DATABASE_BYTES = 512 * 1024 * 1024
const INFLATE_INPUT_CHUNK_BYTES = 64 * 1024
const MIN_KDF_MEMORY_BYTES = 8 * 1024 * 1024
const MAX_KDF_MEMORY_BYTES = 512 * 1024 * 1024
const MAX_KDF_OPS = 10
const SHA256_HEX = /^[0-9a-f]{64}$/
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
const te = new TextEncoder()
const td = new TextDecoder('utf-8', { fatal: true })

export interface SealMeta {
  schemaVersion: number
  profileName: string
  deviceId: string
  backupSeq: number
  parentHash: string | null
}

/** Cria os envelopes da chave-mestra (na criação do perfil ou troca de senha/frase). */
export async function createKeyEnvelopes(
  masterKey: Uint8Array,
  password: string,
  phrase: string | null,
  kdf: KdfParams = KDF_DEFAULT,
): Promise<BgmHeader['keys']> {
  const pw = await wrapMasterKey(masterKey, password, kdf)
  const keys: BgmHeader['keys'] = { pw }
  if (phrase) keys.phrase = await wrapMasterKey(masterKey, normalizePhrase(phrase), kdf)
  return keys
}

/** Sela a imagem do banco num arquivo .bgm. */
export async function sealBgm(
  masterKey: Uint8Array,
  keys: BgmHeader['keys'],
  dbBytes: Uint8Array,
  meta: SealMeta,
  kdf: KdfParams = KDF_DEFAULT,
): Promise<{ bytes: Uint8Array; header: BgmHeader }> {
  if (dbBytes.byteLength > MAX_DATABASE_BYTES) throw new Error('Banco excede o limite de 512 MiB.')
  const compressed = deflateSync(dbBytes)
  const { nonce, data } = await aesEncrypt(masterKey, compressed)
  const header: BgmHeader = {
    v: 1,
    app: 'boongomoney',
    app_version: APP_VERSION,
    schema_version: meta.schemaVersion,
    profile_name: meta.profileName,
    created_at: new Date().toISOString(),
    device_id: meta.deviceId,
    backup_seq: meta.backupSeq,
    parent_hash: meta.parentHash,
    payload_hash: await sha256hex(data),
    compression: 'deflate',
    kdf,
    cipher: { alg: 'aes-256-gcm', nonce: b64.enc(nonce) },
    keys,
  }
  const headerBytes = te.encode(JSON.stringify(header))
  const totalBytes = 8 + headerBytes.length + data.length
  if (totalBytes > MAX_BGM_FILE_BYTES) throw new Error('Arquivo .bgm excede o limite de 512 MiB.')
  const out = new Uint8Array(totalBytes)
  out.set(te.encode(MAGIC), 0)
  new DataView(out.buffer).setUint32(4, headerBytes.length, true)
  out.set(headerBytes, 8)
  out.set(data, 8 + headerBytes.length)
  return { bytes: out, header }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isBase64Bytes(value: unknown, expectedLength: number): value is string {
  if (typeof value !== 'string' || !BASE64.test(value)) return false
  try {
    return b64.dec(value).byteLength === expectedLength
  } catch {
    return false
  }
}

function invalidHeader(field: string): never {
  throw new Error(`Cabeçalho .bgm inválido: campo ${field}.`)
}

function assertWrappedKey(value: unknown, field: string): asserts value is WrappedKey {
  if (!isRecord(value)) invalidHeader(field)
  if (!isBase64Bytes(value.salt, 16)) invalidHeader(`${field}.salt`)
  if (!isBase64Bytes(value.nonce, 12)) invalidHeader(`${field}.nonce`)
  // AES-GCM adiciona uma tag de 16 bytes à chave-mestra de 32 bytes.
  if (!isBase64Bytes(value.data, 48)) invalidHeader(`${field}.data`)
}

function assertBgmHeader(value: unknown): asserts value is BgmHeader {
  if (!isRecord(value)) invalidHeader('raiz')
  if (value.app !== 'boongomoney' || value.v !== 1) throw new Error('Versão de arquivo .bgm não suportada.')
  if (!isNonEmptyString(value.app_version)) invalidHeader('app_version')
  if (!isNonNegativeInteger(value.schema_version)) invalidHeader('schema_version')
  if (!isNonEmptyString(value.profile_name)) invalidHeader('profile_name')
  if (!isNonEmptyString(value.created_at) || Number.isNaN(Date.parse(value.created_at))) invalidHeader('created_at')
  if (!isNonEmptyString(value.device_id)) invalidHeader('device_id')
  if (!isNonNegativeInteger(value.backup_seq)) invalidHeader('backup_seq')
  if (value.parent_hash !== null && (typeof value.parent_hash !== 'string' || !SHA256_HEX.test(value.parent_hash))) {
    invalidHeader('parent_hash')
  }
  if (typeof value.payload_hash !== 'string' || !SHA256_HEX.test(value.payload_hash)) invalidHeader('payload_hash')
  if (value.compression !== 'deflate') invalidHeader('compression')

  if (!isRecord(value.kdf)) invalidHeader('kdf')
  if (value.kdf.alg !== 'argon2id13') invalidHeader('kdf.alg')
  if (!isPositiveInteger(value.kdf.ops) || value.kdf.ops > MAX_KDF_OPS) invalidHeader('kdf.ops')
  if (
    !isPositiveInteger(value.kdf.mem) ||
    value.kdf.mem < MIN_KDF_MEMORY_BYTES ||
    value.kdf.mem > MAX_KDF_MEMORY_BYTES
  ) {
    invalidHeader('kdf.mem')
  }

  if (!isRecord(value.cipher)) invalidHeader('cipher')
  if (value.cipher.alg !== 'aes-256-gcm') invalidHeader('cipher.alg')
  if (!isBase64Bytes(value.cipher.nonce, 12)) invalidHeader('cipher.nonce')

  if (!isRecord(value.keys)) invalidHeader('keys')
  assertWrappedKey(value.keys.pw, 'keys.pw')
  if ('phrase' in value.keys) assertWrappedKey(value.keys.phrase, 'keys.phrase')
}

function decodeHeaderPrefix(bytes: Uint8Array): { header: BgmHeader; payloadOffset: number } {
  if (
    bytes.length < 8 ||
    bytes[0] !== 0x42 ||
    bytes[1] !== 0x47 ||
    bytes[2] !== 0x4d ||
    bytes[3] !== 0x31
  ) {
    throw new Error('Arquivo inválido: não é um cofre BoongoMoney (.bgm).')
  }
  const len = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true)
  if (len === 0 || len > MAX_BGM_HEADER_BYTES) throw new Error('Cabeçalho .bgm ausente ou excede o limite permitido.')
  if (len > bytes.length - 8) throw new Error('Arquivo .bgm truncado ou corrompido.')

  const payloadOffset = 8 + len
  let parsed: unknown
  try {
    parsed = JSON.parse(td.decode(bytes.subarray(8, payloadOffset)))
  } catch {
    throw new Error('Cabeçalho .bgm inválido ou corrompido.')
  }
  assertBgmHeader(parsed)
  return { header: parsed, payloadOffset }
}

/** Decodifica somente o prefixo (8 bytes + header), sem carregar o payload. */
export function decodeBgmHeader(prefix: Uint8Array): BgmHeader {
  return decodeHeaderPrefix(prefix).header
}

export function decodeBgm(bytes: Uint8Array): { header: BgmHeader; payload: Uint8Array } {
  if (bytes.byteLength > MAX_BGM_FILE_BYTES) throw new Error('Arquivo .bgm excede o limite de 512 MiB.')
  const { header, payloadOffset } = decodeHeaderPrefix(bytes)
  const payload = bytes.subarray(payloadOffset)
  if (payload.length === 0) throw new Error('Arquivo .bgm sem conteúdo criptografado.')
  return { header, payload }
}

/** Valida estrutura e hash antes de qualquer derivação de chave ou decifragem. */
export async function validateBgm(bytes: Uint8Array): Promise<{ header: BgmHeader; payload: Uint8Array }> {
  const decoded = decodeBgm(bytes)
  const actualHash = await sha256hex(decoded.payload)
  if (actualHash !== decoded.header.payload_hash) throw new Error('Arquivo .bgm corrompido: hash do payload divergente.')
  return decoded
}

export class WrongSecretError extends Error {
  constructor() {
    super('Senha ou frase de recuperação incorreta.')
  }
}

function inflateDatabase(compressed: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = []
  let total = 0
  const inflater = new Inflate((chunk) => {
    total += chunk.byteLength
    if (total > MAX_DATABASE_BYTES) {
      throw new Error('Banco descompactado excede o limite de 512 MiB.')
    }
    chunks.push(chunk)
  })

  if (compressed.length === 0) inflater.push(compressed, true)
  for (let offset = 0; offset < compressed.length; offset += INFLATE_INPUT_CHUNK_BYTES) {
    const end = Math.min(offset + INFLATE_INPUT_CHUNK_BYTES, compressed.length)
    inflater.push(compressed.subarray(offset, end), end === compressed.length)
  }

  const database = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    database.set(chunk, offset)
    offset += chunk.byteLength
  }
  return database
}

/** Abre um .bgm com senha ou frase de recuperação; retorna a chave-mestra e a imagem do banco. */
export async function openBgm(
  bytes: Uint8Array,
  secret: { password: string } | { phrase: string },
): Promise<{ header: BgmHeader; masterKey: Uint8Array; dbBytes: Uint8Array }> {
  const { header, payload } = await validateBgm(bytes)
  let masterKey: Uint8Array
  try {
    if ('password' in secret) {
      masterKey = await unwrapMasterKey(header.keys.pw, secret.password, header.kdf)
    } else {
      if (!header.keys.phrase) throw new WrongSecretError()
      masterKey = await unwrapMasterKey(header.keys.phrase, normalizePhrase(secret.phrase), header.kdf)
    }
  } catch (e) {
    if (e instanceof WrongSecretError) throw e
    throw new WrongSecretError()
  }
  try {
    const compressed = await aesDecrypt(masterKey, b64.dec(header.cipher.nonce), payload)
    return { header, masterKey, dbBytes: inflateDatabase(compressed) }
  } catch (error) {
    masterKey.fill(0)
    throw error
  }
}
