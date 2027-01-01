// Usa o código do app atual (sem navegador) para criar e conferir cofres com dados inventados.
//   node app.mjs gerar <cofre.bgm> <esperado.json>
//   node app.mjs conferir <cofre.bgm> <esperado.json>
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const [acao, arquivo, json] = process.argv.slice(2)
globalThis.window ??= globalThis
const cacheDir = mkdtempSync(join(tmpdir(), 'cofre-'))
const servidor = await createServer({
  root: fileURLToPath(new URL('../..', import.meta.url)), cacheDir, logLevel: 'error', appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null, ws: false }, optimizeDeps: { noDiscovery: true },
})
const mod = (p) => servidor.ssrLoadModule(p)
let codigo = 0
try {
  const [db, bgm, repos, analises, meses, cripto, frases] = await Promise.all(
    ['/src/db/database.ts', '/src/lib/bgm.ts', '/src/data/repos.ts', '/src/data/analytics.ts', '/src/lib/months.ts', '/src/lib/crypto.ts', '/src/lib/recovery.ts'].map(mod))
  const retrato = () => ({
    schema: db.schemaVersion(),
    tabelas: db.tableCounts(),
    meses: Array.from({ length: 12 }, (_, i) => analises.monthCommitment(meses.addMonths(meses.currentMonth(), i))),
  })
  if (acao === 'gerar') {
    await db.createDatabase()
    const m = (n) => meses.addMonths(meses.currentMonth(), n)
    const cartao = (nome, diaFechamento, diaVencimento) => repos.saveCard({ nome, emissor: null, bandeira: null, final: null, limiteTotal: 800_000, limiteDisponivel: null, diaVencimento, melhorDiaCompra: null, diaFechamento })
    const azul = cartao('Cartão Azul', 25, 5), verde = cartao('Cartão Verde', 3, 10)
    const compra = (cardId, estabelecimento, valorParcela, inicio, total, recorrente = false) => repos.addPurchase({ cardId, estabelecimento, descricao: null, dataCompra: null, valorParcela, primeiraFatura: m(0), parcelas: total ? { inicio, total } : null, recorrente })
    compra(azul, 'Mercado Exemplo', 68_740); compra(azul, 'Notebook Fictício', 41_990, 4, 12); compra(verde, 'Geladeira Modelo', 32_900, 1, 10)
    compra(verde, 'Viagem Inventada', 57_500, 2, 6); compra(azul, 'Streaming Fictício', 3_990, 0, 0, true)
    const fixa = (descricao, valorPrevisto, mesFim = null) => repos.saveProvisioned({ descricao, accountId: null, valorPrevisto, diaVencimento: 10, recorrencia: 'mensal', valorVariavel: false, mesInicio: m(0), mesFim })
    fixa('Aluguel Exemplo', 165_000); fixa('Internet Exemplo', 11_990); fixa('Curso Inventado', 39_000, m(5))
    repos.saveIncome({ descricao: 'Salário Fictício', valorPrevisto: 620_000, mesRef: m(0), recorrente: true })
    repos.ensureMonthInstances(m(0))
    // Volume parecido com alguns anos de uso, em meses passados.
    for (let i = 1; i <= 3000; i++) repos.addPurchase({ cardId: i % 2 ? azul : verde, estabelecimento: `Loja Inventada ${i % 180}`, descricao: null, dataCompra: null, valorParcela: 1_000 + (i * 37) % 24_000, primeiraFatura: m(-1 - (i % 36)), parcelas: null, recorrente: false })
    // Sorteadas a cada geração; ficam só em esperado.json, fora do Git.
    const chave = cripto.randomBytes(32), senha = randomUUID(), frase = frases.generatePhrase()
    const { bytes } = await bgm.sealBgm(chave, await bgm.createKeyEnvelopes(chave, senha, frase), db.exportDatabase(), { schemaVersion: db.schemaVersion(), profileName: 'Cofre de teste', deviceId: 'teste', backupSeq: 1, parentHash: null })
    writeFileSync(arquivo, bytes)
    writeFileSync(json, JSON.stringify({ senha, frase, ...retrato() }, null, 1))
    console.log(`Cofre inventado: ${(bytes.length / 1024).toFixed(0)} KB`)
  } else if (acao === 'conferir') {
    const e = JSON.parse(readFileSync(json, 'utf8'))
    for (const segredo of [{ password: e.senha }, { phrase: e.frase }]) {
      const r = await bgm.openBgm(new Uint8Array(readFileSync(arquivo)), segredo)
      await db.loadDatabase(r.dbBytes)
      const agora = JSON.stringify(retrato()), antes = JSON.stringify({ schema: e.schema, tabelas: e.tabelas, meses: e.meses })
      console.log(JSON.stringify({ abriuCom: Object.keys(segredo)[0], seq: r.header.backup_seq, anterior: !!r.header.parent_hash, integridade: 'ok', igualAoEsperado: agora === antes, cartoes: db.exec('SELECT nome FROM cards ORDER BY nome').map((r) => r[0]) }))
      if (agora !== antes) { codigo = 1; console.error(agora.slice(0, 600), '\n', antes.slice(0, 600)) }
    }
  } else throw new Error('ação desconhecida')
} catch (e) { console.error(e); codigo = 1 } finally { await servidor.close(); rmSync(cacheDir, { recursive: true, force: true }) }
process.exit(codigo)
