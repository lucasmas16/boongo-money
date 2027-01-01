const MEBIBYTE = 1024 * 1024

export const MAX_WORKBOOK_BYTES = 25 * MEBIBYTE
export const MAX_STATEMENT_BYTES = 25 * MEBIBYTE
export const MAX_PDF_PAGES = 250

function formatMebibytes(bytes: number): string {
  return `${Math.floor(bytes / MEBIBYTE)} MB`
}

export function assertByteLengthWithinLimit(byteLength: number, limit: number, label: string): void {
  if (!Number.isSafeInteger(byteLength) || byteLength < 0) {
    throw new Error(`${label} possui um tamanho inválido.`)
  }
  if (byteLength > limit) {
    throw new Error(`${label} excede o limite de ${formatMebibytes(limit)}.`)
  }
}

export function assertFileWithinLimit(file: Pick<File, 'size'>, limit: number, label: string): void {
  assertByteLengthWithinLimit(file.size, limit, label)
}
