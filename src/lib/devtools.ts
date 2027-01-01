/** Hooks de desenvolvimento — expostos apenas em `npm run dev`, nunca no build de produção. */
import { exec } from '../db/database'
import { applyImport, parseWorkbook } from './importer'
import { extractDocument } from './statements/extract'
import { detectBank, parseStatement } from './statements/parsers'
import { applyPlan, buildPlan } from './statements/reconcile'
import { runSelfTest } from './testkit'

export function installDevtools(): void {
  ;(window as unknown as Record<string, unknown>).__bgm = {
    exec,
    parseWorkbook,
    applyImport,
    importBuffer: async (buf: ArrayBuffer) => applyImport(await parseWorkbook(buf)),
    extractDocument,
    detectBank,
    parseStatement,
    buildPlan,
    applyPlan,
    selfTest: runSelfTest,
    extractUrl: async (url: string, password?: string) => {
      const buf = await (await fetch(url)).arrayBuffer()
      return extractDocument(url.split('/').pop()!, buf, password)
    },
    parseUrl: async (url: string, password?: string) => {
      const buf = await (await fetch(url)).arrayBuffer()
      return parseStatement(await extractDocument(url.split('/').pop()!, buf, password))
    },
  }
}
