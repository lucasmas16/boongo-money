/** Frase de recuperação de 12 palavras (BIP-39, lista em português). */
import { generateMnemonic, validateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/portuguese.js'

export function generatePhrase(): string {
  return generateMnemonic(wordlist, 128)
}

export function normalizePhrase(phrase: string): string {
  return phrase.trim().toLowerCase().normalize('NFKD').split(/\s+/).join(' ')
}

export function isValidPhrase(phrase: string): boolean {
  try {
    return validateMnemonic(normalizePhrase(phrase), wordlist)
  } catch {
    return false
  }
}
