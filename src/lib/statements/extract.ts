/**
 * Extração de texto de faturas no próprio navegador.
 * PDF: pdf.js — reconstrói linhas agrupando itens pela coordenada Y e ordenando por X.
 * Suporta PDFs protegidos por senha (caso Inter: 6 primeiros dígitos do CPF).
 */
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { TextItem } from 'pdfjs-dist/types/src/display/api'
import { assertByteLengthWithinLimit, MAX_PDF_PAGES, MAX_STATEMENT_BYTES } from '../fileLimits'
import type { ExtractedDoc } from './types'

// pdf.js é pesado (~1,2 MB) — carregado sob demanda só ao processar um PDF.
type PdfModule = typeof import('pdfjs-dist')
let pdfjsPromise: Promise<PdfModule> | null = null
async function loadPdfjs(): Promise<PdfModule> {
  pdfjsPromise ??= import('pdfjs-dist').then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString()
    return pdfjs
  })
  return pdfjsPromise
}

export class PdfPasswordRequiredError extends Error {
  incorrect: boolean
  constructor(incorrect: boolean) {
    super(incorrect ? 'Senha do PDF incorreta.' : 'Este PDF é protegido por senha.')
    this.incorrect = incorrect
  }
}

export async function extractDocument(fileName: string, bytes: ArrayBuffer, password?: string): Promise<ExtractedDoc> {
  assertByteLengthWithinLimit(bytes.byteLength, MAX_STATEMENT_BYTES, 'O arquivo')
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.ofx') || looksLikeOfx(bytes)) {
    const text = decodeText(bytes)
    return { kind: 'ofx', fileName, pages: [text.split(/\r?\n/)], fullText: text }
  }
  if (lower.endsWith('.csv') || looksLikeCsv(bytes)) {
    const text = decodeText(bytes)
    const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '')
    return { kind: 'csv', fileName, pages: [lines], fullText: text }
  }
  return extractPdf(fileName, bytes, password)
}

/** OFX brasileiro costuma vir em CP-1252 (CHARSET:1252) ou UTF-8; tentamos UTF-8 e caímos p/ latin1. */
function decodeText(bytes: ArrayBuffer): string {
  const utf8 = new TextDecoder('utf-8').decode(bytes)
  // caractere de substituição indica bytes inválidos em UTF-8 → provavelmente CP-1252/latin1
  return utf8.includes('�') ? new TextDecoder('windows-1252').decode(bytes) : utf8
}

function looksLikeCsv(bytes: ArrayBuffer): boolean {
  const head = new TextDecoder('utf-8').decode(bytes.slice(0, 64)).trimStart().toLowerCase()
  return head.startsWith('date,title,amount') || head.startsWith('data,')
}

function looksLikeOfx(bytes: ArrayBuffer): boolean {
  const head = new TextDecoder('utf-8').decode(bytes.slice(0, 128)).toUpperCase()
  return head.includes('OFXHEADER') || head.includes('<OFX>')
}

async function extractPdf(fileName: string, bytes: ArrayBuffer, password?: string): Promise<ExtractedDoc> {
  const pdfjs = await loadPdfjs()
  const task = pdfjs.getDocument({ data: bytes.slice(0), password })
  let pdf: PDFDocumentProxy
  try {
    pdf = await task.promise
  } catch (e) {
    void task.destroy()
    const name = (e as { name?: string })?.name
    if (name === 'PasswordException') {
      const code = (e as { code?: number }).code
      // 1 = NEED_PASSWORD, 2 = INCORRECT_PASSWORD
      throw new PdfPasswordRequiredError(code === 2)
    }
    throw e
  }
  try {
    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new Error(`O PDF excede o limite de ${MAX_PDF_PAGES} páginas.`)
    }
    const pages: string[][] = []
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p)
      const content = await page.getTextContent()
      pages.push(itemsToLines(content.items.filter((i): i is TextItem => 'str' in i)))
    }
    return { kind: 'pdf', fileName, pages, fullText: pages.map((l) => l.join('\n')).join('\n') }
  } finally {
    void task.destroy()
  }
}

/** Agrupa itens por Y (tolerância) e ordena por X, produzindo linhas de leitura natural. */
function itemsToLines(items: TextItem[]): string[] {
  const TOL = 2.5
  const rows: Array<{ y: number; items: Array<{ x: number; str: string }> }> = []
  for (const it of items) {
    if (!it.str.trim()) continue
    const x = it.transform[4]
    const y = it.transform[5]
    let row = rows.find((r) => Math.abs(r.y - y) <= TOL)
    if (!row) {
      row = { y, items: [] }
      rows.push(row)
    }
    row.items.push({ x, str: it.str })
  }
  rows.sort((a, b) => b.y - a.y) // PDF: origem no canto inferior
  return rows.map((r) =>
    r.items
      .sort((a, b) => a.x - b.x)
      .map((i) => i.str)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim(),
  )
}
