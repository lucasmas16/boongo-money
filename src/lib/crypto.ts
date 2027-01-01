/**
 * Criptografia do cofre BoongoMoney.
 * - Derivação de chave: Argon2id (libsodium) a partir da senha OU da frase de recuperação.
 * - Cifra: AES-256-GCM (WebCrypto) — autenticada, detecta corrupção/adulteração.
 * - A chave-mestra (32 bytes aleatórios) cifra o payload; senha e frase apenas a "envelopam",
 *   permitindo trocar a senha sem recifrar os dados e desbloquear por qualquer um dos dois segredos.
 */
import sodium from 'libsodium-wrappers-sumo'

export interface KdfParams {
  alg: 'argon2id13'
  ops: number
  /** memória em bytes */
  mem: number
}

export interface WrappedKey {
  salt: string // base64 — salt do Argon2id deste envelope
  nonce: string // base64 — nonce AES-GCM
  data: string // base64 — chave-mestra cifrada
}

export const KDF_DEFAULT: KdfParams = { alg: 'argon2id13', ops: 3, mem: 64 * 1024 * 1024 }

let readyPromise: Promise<void> | null = null
export function cryptoReady(): Promise<void> {
  readyPromise ??= sodium.ready
  return readyPromise
}

export const b64 = {
  enc(bytes: Uint8Array): string {
    let s = ''
    const CHUNK = 0x8000
    for (let i = 0; i < bytes.length; i += CHUNK) {
      s += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
    }
    return btoa(s)
  },
  dec(s: string): Uint8Array {
    return Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
  },
}

export function randomBytes(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n))
}

export async function deriveKey(secret: string, salt: Uint8Array, params: KdfParams): Promise<Uint8Array> {
  await cryptoReady()
  return sodium.crypto_pwhash(32, secret, salt, params.ops, params.mem, sodium.crypto_pwhash_ALG_ARGON2ID13)
}

async function importAesKey(key: Uint8Array, usage: KeyUsage): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', key as BufferSource, 'AES-GCM', false, [usage])
}

export async function aesEncrypt(key: Uint8Array, plain: Uint8Array): Promise<{ nonce: Uint8Array; data: Uint8Array }> {
  const k = await importAesKey(key, 'encrypt')
  const nonce = randomBytes(12)
  const data = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce as BufferSource }, k, plain as BufferSource),
  )
  return { nonce, data }
}

/** Lança exceção se a chave estiver errada ou o conteúdo corrompido (GCM autentica). */
export async function aesDecrypt(key: Uint8Array, nonce: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await importAesKey(key, 'decrypt')
  return new Uint8Array(
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce as BufferSource }, k, data as BufferSource),
  )
}

/** Envelopa a chave-mestra com uma chave derivada de um segredo (senha ou frase). */
export async function wrapMasterKey(masterKey: Uint8Array, secret: string, params: KdfParams): Promise<WrappedKey> {
  const salt = randomBytes(16)
  const kek = await deriveKey(secret, salt, params)
  const { nonce, data } = await aesEncrypt(kek, masterKey)
  return { salt: b64.enc(salt), nonce: b64.enc(nonce), data: b64.enc(data) }
}

export async function unwrapMasterKey(wrapped: WrappedKey, secret: string, params: KdfParams): Promise<Uint8Array> {
  const kek = await deriveKey(secret, b64.dec(wrapped.salt), params)
  return aesDecrypt(kek, b64.dec(wrapped.nonce), b64.dec(wrapped.data))
}

export async function sha256hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
