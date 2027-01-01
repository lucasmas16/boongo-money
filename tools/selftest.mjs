// Executa os autotestes de src/lib/testkit.ts sem navegador, num banco SQLite em memória.
// Uso: node tools/selftest.mjs
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const cacheDir = mkdtempSync(join(tmpdir(), 'boongo-selftest-'))
// O testkit também se expõe em `window` durante o desenvolvimento.
globalThis.window ??= globalThis

const server = await createServer({
  root,
  cacheDir,
  logLevel: 'error',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null, ws: false },
  optimizeDeps: { noDiscovery: true },
})

let failed = 1
try {
  const { runSelfTest } = await server.ssrLoadModule('/src/lib/testkit.ts')
  const report = await runSelfTest()
  for (const c of report.cases.filter((c) => !c.ok)) console.error(`FALHOU: ${c.name} (${c.detail})`)
  // Zero casos indicaria que nada foi exercitado; isso também é falha.
  failed = report.passed === 0 ? 1 : report.failed
  console.log(`Autotestes: ${report.passed} passaram, ${report.failed} falharam.`)
} catch (error) {
  console.error(error)
} finally {
  await server.close()
  rmSync(cacheDir, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
