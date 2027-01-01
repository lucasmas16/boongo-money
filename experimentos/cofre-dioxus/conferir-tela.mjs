// Abre o cofre inventado na tela em Dioxus, em tamanho de celular, confere com o app atual e mede.
// Uso: node conferir-tela.mjs [pasta-das-capturas]   (rode construir.sh antes; requer Chrome)
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const raiz = fileURLToPath(new URL('./test-output/', import.meta.url))
const fotos = process.argv[2] ?? join(raiz, 'capturas')
const baixados = join(raiz, 'baixados')
const esperado = JSON.parse(readFileSync(join(raiz, 'esperado.json'), 'utf8'))
const CHROME = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((c) => c && existsSync(c))
if (!CHROME) throw new Error('Chrome não encontrado. Informe o caminho na variável CHROME.')
mkdirSync(fotos, { recursive: true })
rmSync(baixados, { recursive: true, force: true })
mkdirSync(baixados)

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' }
const cache = new Map()
const servidor = createServer((req, res) => {
  const arquivo = normalize(join(raiz, decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html')))
  if (!arquivo.startsWith(normalize(raiz)) || !existsSync(arquivo)) return res.writeHead(404).end()
  if (!cache.has(arquivo)) cache.set(arquivo, gzipSync(readFileSync(arquivo)))
  res.writeHead(200, { 'content-type': MIME[extname(arquivo)] ?? 'application/octet-stream', 'content-encoding': 'gzip', 'cache-control': 'no-store' })
  res.end(cache.get(arquivo))
})
await new Promise((ok) => servidor.listen(0, '127.0.0.1', ok))
const base = `http://127.0.0.1:${servidor.address().port}`

const perfil = mkdtempSync(join(tmpdir(), 'cofre-tela-'))
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${perfil}`, '--no-first-run', '--hide-scrollbars', '--force-color-profile=srgb', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
const ws = new WebSocket(await new Promise((ok, erro) => {
  let s = ''
  chrome.stderr.on('data', (d) => { s += d; const m = s.match(/ws:\/\/\S+/); if (m) ok(m[0]) })
  chrome.on('exit', () => erro(new Error('Chrome encerrou.')))
}))
await new Promise((ok) => (ws.onopen = ok))
let seq = 0
const esperas = new Map(), ouvintes = new Set()
ws.onmessage = ({ data }) => {
  const m = JSON.parse(data)
  if (m.id) { const e = esperas.get(m.id); esperas.delete(m.id); m.error ? e.erro(new Error(m.error.message)) : e.ok(m.result) } else for (const o of ouvintes) o(m)
}
const enviar = (method, params = {}, sessionId) => new Promise((ok, erro) => { esperas.set(++seq, { ok, erro }); ws.send(JSON.stringify({ id: seq, method, params, sessionId })) })
const pausa = (ms) => new Promise((r) => setTimeout(r, ms))
const mediana = (l) => [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)]

async function pagina(caminho, { lento = false } = {}) {
  const { browserContextId } = await enviar('Target.createBrowserContext')
  const { targetId } = await enviar('Target.createTarget', { url: 'about:blank', browserContextId })
  const { sessionId } = await enviar('Target.attachToTarget', { targetId, flatten: true })
  const cmd = (m, p) => enviar(m, p, sessionId)
  const p = { cmd, bytes: 0, erros: [] }
  const ouvir = (m) => {
    if (m.sessionId !== sessionId) return
    if (m.method === 'Network.loadingFinished') p.bytes += m.params.encodedDataLength
    if (m.method === 'Runtime.exceptionThrown') p.erros.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text)
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') p.erros.push(m.params.args.map((a) => a.value ?? a.description).join(' '))
  }
  ouvintes.add(ouvir)
  await Promise.all([cmd('Page.enable'), cmd('Runtime.enable'), cmd('Network.enable'), cmd('DOM.enable')])
  await enviar('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: baixados, browserContextId })
  await cmd('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true })
  if (lento) {
    await cmd('Emulation.setCPUThrottlingRate', { rate: 4 })
    await cmd('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 })
  }
  p.js = async (expression) => {
    const r = await cmd('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(`${r.exceptionDetails.exception?.description}\n${p.erros.join('\n')}`)
    return r.result.value
  }
  p.ate = async (condicao, ms = 20000) => {
    const r = await p.js(`new Promise((ok) => { const fim = performance.now() + ${ms}; const v = () => { try { if (${condicao}) return ok(performance.now()) } catch {} performance.now() > fim ? ok(null) : setTimeout(v, 4) }; v() })`)
    if (r === null) throw new Error(`tempo esgotado: ${condicao}\n${p.erros.join('\n')}`)
    return r
  }
  p.arquivo = async (f) => {
    const { root } = await cmd('DOM.getDocument')
    const { nodeId } = await cmd('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' })
    await cmd('DOM.setFileInputFiles', { nodeId, files: [f] })
    await p.ate(`document.querySelector('.arquivo').textContent.includes('.bgm') && !document.querySelector('.arquivo').textContent.includes('Escolher')`)
  }
  p.senha = async (s) => { await p.js(`document.querySelector('#senha').focus(); document.querySelector('#senha').select()`); await cmd('Input.insertText', { text: s }) }
  p.foto = async (nome) => {
    await pausa(300)
    writeFileSync(join(fotos, `${nome}.png`), Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  }
  p.fim = async () => { ouvintes.delete(ouvir); await enviar('Target.disposeBrowserContext', { browserContextId }) }
  await cmd('Page.navigate', { url: base + caminho })
  return p
}

async function percorrer() {
  const p = await pagina('/dioxus/'), v = {}
  await p.ate(`document.querySelector('.salvar')`)
  await p.js(`document.querySelector('.salvar').click()`)
  v['pede o arquivo'] = await p.ate(`document.querySelector('.erro').textContent.includes('Escolha')`) > 0
  await p.arquivo(join(raiz, 'teste.bgm'))
  await p.senha('senha errada')
  await p.js(`document.querySelector('.salvar').click()`)
  await p.ate(`document.querySelector('.erro').textContent.includes('incorreta')`)
  v['senha errada: avisa e mantém o arquivo'] = await p.js(`document.querySelector('.arquivo').textContent.includes('teste.bgm') && !document.querySelector('.salvar').disabled`)
  await p.foto('1-senha-incorreta')
  await p.senha(esperado.senha)
  await p.cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
  await p.ate(`document.querySelector('.grafico')`)
  const linhas = await p.js(`[...document.querySelectorAll('[data-mes]')].map((l) => l.dataset.mes + ':' + l.dataset.valores)`)
  v['12 meses iguais aos do app atual'] = JSON.stringify(linhas) === JSON.stringify(esperado.meses.map((m) => `${m.mes}:${m.recorrentes},${m.cartoes},${m.receitaPrevista}`))
  await p.foto('2-grafico')
  // Altura de cada coluna proporcional ao valor (o desenho confere, não só a tabela).
  v['colunas proporcionais aos valores'] = await p.js(`(() => {
    const esperados = ${JSON.stringify(esperado.meses.map((m) => m.recorrentes + m.cartoes))}
    const caixas = [...document.querySelectorAll('.grafico svg [fill^="var(--c"]')].map((e) => e.getBBox())
    const xs = [...new Set(caixas.map((c) => Math.round(c.x)))].sort((a, b) => a - b)
    const alturas = xs.map((x) => { const g = caixas.filter((c) => Math.round(c.x) === x); return Math.max(...g.map((c) => c.y + c.height)) - Math.min(...g.map((c) => c.y)) })
    const escala = alturas[0] / esperados[0]
    return xs.length === 12 && alturas.every((a, i) => Math.abs(a - esperados[i] * escala) < 1)
  })()`)
  await p.js(`document.querySelectorAll('.toques button')[6].click()`)
  v['tocar no mês mostra o mês'] = await p.ate(`document.querySelectorAll('.toques button')[6].getAttribute('aria-pressed') === 'true'`) > 0
  await p.foto('3-outro-mes')
  await p.js(`document.querySelector('details').open = true; document.querySelector('details').scrollIntoView()`)
  await p.foto('4-tabela')
  v['toque com pelo menos 24 px de largura'] = await p.js(`[...document.querySelectorAll('.toques button')].every((b) => b.getBoundingClientRect().width >= 24)`)
  v['sem rolagem lateral'] = await p.js(`document.documentElement.scrollWidth <= 375`)
  await p.js(`document.querySelector('.copia').click()`)
  for (let i = 0; i < 100 && !readdirSync(baixados).some((f) => f.endsWith('.bgm')); i++) await pausa(50)
  const copia = readdirSync(baixados).find((f) => f.endsWith('.bgm'))
  const r = copia && spawnSync(process.execPath, [fileURLToPath(new URL('./app.mjs', import.meta.url)), 'conferir', join(baixados, copia), join(raiz, 'esperado.json')], { encoding: 'utf8' })
  v['app atual abre a cópia gravada no navegador'] = r?.status === 0
  if (r?.status !== 0) console.error(r?.stdout, r?.stderr)
  v['sem erros no console'] = p.erros.length === 0
  if (p.erros.length) console.error(p.erros)
  await p.fim()
  return v
}

async function medir(lento, voltas) {
  const m = { carregar: [], abrirDioxus: [], abrirAppAtual: [] }
  let kb = 0
  for (let i = 0; i < voltas; i++) {
    const p = await pagina('/dioxus/', { lento })
    m.carregar.push(await p.ate(`document.querySelector('.salvar')`))
    await pausa(100)
    kb = p.bytes / 1024
    await p.arquivo(join(raiz, 'teste.bgm'))
    await p.senha(esperado.senha)
    await p.js(`document.querySelector('.salvar').click()`)
    await p.ate(`document.querySelector('[data-ms]')`)
    m.abrirDioxus.push(+(await p.js(`document.querySelector('[data-ms]').dataset.ms`)))
    await p.fim()
    // Rede normal aqui: mede só a conta da senha e o banco, não o download da referência.
    const q = await pagina('/referencia/')
    if (lento) await q.cmd('Emulation.setCPUThrottlingRate', { rate: 4 })
    await q.ate('window.abrirReferencia')
    m.abrirAppAtual.push(await q.js(`abrirReferencia('/teste.bgm', ${JSON.stringify(esperado.senha)})`))
    await q.fim()
  }
  return { 'KB baixados (gzip)': Math.round(kb), ...Object.fromEntries(Object.entries(m).map(([k, l]) => [`ms ${k}`, Math.round(mediana(l))])) }
}

let falhou = false
try {
  const verificacoes = await percorrer()
  const r = { verificacoes, computador: await medir(false, 5), 'celular simulado': await medir(true, 3) }
  writeFileSync(join(raiz, 'resultado.json'), JSON.stringify(r, null, 2))
  console.log(JSON.stringify(r, null, 2))
  falhou = Object.values(verificacoes).includes(false)
} finally {
  const saiu = new Promise((ok) => chrome.on('exit', ok))
  await enviar('Browser.close').catch(() => {})
  await saiu
  servidor.close()
  rmSync(perfil, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
process.exit(falhou ? 1 : 0)
