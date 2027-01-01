// Executa os mesmos passos nas duas versões, em tamanho de celular, e grava capturas e medidas.
// Uso: node comparar.mjs [pasta-das-capturas]   (requer Chrome e as duas versões em test-output/)
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const raiz = fileURLToPath(new URL('./test-output/', import.meta.url))
const destino = process.argv[2] ?? join(raiz, 'capturas')
const CHROME = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium']
  .find((c) => c && existsSync(c))
if (!CHROME) throw new Error('Chrome não encontrado. Informe o caminho na variável CHROME.')
mkdirSync(destino, { recursive: true })

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' }
const servidor = createServer((req, res) => {
  const caminho = normalize(join(raiz, decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html')))
  const versao = req.headers.referer?.match(/\/(react|dioxus)\//)?.[1]
  // O Vite gera caminhos absolutos (/assets); a referência diz a qual versão pertencem.
  const arquivo = existsSync(caminho) ? caminho : join(raiz, versao ?? '', req.url)
  if (!arquivo.startsWith(normalize(raiz)) || !existsSync(arquivo)) return res.writeHead(404).end()
  res.writeHead(200, { 'content-type': MIME[extname(arquivo)] ?? 'application/octet-stream', 'content-encoding': 'gzip', 'cache-control': 'no-store' })
  res.end(gzipSync(readFileSync(arquivo)))
})
await new Promise((ok) => servidor.listen(0, '127.0.0.1', ok))
const base = `http://127.0.0.1:${servidor.address().port}`

const perfil = mkdtempSync(join(tmpdir(), 'comparar-'))
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${perfil}`, '--no-first-run', '--hide-scrollbars', '--force-color-profile=srgb', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
const enderecoWs = await new Promise((ok, erro) => {
  let s = ''
  chrome.stderr.on('data', (d) => { s += d; const m = s.match(/ws:\/\/\S+/); if (m) ok(m[0]) })
  chrome.on('exit', () => erro(new Error('Chrome encerrou.')))
})
const ws = new WebSocket(enderecoWs)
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

async function abrir(versao, { lento = false } = {}) {
  const { browserContextId } = await enviar('Target.createBrowserContext')
  const { targetId } = await enviar('Target.createTarget', { url: 'about:blank', browserContextId })
  const { sessionId } = await enviar('Target.attachToTarget', { targetId, flatten: true })
  const cmd = (m, p) => enviar(m, p, sessionId)
  const rede = { bytes: 0 }, erros = []
  const ouvir = (m) => {
    if (m.sessionId !== sessionId) return
    if (m.method === 'Network.loadingFinished') rede.bytes += m.params.encodedDataLength
    if (m.method === 'Runtime.exceptionThrown') erros.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text)
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') erros.push(m.params.args.map((a) => a.value ?? a.description).join(' '))
  }
  ouvintes.add(ouvir)
  await Promise.all([cmd('Page.enable'), cmd('Runtime.enable'), cmd('Network.enable')])
  await cmd('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true })
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true })
  if (lento) {
    await cmd('Emulation.setCPUThrottlingRate', { rate: 4 })
    await cmd('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 })
  }
  const js = async (expression) => {
    const r = await cmd('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(`${versao}: ${r.exceptionDetails.exception?.description}\n${erros.join('\n')}`)
    return r.result.value
  }
  await cmd('Page.navigate', { url: `${base}/${versao}/` })
  const pronto = await js(`new Promise((ok, erro) => { const t = setTimeout(() => erro(new Error('não carregou')), 10000); const v = () => { const b = document.querySelector('.fab'); if (b) { clearTimeout(t); requestAnimationFrame(() => ok(performance.now())) } else setTimeout(v, 4) }; v() })`)
  const p = {
    js, cmd, rede, erros, pronto,
    async tocar(seletor, texto) {
      const c = await js(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(seletor)})].find((e) => ${JSON.stringify(texto ?? '')} === '' || e.textContent.trim() === ${JSON.stringify(texto ?? '')}); if (!e) throw new Error('não achei ' + ${JSON.stringify(seletor + ' ' + (texto ?? ''))}); e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`)
      for (const type of ['mousePressed', 'mouseReleased']) await cmd('Input.dispatchMouseEvent', { type, x: c[0], y: c[1], button: 'left', clickCount: 1 })
      await pausa(40)
    },
    async digitar(texto) { for (const t of texto) { await cmd('Input.dispatchKeyEvent', { type: 'keyDown', text: t, key: t }); await cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: t }) } await pausa(30) },
    async tecla(key, code) { for (const type of ['rawKeyDown', 'keyUp']) await cmd('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code }); await pausa(40) },
    async foto(nome) {
      await pausa(450)
      const { data } = await cmd('Page.captureScreenshot', { format: 'png' })
      writeFileSync(join(destino, `${nome}-${versao}.png`), Buffer.from(data, 'base64'))
    },
    async fim() { ouvintes.delete(ouvir); await enviar('Target.disposeBrowserContext', { browserContextId }) },
  }
  return p
}

async function percorrer(versao) {
  const p = await abrir(versao)
  const v = {}
  const texto = (s) => p.js(`document.querySelector('${s}')?.textContent.replace(/\\u00a0/g, ' ') ?? null`)
  const valor = () => p.js(`document.querySelector('#valor').value.replace(/\\u00a0/g, ' ')`)
  await p.foto('1-inicio')
  await p.tocar('.fab')
  v['abre com o cursor no valor'] = await p.js(`document.activeElement.id === 'valor'`)
  await p.foto('2-formulario')
  await p.tocar('.salvar')
  v['mostra os dois erros'] = await p.js(`document.querySelectorAll('.erro').length === 2`)
  await p.foto('3-erros')
  await p.tocar('#valor')
  await p.digitar('1500')
  v['1500 vira R$ 15,00'] = (await valor()) === 'R$ 15,00'
  await p.digitar('x')
  v['letra não estraga o valor'] = (await valor()) === 'R$ 15,00'
  await p.digitar('00')
  v['150000 vira R$ 1.500,00'] = (await valor()) === 'R$ 1.500,00'
  await p.tocar('#nome')
  await p.digitar('Loja Exemplo')
  await p.tocar('.opcoes button', 'Cartão Verde')
  await p.tocar('.passo button[aria-label="Mais parcelas"]')
  await p.tocar('.passo button[aria-label="Mais parcelas"]')
  v['resumo de parcelas'] = (await texto('[data-teste=resumo]')).startsWith('3x: 1ª de R$ 500,00, demais de R$ 500,00 · fatura de ')
  v.resumo = await texto('[data-teste=resumo]')
  await p.foto('4-preenchido')
  await p.tocar('.salvar')
  v['total soma o gasto'] = (await texto('[data-teste=total]')) === 'R$ 1.780,20'
  v['foco volta ao botão'] = await p.js(`document.activeElement.className === 'fab'`)
  await p.foto('5-lancado')
  await p.tocar('.aviso button')
  v['desfazer restaura o total'] = (await texto('[data-teste=total]')) === 'R$ 280,20'
  await p.tocar('.fab')
  await p.tecla('Escape', 27)
  v['Esc fecha'] = await p.js(`!document.querySelector('.folha')`)
  v['campos com rótulo'] = await (async () => { await p.tocar('.fab'); return p.js(`[...document.querySelectorAll('input')].every((i) => i.labels.length === 1)`) })()
  v['sem rolagem lateral'] = await p.js(`document.documentElement.scrollWidth <= 375`)
  v['sem erros no console'] = p.erros.length === 0
  if (p.erros.length) v.erros = p.erros
  await p.fim()
  return v
}

async function medir(versao) {
  const abertura = [], tecla = []
  let kb = 0
  for (let i = 0; i < 5; i++) {
    const p = await abrir(versao, { lento: true })
    abertura.push(p.pronto)
    await pausa(200)
    kb = p.rede.bytes / 1024
    await p.tocar('.fab')
    await pausa(300)
    // Tempo de processamento até o próximo quadro pintado, por tecla.
    tecla.push(await p.js(`(async () => { const c = document.querySelector('#valor'); const tempos = []; const por = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; for (let i = 1; i <= 15; i++) { await new Promise(requestAnimationFrame); const t = performance.now(); por.call(c, 'R$ ' + i * 11); c.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((ok) => { const m = new MessageChannel(); m.port1.onmessage = ok; m.port2.postMessage(0) }); tempos.push(performance.now() - t) } return tempos.sort((a, b) => a - b)[7] })()`))
    await p.fim()
  }
  return { 'KB baixados (gzip)': +kb.toFixed(1), 'ms até poder usar': Math.round(mediana(abertura)), 'ms por tecla': +mediana(tecla).toFixed(1) }
}

let falhou = false
try {
  const versoes = ['react', 'dioxus'].filter((v) => existsSync(join(raiz, v, 'index.html')))
  const r = {}
  // Medidas em sequência: uma versão não pode disputar processador com a outra.
  for (const v of versoes) r[v] = { verificacoes: await percorrer(v), medidas: await medir(v) }
  writeFileSync(join(raiz, 'resultado.json'), JSON.stringify(r, null, 2))
  console.log(JSON.stringify(r, null, 2))
  falhou = Object.values(r).some((x) => Object.values(x.verificacoes).includes(false))
} finally {
  const saiu = new Promise((ok) => chrome.on('exit', ok))
  await enviar('Browser.close').catch(() => {})
  await saiu
  servidor.close()
  rmSync(perfil, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
process.exit(falhou ? 1 : 0)
