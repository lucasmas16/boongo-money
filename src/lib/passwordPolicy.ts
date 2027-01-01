/** Política exigida: mínimo 8 caracteres com letras, números e caracteres especiais. */
export interface PolicyCheck {
  label: string
  ok: boolean
}

export function checkPassword(pw: string): PolicyCheck[] {
  return [
    { label: 'Pelo menos 8 caracteres', ok: pw.length >= 8 },
    { label: 'Pelo menos uma letra', ok: /[a-zA-ZÀ-ÿ]/.test(pw) },
    { label: 'Pelo menos um número', ok: /[0-9]/.test(pw) },
    { label: 'Pelo menos um caractere especial', ok: /[^a-zA-Z0-9À-ÿ]/.test(pw) },
  ]
}

export function passwordValid(pw: string): boolean {
  return checkPassword(pw).every((c) => c.ok)
}
