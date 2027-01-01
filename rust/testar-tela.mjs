// Usa o app novo como uma pessoa usaria, em tamanho de celular, inclusive quando algo dá errado.
// Uso: node rust/testar-tela.mjs [pasta-das-capturas]   (rode construir.mjs antes; requer Chrome e Docker)
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import * as XLSX from 'xlsx'
import { configuracao, conferirLogin, enderecoValido } from './celular.mjs'
import { DESCONHECIDA, DIFICIL, DOCUMENTOS, RESPOSTA, PLANILHAS, pdf } from './documentos.mjs'
import { enviar as mandar, fechar } from './entrada/enviar.mjs'

const aqui = fileURLToPath(new URL('./', import.meta.url))
const raiz = join(aqui, 'dist')
const saida = join(aqui, 'test-output')
const fotos = process.argv[2] ?? join(saida, 'capturas')
const baixados = join(saida, 'baixados')
const CHROME = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((c) => c && existsSync(c))
if (!CHROME) throw new Error('Chrome não encontrado. Informe o caminho na variável CHROME.')
mkdirSync(fotos, { recursive: true })
rmSync(baixados, { recursive: true, force: true })
mkdirSync(baixados)
const appAtual = (...args) => spawnSync(process.execPath, [join(aqui, 'app-atual.mjs'), ...args], { encoding: 'utf8' })
const gerado = appAtual('gerar', join(saida, 'teste.bgm'), join(saida, 'esperado.json'))
if (gerado.status !== 0) throw new Error(gerado.stderr)
const esperado = JSON.parse(readFileSync(join(saida, 'esperado.json'), 'utf8'))

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json', '.png': 'image/png' }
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

async function pagina({ lento = false, contexto, endereco = base } = {}) {
  const browserContextId = contexto ?? (await enviar('Target.createBrowserContext')).browserContextId
  const { targetId } = await enviar('Target.createTarget', { url: 'about:blank', browserContextId })
  const { sessionId } = await enviar('Target.attachToTarget', { targetId, flatten: true })
  const cmd = (m, p) => enviar(m, p, sessionId)
  const pasta = join(baixados, browserContextId)
  mkdirSync(pasta, { recursive: true })
  const p = { cmd, contexto: browserContextId, bytes: 0, erros: [] }
  const ouvir = (m) => {
    if (m.sessionId !== sessionId) return
    if (m.method === 'Network.loadingFinished') p.bytes += m.params.encodedDataLength
    if (m.method === 'Runtime.exceptionThrown') p.erros.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text)
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') p.erros.push(m.params.args.map((a) => a.value ?? a.description).join(' '))
    // Algo que a página tentou e as regras de segurança do servidor barraram.
    if (m.method === 'Log.entryAdded' && m.params.entry.source === 'security') p.erros.push(m.params.entry.text)
    if (m.method === 'Page.javascriptDialogOpening') cmd('Page.handleJavaScriptDialog', { accept: true })
  }
  ouvintes.add(ouvir)
  await Promise.all([cmd('Page.enable'), cmd('Runtime.enable'), cmd('Log.enable'), cmd('Network.enable'), cmd('DOM.enable')])
  await enviar('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: pasta, browserContextId })
  await enviar('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'], browserContextId })
  await cmd('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true })
  await cmd('Emulation.setFocusEmulationEnabled', { enabled: true })
  await cmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })
  if (lento) {
    await cmd('Emulation.setCPUThrottlingRate', { rate: 4 })
    await cmd('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 })
  }
  p.js = async (expression) => {
    const r = await cmd('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
    if (r.exceptionDetails) throw new Error(`${r.exceptionDetails.exception?.description}\n${p.erros.join('\n')}`)
    return r.result.value
  }
  p.ate = async (condicao, ms = 10000) => {
    const r = await p.js(`new Promise((ok) => { const fim = performance.now() + ${ms}; const v = () => { try { if (${condicao}) return ok(performance.now()) } catch {} performance.now() > fim ? ok(null) : setTimeout(v, 10) }; v() })`)
    if (r === null) {
      await p.foto('falha')
      throw new Error(`tempo esgotado: ${condicao}\nna tela: ${await p.js('document.body.innerText')}\n${p.erros.join('\n')}`)
    }
    return r
  }
  p.tem = (texto, ms) => p.ate(`document.body.innerText.includes(${JSON.stringify(texto)})`, ms)
  // Com uma folha aberta, só o que está nela pode ser tocado.
  p.clicar = async (texto) => {
    const botao = `[...(document.querySelector('dialog[open]') ?? document).querySelectorAll('button')].find((b) => b.getClientRects().length && b.textContent.trim().startsWith(${JSON.stringify(texto)}) && !b.disabled)`
    await p.ate(botao)
    await p.js(`(() => { const b = ${botao}; b.focus(); b.click() })()`)
  }
  p.menu = async (texto) => { await p.clicar('Menu'); await p.clicar(texto) }
  p.teclar = async (key, extra = {}) => {
    for (const type of ['keyDown', 'keyUp']) await cmd('Input.dispatchKeyEvent', { type, key, ...(key.length === 1 ? { text: type === 'keyDown' ? key : undefined } : {}), ...extra })
  }
  p.escolher = async (id, valor) => {
    await p.ate(`document.getElementById('${id}')`)
    await p.js(`(() => { const s = document.getElementById('${id}'); s.value = ${JSON.stringify(valor)}; s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  }
  p.tema = (t) => cmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: t === 'claro' ? 'light' : 'dark' }] })
  // Rolagem lateral, campos sem rótulo, botões pequenos demais para o dedo e, nos dois temas, letra miúda ou apagada na tela atual.
  p.problemas = async () => {
    const r = await p.js(`(() => {
      const raiz = document.querySelector('dialog[open]') ?? document
      const r = []
      if (document.documentElement.scrollWidth > innerWidth || raiz.scrollWidth > innerWidth) r.push('rolagem lateral')
      for (const i of raiz.querySelectorAll('input, textarea, select')) if (!i.labels.length) r.push('sem rótulo: ' + i.id)
      for (const b of raiz.querySelectorAll('button')) if (b.getClientRects().length && !b.closest('.toques') && b.getBoundingClientRect().height < (b.closest('.lateral') && matchMedia('(hover: hover) and (pointer: fine)').matches ? 37.9 : 43.9)) r.push('botão baixo: ' + b.textContent)
      return r
    })()`)
    for (const t of ['claro', 'escuro']) {
      await p.tema(t)
      r.push(...(await p.js(`(${medirContraste})()`)).map((x) => `${t}: ${x}`))
    }
    return r
  }
  p.conferirNoAppAtual = async (nome, json) => {
    rmSync(pasta, { recursive: true, force: true })
    mkdirSync(pasta)
    await p.clicar('Baixar uma cópia')
    let f
    for (let i = 0; i < 100 && !(f = readdirSync(pasta).find((f) => f.endsWith('.bgm'))); i++) await pausa(50)
    const r = appAtual('conferir', join(pasta, f), json)
    if (r.status !== 0) console.error(nome, r.stdout, r.stderr)
    return r.status === 0
  }
  p.escrever = async (id, texto) => {
    await p.ate(`document.getElementById('${id}')`)
    await p.js(`document.getElementById('${id}').focus(); document.getElementById('${id}').select()`)
    await cmd('Input.insertText', { text: texto })
  }
  p.enviarForm = () => p.js(`document.querySelector('form').requestSubmit()`)
  p.arquivo = async (f) => {
    await p.ate(`document.querySelector('input[type=file]')`)
    const { root } = await cmd('DOM.getDocument')
    const { nodeId } = await cmd('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' })
    await cmd('DOM.setFileInputFiles', { nodeId, files: [f] })
  }
  p.foto = async (nome) => {
    await pausa(200)
    writeFileSync(join(fotos, `${nome}.png`), Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  }
  p.ir = async () => { await cmd('Page.navigate', { url: `${endereco}/` }); await p.ate(`document.querySelector('main')`) }
  p.recarregar = async () => { await p.js('window.antiga = true'); await cmd('Page.reload'); await pausa(300); await p.ate(`!window.antiga && document.querySelector('main')`) }
  // Olha os arquivos direto no armazenamento, sem passar pelo app.
  p.guardados = () => p.js(`(async () => { const r = {}; try { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('boongomoney-novo'); for await (const [id, p] of d.entries()) { r[id] = []; for await (const n of p.keys()) r[id].push(n); r[id].sort().reverse() } } catch {} return r })()`)
  p.fechar = async () => { ouvintes.delete(ouvir); await enviar('Target.closeTarget', { targetId }) }
  p.fim = async () => { ouvintes.delete(ouvir); await enviar('Target.disposeBrowserContext', { browserContextId }) }
  return p
}

// Roda na página: contraste de cada texto com o fundo atrás dele (4,5:1, ou 3:1 em letra grande) e do contorno dos campos (3:1).
function medirContraste() {
  const tela = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })
  const pintar = (cores) => { tela.clearRect(0, 0, 1, 1); for (const c of cores) { tela.fillStyle = c; tela.fillRect(0, 0, 1, 1) } return tela.getImageData(0, 0, 1, 1).data }
  const luz = (cores) => { const [r, g, b] = [...pintar(cores)].map((x) => ((x /= 255) <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
  const contraste = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  const fundos = (e) => { const l = []; for (; e; e = e.parentElement) l.unshift(getComputedStyle(e).backgroundColor); return l }
  const raiz = document.querySelector('dialog[open]') ?? document.body
  const r = new Set()
  let vistos = 0
  for (const e of raiz.querySelectorAll('*')) {
    if (!e.checkVisibility() || e.closest('.so-leitor, :disabled, script')) continue
    const campo = e.matches('input:not([type=checkbox]):not([type=file]), select, textarea')
    const texto = campo ? e.value : [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data.trim()).join('')
    if (!texto && !campo) continue
    const s = getComputedStyle(e), atras = fundos(e), svg = e instanceof SVGElement
    const px = parseFloat(s.fontSize) * (svg ? e.getScreenCTM().a : 1)
    const nome = `${e.tagName.toLowerCase()}.${e.getAttribute('class') ?? ''} "${texto.slice(0, 30)}"`
    vistos++
    const c = contraste(luz([...atras, svg ? s.fill : s.color]), luz(atras))
    if (texto && c < (px >= 24 || (px >= 18.66 && s.fontWeight >= 700) ? 3 : 4.5)) r.add(`contraste ${c.toFixed(1)} em ${nome}`)
    if (texto && px < 11.9) r.add(`letra de ${px.toFixed(1)} px em ${nome}`)
    if (campo) { const b = contraste(luz([...fundos(e.parentElement), s.borderTopColor]), luz(fundos(e.parentElement))); if (b < 3) r.add(`contorno ${b.toFixed(1)} em ${nome}`) }
  }
  return vistos ? [...r] : ['nada medido']
}

const senhaNova = () => `a!${randomUUID()}`

async function percorrerCofre() {
  const p = await pagina(), v = {}
  const problemas = []
  const olhar = async (nome) => { problemas.push(...(await p.problemas())); await p.foto(nome) }

  await p.ir()
  // Um cofre do app atual no mesmo endereço não pode ser tocado.
  await p.js(`(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('boongomoney', { create: true }); const w = await (await d.getFileHandle('vaults.json', { create: true })).createWritable(); await w.write('intocado'); await w.close() })()`)

  // Criar
  await p.tem('Criar meu cofre')
  await olhar('1-primeiro-acesso')
  await p.clicar('Criar meu cofre')
  await p.ate(`document.activeElement.id === 'nome'`)
  await p.enviarForm()
  v['criar: aponta o que falta'] = await p.tem('Informe um nome.') > 0 && await p.tem('A senha ainda não cumpre') > 0
  await olhar('2-criar')
  const senha1 = senhaNova(), senha2 = senhaNova()
  await p.escrever('nome', 'Pessoa Exemplo')
  await p.escrever('senha-nova', senha1)
  await p.escrever('senha-repetida', senha1)
  await p.enviarForm()
  await p.tem('Guarde sua frase')
  const frase = await p.js(`[...document.querySelectorAll('.palavras li')].map((l) => l.lastChild.textContent.trim()).join(' ')`)
  v['frase com 12 palavras'] = frase.split(' ').length === 12
  v['nada gravado antes de guardar a frase'] = Object.keys(await p.guardados()).length === 0
  await p.clicar('Entrar')
  await p.tem('Marque que você guardou')
  await p.js(`document.querySelector('.marcar input').click()`)
  await p.clicar('Entrar')
  await p.tem('Ainda não há gastos')
  const [id1] = Object.keys(await p.guardados())
  v['cofre criado e salvo'] = (await p.guardados())[id1]?.length === 1

  // Reabrir
  await p.recarregar()
  await p.tem('Cofre de Pessoa Exemplo')
  await p.escrever('senha', 'errada')
  await p.enviarForm()
  await p.tem('Senha incorreta.')
  await olhar('3-abrir')
  await p.escrever('senha', senha1)
  await p.enviarForm()
  v['reabre com a senha depois de recarregar'] = await p.tem('Ainda não há gastos') > 0
  v['abrir sem mudar nada não cria versão'] = (await p.guardados())[id1].length === 1

  // Salvamento automático
  const renomear = async (nome) => { await p.escrever('nome', nome); await p.clicar('Mudar nome') }
  const versoes = async (id) => (await p.guardados())[id].length
  const aguardarVersoes = async (id, n, ms) => { for (const fim = Date.now() + ms; Date.now() < fim; await pausa(50)) if ((await versoes(id)) >= n) return true; return false }
  await p.menu('Cofre')
  await renomear('Nome Trocado')
  v['salva sozinho em até 4 segundos'] = await aguardarVersoes(id1, 2, 4000)
  await renomear('Nome ao Sair')
  await p.js(`Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); delete document.hidden`)
  v['esconder a aba salva na hora'] = await aguardarVersoes(id1, 3, 900)

  // Duas abas
  const q = await pagina({ contexto: p.contexto })
  await q.ir()
  await q.escrever('senha', senha1)
  await q.enviarForm()
  v['segunda aba é avisada'] = await q.tem('já está aberto em outra aba') > 0
  await p.clicar('Bloquear')
  await p.tem('Cofre de Nome ao Sair')
  await q.enviarForm()
  v['liberado ao bloquear a primeira'] = await q.tem('Ainda não há gastos') > 0
  const errosQ = q.erros
  await q.fechar()
  // O navegador solta a reserva da aba fechada um instante depois
  await p.js(`(async () => { while ((await navigator.locks.query()).held.length) await new Promise((ok) => setTimeout(ok, 30)) })()`)

  // Falha ao gravar
  await p.escrever('senha', senha1)
  await p.enviarForm()
  await p.menu('Cofre')
  await p.js(`window.original = FileSystemFileHandle.prototype.createWritable; FileSystemFileHandle.prototype.createWritable = async () => { throw new DOMException('cheio', 'QuotaExceededError') }`)
  const antesDaFalha = await versoes(id1)
  await renomear('Nome Sem Espaço')
  v['disco cheio: avisa que não salvou'] = await p.tem('Falta espaço neste aparelho', 5000) > 0
  await olhar('4-falha-ao-salvar')
  await p.clicar('Bloquear')
  await pausa(300)
  v['disco cheio: não bloqueia perdendo a mudança'] = await p.js(`!!document.querySelector('.abas')`)
  v['disco cheio: pede confirmação ao fechar'] = await p.js(`(() => { const e = new Event('beforeunload', { cancelable: true }); dispatchEvent(e); return e.defaultPrevented })()`)
  v['disco cheio: não deixa arquivo pela metade'] = (await versoes(id1)) === antesDaFalha
  await p.js(`FileSystemFileHandle.prototype.createWritable = window.original`)
  await p.clicar('Tentar de novo')
  await p.ate(`!document.body.innerText.includes('Falta espaço')`)
  v['depois da falha, salva e deixa fechar'] = await p.js(`(() => { const e = new Event('beforeunload', { cancelable: true }); dispatchEvent(e); return !e.defaultPrevented })()`)

  // Bloqueio por inatividade: adianta o relógio
  await p.js(`window.relogio = Date.now; Date.now = () => window.relogio() + 6 * 60_000`)
  v['bloqueia após 5 minutos parado'] = await p.tem('Cofre de Nome Sem Espaço', 4000) > 0

  // Recuperação
  await p.recarregar()
  await p.clicar('Esqueci a senha')
  await p.escrever('frase', frase.replace(/^\S+/, 'palavrinha'))
  await p.escrever('senha-nova', senha2)
  await p.escrever('senha-repetida', senha2)
  await p.enviarForm()
  await p.tem('Confira as 12 palavras')
  await olhar('5-recuperar')
  await p.escrever('frase', `  ${frase.toUpperCase()} `)
  await p.enviarForm()
  await p.tem('Ainda não há gastos')
  await p.clicar('Bloquear')
  await p.escrever('senha', senha1)
  await p.enviarForm()
  await p.tem('Senha incorreta.')
  await p.escrever('senha', senha2)
  await p.enviarForm()
  v['frase troca a senha'] = await p.tem('Ainda não há gastos') > 0

  // O app atual abre o cofre criado aqui
  const baixar = p.conferirNoAppAtual
  await p.menu('Cópias')
  writeFileSync(join(saida, 'criado.json'), JSON.stringify({ senha: senha2, frase }))
  v['app atual abre o cofre criado aqui'] = await baixar('criado', join(saida, 'criado.json'))

  // Versão mais nova danificada
  await p.js(`(async () => { const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('boongomoney-novo')).getDirectoryHandle('${id1}'); const nomes = []; for await (const n of d.keys()) nomes.push(n); const h = await d.getFileHandle(nomes.sort().at(-1)); const b = new Uint8Array(await (await h.getFile()).arrayBuffer()); b[b.length - 1] ^= 1; const w = await h.createWritable(); await w.write(b); await w.close() })()`)
  await p.recarregar()
  // A anterior à danificada é de antes da recuperação, mas já pede a senha nova.
  await p.escrever('senha', senha1)
  await p.enviarForm()
  v['recuperar também troca a senha das versões guardadas'] = await p.tem('Senha incorreta.') > 0
  await p.escrever('senha', senha2)
  await p.enviarForm()
  v['versão danificada: abre a anterior e avisa'] = await p.tem('estava danificada') > 0
  const nomes = (await p.guardados())[id1]
  v['versão danificada: a cópia nova fica na frente'] = +nomes[0].split('-')[0] === +nomes[1].split('-')[0] + 1

  // Importar o cofre do app atual
  await p.clicar('Bloquear')
  await p.arquivo(join(saida, 'teste.bgm'))
  await p.tem('Abrir arquivo')
  await p.escrever('senha', esperado.senha)
  await p.enviarForm()
  await p.ate(`document.querySelector('.grafico')`)
  const linhas = await p.js(`[...document.querySelectorAll('[data-mes]')].map((l) => l.dataset.mes + ':' + l.dataset.valores)`)
  v['cofre do app atual: 12 meses iguais'] = JSON.stringify(linhas) === JSON.stringify(esperado.meses.map((m) => `${m.mes}:${m.recorrentes},${m.cartoes},${m.receitaPrevista}`))
  await olhar('6-inicio')
  await p.menu('Cópias')
  v['ida e volta: app atual abre a cópia com os mesmos dados'] = await baixar('importado', join(saida, 'esperado.json'))
  const id2 = Object.keys(await p.guardados()).find((i) => i !== id1)
  await p.menu('Cofre')
  await renomear('Nome do Importado')
  await aguardarVersoes(id2, 2, 4000)
  await p.menu('Cópias')
  await p.clicar('Voltar para esta')
  await p.tem('restaurados')
  v['voltar a uma versão cria outra e mantém a anterior'] = await versoes(id2) === 3
  await olhar('7-cofre')
  await p.clicar('Bloquear')
  await p.clicar('Trocar de cofre')
  v['lista os dois cofres'] = await p.js(`document.querySelectorAll('.cofre').length === 2`)
  await olhar('8-escolher')

  v['cofres do app atual intocados'] = await p.js(`(async () => (await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('boongomoney')).getFileHandle('vaults.json')).getFile()).text())()`) === 'intocado'
  v['cofre: sem rolagem lateral, com rótulos e botões grandes'] = problemas.length === 0
  if (problemas.length) console.error(problemas)
  const erros = [...p.erros, ...errosQ]
  v['cofre: sem erros no console'] = erros.length === 0
  if (erros.length) console.error(erros)
  await p.fim()
  return v
}

const nomeMes = (d) => `${d.toLocaleDateString('pt-BR', { month: 'long' })} de ${d.getFullYear()}`

async function percorrerLancamentos() {
  const p = await pagina(), v = {}, problemas = []
  const olhar = async (nome) => { problemas.push(...(await p.problemas())); await p.foto(nome) }
  const senha = senhaNova(), hoje = new Date()
  // Fecha dia 25 e vence dia 5: depois do dia 25, a compra só é cobrada dois meses à frente.
  const mesDe = (n) => new Date(hoje.getFullYear(), hoje.getMonth() + n, 1)
  const primeira = hoje.getDate() > 25 ? 2 : 1
  const valor = () => p.js(`document.getElementById('valor').value`)
  const fechou = () => p.ate(`!document.querySelector('dialog')`)
  const enviar = async () => { await p.js(`document.querySelector('dialog form').requestSubmit()`); await fechou() }
  const linhas = () => p.js(`[...document.querySelectorAll('.lista button')].map((b) => [...b.children].map((c) => c.textContent).join('|'))`)
  const irPara = async (d) => {
    for (let i = 0; i < 40; i++) {
      const atual = await p.js(`document.querySelector('.pagina > .passo span').textContent`)
      if (atual === nomeMes(d)) return
      const [m, , a] = atual.split(' ')
      const n = Array.from({ length: 12 }, (_, i) => new Date(2026, i, 1).toLocaleDateString('pt-BR', { month: 'long' })).indexOf(m)
      await p.js(`document.querySelector('.pagina > .passo button:${new Date(+a, n, 1) < d ? 'last' : 'first'}-of-type').click()`)
      await p.ate(`document.querySelector('.pagina > .passo span').textContent !== ${JSON.stringify(atual)}`)
    }
  }

  await p.ir()
  await p.clicar('Criar meu cofre')
  await p.escrever('nome', 'Pessoa Exemplo')
  await p.escrever('senha-nova', senha)
  await p.escrever('senha-repetida', senha)
  await p.enviarForm()
  await p.tem('Guarde sua frase')
  const frase = await p.js(`[...document.querySelectorAll('.palavras li')].map((l) => l.lastChild.textContent.trim()).join(' ')`)
  await p.js(`document.querySelector('.marcar input').click()`)
  await p.clicar('Entrar')

  // Primeiro gasto: ainda não há cartão
  await p.clicar('+ Lançar')
  await p.ate(`document.activeElement.id === 'valor'`)
  await p.clicar('Cadastrar cartão')
  await p.tem('Dia do fechamento')
  await p.js(`document.querySelector('dialog form').requestSubmit()`)
  v['cartão: aponta o que falta'] = await p.tem('Escolha o banco.') > 0 && await p.tem('Informe o nome do cartão.') > 0
  await p.escrever('cartao-nome', 'Cartão Azul')
  await p.escolher('banco', 'nubank')
  await p.escrever('fechamento', '25')
  await p.escrever('vencimento', '5')
  await p.escrever('final', '1234')
  await olhar('9-cartao')
  await p.js(`document.querySelector('dialog form').requestSubmit()`)
  v['cadastra o cartão e volta ao lançamento'] = await p.ate(`document.querySelector('dialog #valor') && document.querySelector('dialog').innerText.includes('Cartão Azul')`) > 0

  // Valor
  await p.js(`document.querySelector('dialog form').requestSubmit()`)
  v['gasto: aponta o que falta'] = await p.tem('Informe o valor.') > 0 && await p.tem('Informe o lugar.') > 0
  await olhar('10-erros')
  await p.js(`document.getElementById('valor').focus()`)
  for (const t of '150000') await p.teclar(t)
  v['valor: tecla por tecla'] = await valor() === 'R$ 1.500,00'
  await p.teclar('x')
  v['valor: ignora letras'] = await valor() === 'R$ 1.500,00'
  await p.teclar('Backspace', { windowsVirtualKeyCode: 8 })
  v['valor: apaga'] = await valor() === 'R$ 150,00'
  await p.escrever('valor', '1.500')
  v['valor: 1.500 colado vira R$ 1.500,00'] = await p.ate(`document.getElementById('valor').value === 'R$ 1.500,00'`) > 0
  await p.escrever('valor', '100')
  await p.escrever('onde', 'Loja Fictícia')
  v['sugere a fatura certa'] = await p.js(`document.querySelector('dialog .passo span').textContent`) === nomeMes(mesDe(primeira))
  await p.escolher('parcelas', '3')
  v['resumo soma os centavos'] = await p.tem('3x: 1ª de R$ 33,34, demais de R$ 33,33') > 0
  await olhar('11-lancar')

  // Tocar fora não descarta o que foi preenchido
  const tocarFora = async () => { for (const type of ['mousePressed', 'mouseReleased']) await p.cmd('Input.dispatchMouseEvent', { type, x: 180, y: 8, button: 'left', clickCount: 1 }) }
  await p.js(`document.querySelector('dialog').style.maxHeight = '700px'`)
  await tocarFora()
  await pausa(200)
  v['tocar fora não perde o rascunho'] = await p.js(`!!document.querySelector('dialog[open]')`)
  await p.js(`document.getElementById('onde').focus()`)
  await p.teclar('Enter', { windowsVirtualKeyCode: 13, text: '\r' })
  await fechou()
  v['Enter lança e oferece desfazer'] = await p.tem('Gasto lançado na fatura de') > 0
  v['foco volta ao botão'] = await p.js(`document.activeElement.classList.contains('fab')`)
  await p.clicar('+ Lançar')
  await p.ate(`document.querySelector('dialog[open]')`)
  await p.teclar('Escape', { windowsVirtualKeyCode: 27 })
  await fechou()
  v['Esc fecha a folha'] = true
  await p.clicar('+ Lançar')
  await p.ate(`document.querySelector('dialog[open]')`)
  await p.js(`document.querySelector('dialog').style.maxHeight = '700px'`)
  await tocarFora()
  await fechou()
  v['tocar fora fecha a folha vazia'] = true

  // Lista, desfazer e refazer
  await p.clicar('Lançamentos')
  await irPara(mesDe(primeira))
  const d = `${String(hoje.getDate()).padStart(2, '0')}/${String(hoje.getMonth() + 1).padStart(2, '0')}`
  v['aparece na fatura'] = JSON.stringify(await linhas()) === JSON.stringify([`Loja Fictícia|R$ 33,34|Cartão Azul ${d} · 1 de 3`])
  await olhar('12-lancamentos')
  await p.clicar('Desfazer')
  await p.tem('Nenhum lançamento neste mês.')
  v['desfazer tira o lançamento'] = (await linhas()).length === 0
  const lancar = async (valor, onde, antes = async () => {}) => {
    await p.clicar('+ Lançar')
    await p.escrever('valor', valor)
    await p.escrever('onde', onde)
    await antes()
    await enviar()
  }
  await lancar('100', 'Loja Fictícia', () => p.escolher('parcelas', '3'))

  // Editar só uma, depois esta e as próximas
  await p.clicar('Loja Fictícia')
  await p.tem('Editar gasto')
  await p.escrever('valor', '40')
  await p.escrever('data', '2026-12-20')
  await p.js(`(() => { const i = document.getElementById('data'); i.value = '2026-12-20'; i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await p.escolher('categoria', await p.js(`[...document.getElementById('categoria').options].find((o) => o.text === 'Casa').value`))
  await p.clicar('Só esta')
  await olhar('13-editar')
  await enviar()
  v['edita valor, data e categoria só desta parcela'] = JSON.stringify(await linhas()) === JSON.stringify(['Loja Fictícia|R$ 40,00|Cartão Azul 20/12 · 1 de 3 · Casa'])
  await irPara(mesDe(primeira + 1))
  v['as outras parcelas ficam como estavam'] = (await linhas())[0].startsWith('Loja Fictícia|R$ 33,33|')
  await p.clicar('Loja Fictícia')
  await p.escolher('parcelas', '5')
  await p.escrever('valor', '20')
  await enviar()
  await irPara(mesDe(primeira + 4))
  v['aumenta as parcelas e muda as próximas'] = (await linhas())[0].startsWith('Loja Fictícia|R$ 20,00|') && (await linhas())[0].includes('5 de 5')

  // Segundo cartão, lembrado no lançamento seguinte
  await p.clicar('Cadastrar cartão')
  await p.escrever('cartao-nome', 'Cartão Verde')
  await p.escolher('banco', 'inter')
  await p.escrever('fechamento', '3')
  await p.escrever('vencimento', '10')
  await enviar()
  await lancar('39,90', 'Streaming Fictício', async () => { await p.clicar('Cartão Verde'); await p.js(`document.querySelector('dialog .marcar input').click()`); await p.tem('por mês, em 12 faturas') })
  await p.clicar('+ Lançar')
  v['lembra o último cartão'] = await p.ate(`document.querySelector('dialog [aria-pressed=true]') && [...document.querySelectorAll('dialog [aria-pressed=true]')].some((b) => b.textContent === 'Cartão Verde')`) > 0
  await p.clicar('✕')
  await fechou()

  // Fora do cartão
  await lancar('90', 'Pix Fictício', () => p.clicar('Pix, boleto'))
  await irPara(mesDe(0))
  v['Pix entra no mês de hoje, como pago'] = JSON.stringify((await linhas()).filter((l) => l.startsWith('Pix'))) === JSON.stringify([`Pix Fictício|R$ 90,00|${d} · pago`])
  await p.clicar('Pix Fictício')
  await p.escrever('valor', '95,5')
  await p.js(`document.querySelector('dialog .marcar input').click()`)
  await enviar()
  v['edita o Pix'] = (await linhas()).some((l) => l === `Pix Fictício|R$ 95,50|vence ${d} · a pagar`)

  // Excluir assinatura daqui em diante e desfazer
  const verde = hoje.getDate() > 3 ? 1 : 0
  await irPara(mesDe(verde + 2))
  const antes = await linhas()
  await p.clicar('Streaming Fictício')
  await p.clicar('Excluir esta e as próximas')
  await fechou()
  const semEla = (await linhas()).length === antes.length - 1
  await irPara(mesDe(verde + 3))
  const seguinteSem = !(await linhas()).some((l) => l.startsWith('Streaming'))
  await p.clicar('Desfazer')
  await p.ate(`document.querySelector('.fatura').parentElement.innerText.includes('Streaming')`)
  await irPara(mesDe(verde + 2))
  v['exclui as próximas e desfaz tudo'] = semEla && seguinteSem && JSON.stringify(await linhas()) === JSON.stringify(antes)

  // Aviso some sozinho
  await lancar('1,00', 'Banca Exemplo')
  await p.tem('Desfazer')
  v['aviso de desfazer some sozinho'] = await p.ate(`!document.querySelector('.aviso')`, 13_000) > 0

  // Tudo salvo, e igual no app atual
  await p.clicar('Bloquear')
  await p.recarregar()
  await p.escrever('senha', senha)
  await p.enviarForm()
  await p.ate(`document.querySelector('.grafico')`)
  const mesIso = (m) => `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}`
  const meses = await p.js(`[...document.querySelectorAll('[data-mes]')].map((l) => { const [recorrentes, cartoes, receitaPrevista] = l.dataset.valores.split(',').map(Number); return { mes: l.dataset.mes, cartoes, recorrentes, receitaPrevista } })`)
  // Conta feita aqui, à parte dos dois apps.
  const conta = Array.from({ length: 12 }, (_, i) => {
    const loja = i === primeira ? 4_000 : i > primeira && i <= primeira + 4 ? 2_000 : 0
    const banca = i === verde ? 100 : 0
    return { mes: mesIso(mesDe(i)), cartoes: loja + banca + (i >= verde && i < verde + 12 ? 3_990 : 0), recorrentes: i ? 0 : 9_550, receitaPrevista: 0 }
  })
  v['12 meses com os valores esperados'] = JSON.stringify(meses) === JSON.stringify(conta)
  if (!v['12 meses com os valores esperados']) console.error(meses, conta)
  await olhar('14-inicio-com-gastos')
  await p.menu('Cópias')
  writeFileSync(join(saida, 'lancado.json'), JSON.stringify({ senha, frase, meses: conta }))
  v['app atual abre os lançamentos com os mesmos 12 meses'] = await p.conferirNoAppAtual('lançado', join(saida, 'lancado.json'))

  v['lançar: sem rolagem lateral, com rótulos e botões grandes'] = problemas.length === 0
  if (problemas.length) console.error(problemas)
  v['lançar: sem erros no console'] = p.erros.length === 0
  if (p.erros.length) console.error(p.erros)
  await p.fim()
  return v
}

async function percorrerFechamento() {
  const p = await pagina(), v = {}, problemas = []
  const olhar = async (nome) => { problemas.push(...(await p.problemas())); await p.foto(nome) }
  // Sempre dia 20: as contas do cofre de teste vencem dias 5 e 10.
  await p.cmd('Page.addScriptToEvaluateOnNewDocument', { source: `{ const D = Date, h = new D(), d = new D(h.getFullYear(), h.getMonth(), 20, 12) - h; window.Date = class extends D { constructor(...a) { a.length ? super(...a) : super(D.now() + d) } static now() { return D.now() + d } } }` })
  const hoje = new Date()
  const mesDe = (n) => new Date(hoje.getFullYear(), hoje.getMonth() + n, 1)
  const reais = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/\u00a0/g, ' ')
  const mes = () => p.js(`document.querySelector('.pagina > .passo span').textContent`)
  const andar = async (n) => { for (let i = 0; i < Math.abs(n); i++) { const m = await mes(); await p.js(`document.querySelector('.pagina > .passo button:${n > 0 ? 'last' : 'first'}-of-type').click()`); await p.ate(`document.querySelector('.pagina > .passo span').textContent !== ${JSON.stringify(m)}`) } }
  const enviar = async () => { await p.js(`document.querySelector('dialog form').requestSubmit()`); await p.ate(`!document.querySelector('dialog')`) }
  const detalhes = () => p.js(`Object.fromEntries([...document.querySelectorAll('.detalhe dt')].map((t) => [t.textContent, t.nextElementSibling.textContent.replace(/\u00a0/g, ' ')]))`)
  const linha = (nome) => p.js(`[...document.querySelectorAll('.lista li')].filter((l) => l.querySelector('.nome').textContent === ${JSON.stringify(nome)}).map((l) => [l.querySelector('.valor').textContent.replace(/\u00a0/g, ' '), l.querySelector('small').textContent, l.classList.contains('pago')].join('|'))[0] ?? null`)
  const avisos = () => p.js(`[...document.querySelectorAll('.pendencias li p')].map((x) => x.textContent)`)
  const marcar = (texto) => p.js(`[...document.querySelectorAll('dialog .marcar')].find((l) => l.textContent.startsWith(${JSON.stringify(texto)})).querySelector('input').click()`)
  const curta = (dia) => `${String(dia).padStart(2, '0')}/${String(hoje.getMonth() + 1).padStart(2, '0')}`

  await p.ir()
  await p.arquivo(join(saida, 'teste.bgm'))
  await p.escrever('senha', esperado.senha)
  await p.enviarForm()
  await p.ate(`document.querySelector('.grafico')`)

  // Do gráfico para o fechamento do mês escolhido
  await p.js(`document.querySelectorAll('.toques button')[2].click()`)
  await p.clicar('Ver fechamento de')
  v['gráfico leva ao fechamento do mês escolhido'] = await mes() === nomeMes(mesDe(2))
  await p.clicar('Lançamentos')
  v['mês único: o mesmo em todas as páginas'] = await mes() === nomeMes(mesDe(2))
  await p.clicar('Voltar para')
  await p.clicar('Fechamento')
  v['volta ao mês atual'] = await mes() === nomeMes(mesDe(0))

  const m0 = esperado.meses[0]
  const d0 = await detalhes()
  v['totais iguais aos do app atual'] = d0['Faturas dos cartões'] === reais(m0.cartoes) && d0['Contas e outros gastos'] === reais(m0.recorrentes) && d0['Receitas'] === reais(m0.receitaPrevista) && d0['Falta pagar'] === reais(m0.cartoes + m0.recorrentes)
  const a0 = await avisos()
  v['lembra o que venceu, com o mês anterior'] = a0.length === 6 && a0[0].startsWith('1 conta de ') && a0[1] === `A fatura do Cartão Azul venceu em ${curta(5)}.` && a0.includes(`Internet Exemplo venceu em ${curta(10)}.`)
  await olhar('15-fechamento')

  // Pagar pelo aviso, desfazer e pagar pelo círculo
  await p.clicar('Já paguei')
  await p.tem('Fatura do Cartão Azul marcada como paga')
  v['pagar pelo aviso'] = (await avisos()).length === 5 && (await linha('Fatura Cartão Azul')).endsWith(`vence ${curta(5)} · paga|true`)
  await p.clicar('Desfazer')
  v['desfazer reabre a fatura'] = await p.ate(`document.querySelectorAll('.pendencias li').length === 6`) > 0
  await p.js(`document.querySelector('[aria-label="Internet Exemplo: paga"]').click()`)
  await p.tem('Internet Exemplo marcada como paga')
  v['círculo marca como paga'] = (await detalhes())['Falta pagar'] === reais(m0.cartoes + m0.recorrentes - 11_990)

  // Aluguel sobe daqui em diante; no mês que vem, sai só daquele mês e não volta
  await p.clicar('Aluguel Exemplo')
  await p.escrever('valor', '1.800')
  await olhar('16-editar-conta')
  await enviar()
  await andar(1)
  const subiu = (await linha('Aluguel Exemplo')).startsWith('R$ 1.800,00|')
  await p.clicar('Aluguel Exemplo')
  await p.clicar('Só este mês')
  await p.clicar('Tirar só de')
  await p.ate(`!document.querySelector('dialog')`)
  const saiu = await linha('Aluguel Exemplo') === null
  await andar(1)
  v['muda o valor daqui em diante'] = subiu && (await linha('Aluguel Exemplo')).startsWith('R$ 1.800,00|')
  await andar(-1)
  v['conta tirada do mês não volta'] = saiu && await linha('Aluguel Exemplo') === null && await p.tem('Fora deste mês (1)') > 0
  await p.js(`document.querySelector('.guardadas summary').click()`)
  await p.clicar('Colocar de volta')
  v['e pode ser colocada de volta'] = await p.ate(`!document.querySelector('.guardadas')`) > 0 && (await linha('Aluguel Exemplo')).startsWith('R$ 1.800,00|')
  await p.clicar('Desfazer')
  await p.tem('Fora deste mês (1)')

  // Encerrar daqui em diante
  await andar(1)
  await p.clicar('Curso Inventado')
  await p.clicar('Encerrar a partir de')
  await p.ate(`!document.querySelector('dialog')`)
  const semCurso = await linha('Curso Inventado') === null
  await andar(-1)
  v['encerra uma conta sem mexer no passado'] = semCurso && await linha('Curso Inventado') !== null && await p.tem('Contas encerradas (1)') > 0
  await p.clicar('Voltar para')

  // Conta que muda todo mês, lançada pelo botão de sempre
  await p.clicar('+ Lançar')
  await p.clicar('Conta fixa')
  await p.tem('Dia do vencimento (opcional)')
  await p.js(`document.querySelector('dialog form').requestSubmit()`)
  v['conta: aponta o que falta'] = await p.tem('Informe o valor.') > 0 && await p.tem('Informe o nome da conta.') > 0
  await p.escrever('valor', '200,00')
  await p.escrever('onde', 'Luz Fictícia')
  await p.escrever('dia', '22')
  await marcar('O valor muda')
  await olhar('17-conta')
  await enviar()
  v['pede o valor da conta que muda'] = (await avisos()).includes('Falta o valor de Luz Fictícia. Ela vence em 2 dias.')
  await p.js(`[...document.querySelectorAll('.pendencias button')].find((b) => b.getAttribute('aria-label').startsWith('Informar valor: Falta o valor de Luz')).click()`)
  await p.ate(`document.activeElement.id === 'valor'`)
  await p.escrever('valor', '234,10')
  await enviar()
  v['informar o valor resolve o aviso'] = !(await avisos()).some((a) => a.startsWith('Falta o valor')) && (await linha('Luz Fictícia')).startsWith('R$ 234,10|')
  await andar(1)
  v['a estimativa dos próximos meses continua'] = (await linha('Luz Fictícia')).startsWith('R$ 200,00|')
  await p.clicar('Voltar para')

  // Receita que precisa ser confirmada
  await p.clicar('Adicionar receita')
  await p.escrever('valor', '800,00')
  await p.escrever('onde', 'Aula Exemplo')
  await marcar('O valor muda')
  await olhar('18-receita')
  await enviar()
  await p.js(`(document.querySelector('.pendencias details') ?? {}).open = true`)
  await p.js(`[...document.querySelectorAll('.pendencias button')].find((b) => b.getAttribute('aria-label').startsWith('Informar valor: Confirme quanto entrou')).click()`)
  await p.escrever('valor', '760,00')
  await enviar()
  v['confirma quanto entrou'] = (await linha('Aula Exemplo')).startsWith('R$ 760,00|recebida') && !(await avisos()).some((a) => a.startsWith('Confirme'))

  // Fechar o mês anterior de uma vez
  await p.clicar('Ver ')
  v['aviso leva ao mês anterior'] = await mes() === nomeMes(mesDe(-1))
  await p.clicar('Já paguei tudo')
  await p.ate(`!document.querySelector('.pendencias')`)
  v['fecha o mês anterior de uma vez'] = (await detalhes())['Falta pagar'] === 'R$ 0,00'
  await p.clicar('Voltar para')
  v['o aviso do mês anterior some'] = !(await avisos()).some((a) => a.includes('em aberto'))
  await p.js('scrollTo(0, 520)')
  await olhar('19-contas')

  // Conta feita aqui, à parte dos dois apps
  const conta = esperado.meses.map((m, i) => ({ ...m,
    recorrentes: m.recorrentes + 15_000 - (i === 1 ? 180_000 : 0) + (i ? 20_000 : 23_410) - (i >= 2 && i <= 5 ? 39_000 : 0),
    receitaPrevista: m.receitaPrevista + (i ? 80_000 : 76_000) }))
  await p.clicar('Início')
  const meses = await p.js(`[...document.querySelectorAll('[data-mes]')].map((l) => l.dataset.mes + ':' + l.dataset.valores)`)
  v['fechamento: 12 meses com os valores esperados'] = JSON.stringify(meses) === JSON.stringify(conta.map((m) => `${m.mes}:${m.recorrentes},${m.cartoes},${m.receitaPrevista}`))
  if (!v['fechamento: 12 meses com os valores esperados']) console.error(meses, conta)
  await p.menu('Cópias')
  writeFileSync(join(saida, 'fechado.json'), JSON.stringify({ senha: esperado.senha, frase: esperado.frase, meses: conta }))
  v['app atual abre o fechamento com os mesmos 12 meses'] = await p.conferirNoAppAtual('fechado', join(saida, 'fechado.json'))

  v['fechamento: sem rolagem lateral, com rótulos e botões grandes'] = problemas.length === 0
  if (problemas.length) console.error(problemas)
  v['fechamento: sem erros no console'] = p.erros.length === 0
  if (p.erros.length) console.error(p.erros)
  await p.fim()
  return v
}

async function percorrerCartoes() {
  const p = await pagina(), v = {}, problemas = []
  const olhar = async (nome) => { problemas.push(...(await p.problemas()).map((x) => `${nome}: ${x}`)); await p.foto(nome) }
  const conferir = (nome, certo, ...visto) => { v[nome] = certo; if (!certo) console.error(nome, ...visto) }
  const limpo = (t) => t.replace(/\u00a0/g, ' ')
  const escolhido = () => p.js(`document.querySelector('.escolha-cartao [aria-pressed=true]').textContent`)
  const opcoes = () => p.js(`[...document.querySelectorAll('.escolha-cartao button')].map((b) => b.textContent).join('|')`)
  const total = async () => limpo(await p.js(`document.querySelector('.total').textContent`))
  const meses = () => p.js(`[...document.querySelectorAll('[data-mes]')].map((l) => +l.dataset.valores.split(',')[1])`)
  const centavos = (t) => +t.replace(/\D/g, '')
  await p.ir()
  await p.arquivo(join(saida, 'teste.bgm'))
  await p.escrever('senha', esperado.senha)
  await p.enviarForm()
  await p.ate(`document.querySelector('.grafico')`)
  const antes = await meses()

  // A fatura do Fechamento abre a página do cartão dela
  const somas = {}
  for (const nome of ['Cartão Azul', 'Cartão Verde']) {
    await p.clicar('Fechamento')
    const valor = limpo(await p.js(`[...document.querySelectorAll('.lista li')].find((l) => l.querySelector('.nome').textContent === 'Fatura ${nome}').querySelector('.valor').textContent`))
    await p.clicar(`Fatura ${nome}`)
    await p.ate(`document.querySelector('.escolha-cartao')`)
    conferir(`cartões: a fatura do ${nome} abre a página dele`, await escolhido() === nome && await total() === valor, await escolhido(), await total(), valor)
    somas[nome] = centavos(valor)
  }
  conferir('cartões: os dois somam o mês', somas['Cartão Azul'] + somas['Cartão Verde'] === antes[0], somas, antes[0])
  await p.clicar('Cartão Azul')
  await p.ate(`document.querySelector('.escolha-cartao [aria-pressed=true]').textContent === 'Cartão Azul'`)
  const grupos = await p.js(`[...document.querySelectorAll('.colunas > div:last-child header strong')].map((x) => x.textContent)`)
  conferir('cartões: à vista e parcelados somam a fatura', grupos.length > 0 && grupos.reduce((s, x) => s + centavos(x), 0) === somas['Cartão Azul'], grupos)
  await olhar('70-cartoes')

  // Outro mês, pela lista
  const seguinte = nomeMes(new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1))
  await p.clicar(seguinte)
  conferir('cartões: a lista leva a outro mês', await p.ate(`document.querySelector('.pagina > .passo span').textContent === ${JSON.stringify(seguinte)}`) > 0 && await escolhido() === 'Cartão Azul')
  await p.cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
  await pausa(100)
  await olhar('71-largo-cartoes')
  await p.cmd('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true })

  // Nos lançamentos, os dois cartões e o que é fora deles ficam em uma lista só, por data
  await p.clicar('Lançamentos')
  await p.clicar('Voltar para')
  await p.ate(`document.querySelectorAll('.etiqueta').length`)
  const lista = await p.js(`[...document.querySelectorAll('.lista li')].map((l) => ({ valor: l.querySelector('.valor').textContent, cartao: l.querySelector('.etiqueta')?.textContent ?? '', texto: l.querySelector('small').textContent }))`)
  const soma = (l) => l.reduce((s, x) => s + centavos(x.valor) * (/^[-−]/.test(x.valor) ? -1 : 1), 0)
  conferir('lançamentos: uma lista só, com o cartão em cada gasto', await p.js(`document.querySelectorAll('.lista').length`) === 1 && ['Cartão Azul', 'Cartão Verde'].every((n) => soma(lista.filter((x) => x.cartao === n)) === somas[n]), lista)
  conferir('lançamentos: o total é a soma da lista', centavos(await p.js(`document.querySelector('.fatura header strong').textContent`)) === soma(lista))
  // Datas fora de ordem, em dois cartões e num Pix; sem data fica no fim
  const dia10 = (n) => { const x = new Date(new Date().getFullYear(), new Date().getMonth() - n, 10); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-10` }
  const br = (iso) => iso.split('-').reverse().join('/')
  for (const [nome, n] of [['Mercado Exemplo', 1], ['Viagem Inventada', 2], ['Notebook Fictício', 15]]) {
    await p.clicar(nome)
    await p.ate(`document.getElementById('data')`)
    await p.js(`(() => { const i = document.getElementById('data'); i.value = '${dia10(n)}'; i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    await p.js(`document.querySelector('dialog form').requestSubmit()`)
    await p.ate(`!document.querySelector('dialog')`)
  }
  await p.clicar('+ Lançar')
  await p.escrever('valor', '12')
  await p.escrever('onde', 'Pix Fictício')
  await p.clicar('Pix, boleto')
  await p.js(`document.querySelector('dialog form').requestSubmit()`)
  await p.ate(`!document.querySelector('dialog')`)
  const ordem = await p.js(`[...document.querySelectorAll('.lista li')].map((l) => l.querySelector('.nome').textContent + '|' + (l.querySelector('small').textContent.match(/\\d\\d\\/[\\d/]+/)?.[0] ?? '') + '|' + (l.querySelector('.etiqueta')?.textContent ?? ''))`)
  const hojeBr = `${String(new Date().getDate()).padStart(2, '0')}/${String(new Date().getMonth() + 1).padStart(2, '0')}`
  conferir('lançamentos: em ordem de data, com o ano na compra antiga', JSON.stringify(ordem) === JSON.stringify([`Notebook Fictício|${br(dia10(15))}|Cartão Azul`, `Viagem Inventada|${br(dia10(2)).slice(0, 5)}|Cartão Verde`, `Mercado Exemplo|${br(dia10(1)).slice(0, 5)}|Cartão Azul`, `Pix Fictício|${hojeBr}|`, 'Geladeira Modelo||Cartão Verde', 'Streaming Fictício||Cartão Azul']), ordem)
  conferir('lançamentos: diz quando a compra está sem data', await p.js(`[...document.querySelectorAll('.lista small')].filter((x) => x.textContent.includes('sem data')).length`) === 2)

  // Cada cartão com a sua cor, que dá para trocar
  const cores = () => p.js(`Object.fromEntries([...document.querySelectorAll('.lista .etiqueta')].map((x) => [x.textContent, x.className.split('cor-')[1]]))`)
  const antesDaCor = await cores()
  await olhar('75-lancamentos')
  await p.menu('Cartões')
  await p.clicar('Cartão Azul')
  await p.clicar('Editar ou remover cartão')
  conferir('cor: o cadastro mostra a cor em uso', (await p.js(`document.querySelector('dialog [aria-label="Cor da etiqueta"] [aria-pressed=true]').textContent`)).toLowerCase() === antesDaCor['Cartão Azul'], antesDaCor)
  await p.clicar('Turquesa')
  await p.escolher('banco', 'nubank')
  await olhar('77-cor-do-cartao')
  await p.js(`document.querySelector('dialog form').requestSubmit()`)
  await p.ate(`!document.querySelector('dialog')`)
  await p.clicar('Lançamentos')
  const depoisDaCor = await cores()
  conferir('cor: cada cartão começa com uma, e a escolhida vale', antesDaCor['Cartão Azul'] !== antesDaCor['Cartão Verde'] && depoisDaCor['Cartão Azul'] === 'turquesa' && depoisDaCor['Cartão Verde'] !== 'turquesa', antesDaCor, depoisDaCor)
  // As oito cores, nos dois temas
  await p.js(`(() => { const s = document.createElement('small'); s.id = 'todas'; for (const c of ['roxo', 'laranja', 'azul', 'verde', 'rosa', 'amarelo', 'turquesa', 'vermelho']) { const e = document.createElement('span'); e.className = 'etiqueta cor-' + c; e.textContent = c; s.append(e) } document.querySelector('.unica').prepend(s) })()`)
  await olhar('78-todas-as-cores')
  await p.js(`document.getElementById('todas').remove()`)
  await p.cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
  await p.js('scrollTo(0, 0)')
  await olhar('76-largo-lancamentos')
  await p.cmd('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true })
  await p.menu('Cartões')
  await p.ate(`document.querySelector('.escolha-cartao')`)

  // Arquivar mantém os gastos; desfazer volta
  await p.clicar('Cartão Azul')
  await p.clicar('Editar ou remover cartão')
  await p.clicar('Remover cartão')
  await p.tem('Apagar tira tudo')
  conferir('remover: diz quantos gastos saem antes de apagar', /Este cartão tem \d+ gastos, de .+ a .+\./.test(await p.js(`document.querySelector('dialog').innerText`)), await p.js(`document.querySelector('dialog').innerText`))
  conferir('remover: as opções ficam à vista', await p.js(`[...document.querySelectorAll('dialog button')].filter((b) => /^(Apagar cartão|Só arquivar)/.test(b.textContent)).map((b) => b.getBoundingClientRect()).filter((r) => r.top >= 0 && r.bottom <= innerHeight).length === 2`))
  await olhar('72-remover-cartao')
  await p.clicar('Só arquivar')
  await p.tem('(arquivado)')
  await p.clicar('Início')
  conferir('remover: arquivar não muda os meses', JSON.stringify(await meses()) === JSON.stringify(antes))

  // O arquivado também pode ser apagado, com tudo
  await p.menu('Cartões')
  await p.clicar('Cartão Azul (arquivado)')
  await p.clicar('Editar ou remover cartão')
  await p.clicar('Remover cartão')
  await p.clicar('Apagar cartão e')
  await p.tem('gastos apagados')
  conferir('remover: o cartão sai da lista', await opcoes() === 'Cartão Verde', await opcoes())
  await p.clicar('Início')
  const semAzul = await meses()
  conferir('remover: os gastos saem de todos os meses', semAzul[0] === somas['Cartão Verde'] && semAzul.every((x, i) => x <= antes[i]) && semAzul.at(-1) < antes.at(-1), semAzul, antes)
  await p.clicar('Desfazer')
  conferir('remover: desfazer devolve tudo', await p.ate(`+document.querySelector('[data-mes]').dataset.valores.split(',')[1] === ${antes[0]}`) > 0 && JSON.stringify(await meses()) === JSON.stringify(antes))

  // Sem gastos, sai direto; sem cartão nenhum, a página explica
  await p.menu('Cartões')
  for (const nome of ['Cartão Azul', 'Cartão Verde']) {
    await p.clicar(nome)
    await p.clicar('Editar ou remover cartão')
    await p.clicar('Remover cartão')
    await p.clicar('Apagar cartão e')
    await p.ate(`!document.querySelector('dialog')`)
  }
  conferir('cartões: sem nenhum, explica o que fazer', await p.tem('Nenhum cartão ainda') > 0)
  await olhar('73-sem-cartao')
  conferir('cartões: visual em ordem', problemas.length === 0, problemas)
  conferir('cartões: sem erros no console', p.erros.length === 0, p.erros)
  await p.fim()
  return v
}

async function percorrerBusca() {
  const p = await pagina(), v = {}, problemas = []
  const olhar = async (nome) => { problemas.push(...(await p.problemas())); await p.foto(nome) }
  const hoje = new Date()
  const mesIso = (n) => { const d = new Date(hoje.getFullYear(), hoje.getMonth() + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` }
  const reais = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/\u00a0/g, ' ')
  const achados = () => p.js(`(() => { const s = document.querySelector('.achados'); const t = (x) => x.textContent.replace(/\u00a0/g, ' '); return { titulo: t(s.querySelector('h3')), somas: Object.fromEntries([...s.querySelectorAll('dt')].map((d) => [t(d), t(d.nextElementSibling)])), linhas: [...s.querySelectorAll('.lista > li')].map((l) => { const b = l.querySelector('summary, button'); return [...b.children].map(t).join('|') }) } })()`)
  const buscar = async (texto) => { await p.escrever('busca', texto); await p.ate(`document.querySelector('.achados')`); await pausa(60); return achados() }
  // As mesmas compras que app-atual.mjs grava, somadas aqui.
  const compras = []
  const serie = (nome, valor, n) => { for (let i = 0; i < n; i++) compras.push({ nome, valor, mes: mesIso(i), cartao: ['Geladeira Modelo', 'Viagem Inventada'].includes(nome) ? 'verde' : 'azul' }) }
  serie('Mercado Exemplo', 68_740, 1); serie('Notebook Fictício', 41_990, 9); serie('Geladeira Modelo', 32_900, 10); serie('Viagem Inventada', 57_500, 5); serie('Streaming Fictício', 3_990, 12)
  for (let i = 1; i <= 3000; i++) compras.push({ nome: `Loja Inventada ${i % 180}`, valor: 1_000 + (i * 37) % 24_000, mes: mesIso(-1 - (i % 36)), cartao: i % 2 ? 'azul' : 'verde' })
  const soma = (serve) => compras.filter(serve).reduce((s, c) => s + c.valor, 0)
  const n = (serve) => `${compras.filter(serve).length} lançamentos`

  await p.ir()
  await p.arquivo(join(saida, 'teste.bgm'))
  await p.escrever('senha', esperado.senha)
  await p.enviarForm()
  await p.ate(`document.querySelector('.grafico')`)
  const antes = await p.js('performance.now()')
  await p.clicar('Buscar')
  v['busca abre com o campo pronto para digitar'] = await p.ate(`document.activeElement.id === 'busca'`) - antes < 2000
  v['busca vazia não despeja o cofre inteiro'] = await p.js(`!document.querySelector('.achados')`)

  // Nome, sem acento e em qualquer ordem
  let a = await buscar('inventada LOJA')
  const loja = (c) => c.nome.startsWith('Loja')
  v['acha em todos os meses e soma certo'] = a.titulo === n(loja) && a.somas['Gastos até este mês'] === reais(soma(loja)) && a.linhas.length === 30
  await p.clicar('Mostrar mais')
  v['mostra mais aos poucos'] = await p.ate(`document.querySelectorAll('.achados .lista > li').length === 60`) > 0
  const t = await p.js(`(async () => { const c = document.getElementById('busca'); const i = performance.now(); c.value = 'inventada'; c.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((ok) => requestAnimationFrame(() => setTimeout(ok))); return performance.now() - i })()`)
  v['responde a cada letra sem travar'] = t < 200
  a = await buscar('ficticio')
  const fic = (c) => c.nome.endsWith('Fictício')
  v['parcelas da mesma compra ficam juntas'] = a.linhas.some((l) => l.startsWith(`Notebook Fictício|${reais(41_990 * 9)}|9 meses, de `)) && a.linhas.some((l) => l.startsWith('Salário Fictício|')) &&
    a.somas['Gastos até este mês'] === reais(45_980) && a.somas['Gastos nos próximos meses'] === reais(soma(fic) - 45_980)
  await olhar('20-busca')

  // Editar a partir da busca
  await p.js(`[...document.querySelectorAll('.achados summary')].find((s) => s.textContent.startsWith('Notebook')).click()`)
  await p.js(`[...document.querySelectorAll('.achados details[open] button')][1].click()`)
  await p.tem('Editar gasto')
  await p.clicar('Só esta')
  await p.escrever('valor', '500,00')
  await p.js(`document.querySelector('dialog form').requestSubmit()`)
  await p.ate(`!document.querySelector('dialog')`)
  a = await achados()
  v['editar pela busca atualiza o resultado'] = a.linhas.some((l) => l.startsWith(`Notebook Fictício|${reais(41_990 * 8 + 50_000)}|`))
  await pausa(300)
  await olhar('21-busca-aberta')
  await p.clicar('Desfazer')
  v['e desfazer volta'] = await p.ate(`document.querySelector('.achados').textContent.includes(${JSON.stringify(reais(41_990 * 9))}.replace(' ', '\\u00a0')) || document.querySelector('.achados').textContent.includes(${JSON.stringify(reais(41_990 * 9))})`) > 0

  // Valor
  a = await buscar('575')
  v['acha pelo valor'] = a.linhas.some((l) => l.startsWith('Viagem Inventada|'))
  a = await buscar('xyz')
  v['diz quando não acha'] = a.titulo === 'Nada encontrado' && a.linhas.length === 0

  // Filtros
  await buscar('cartao verde')
  await p.clicar('Ver Cartão Verde')
  await pausa(80)
  a = await achados()
  const verde = (c) => c.cartao === 'verde'
  v['sugere o filtro do cartão digitado'] = a.titulo === n(verde) && await p.js(`document.querySelector('.mais summary').textContent === 'Filtros: Cartão Verde'`)
  await p.js(`document.querySelector('.mais').open = true`)
  await p.escolher('busca-periodo', '3')
  await pausa(80)
  a = await achados()
  const recente = (c) => verde(c) && c.mes >= mesIso(-2) && c.mes <= mesIso(0)
  v['cartão e período juntos'] = a.titulo === n(recente) && a.somas['Gastos até este mês'] === reais(soma(recente)) && !a.somas['Gastos nos próximos meses']
  await p.escolher('busca-periodo', 'escolher')
  await p.ate(`document.querySelector('[aria-label="De"] .passo')`)
  await p.js(`document.querySelector('[aria-label="Até"] .passo button:last-of-type').click()`)
  await pausa(80)
  a = await achados()
  const dois = (c) => verde(c) && c.mes >= mesIso(0) && c.mes <= mesIso(1)
  v['escolhe os meses'] = a.titulo === n(dois) && a.somas['Gastos nos próximos meses'] === reais(soma((c) => verde(c) && c.mes === mesIso(1)))
  v['mostra os filtros em uso'] = /^Filtros: Cartão Verde, [a-z]{3}\/\d{4} a [a-z]{3}\/\d{4}$/.test(await p.js(`document.querySelector('.mais summary').textContent`))
  await olhar('22-busca-filtros')
  await p.escolher('busca-onde', '')
  await p.escolher('busca-periodo', '')
  await p.escolher('busca-categoria', 'nenhuma')
  await pausa(80)
  // Nada tem categoria neste cofre: todas as compras e as contas (12 de aluguel, 12 de internet e 6 do curso), sem as receitas.
  v['filtra por categoria'] = (await achados()).titulo === `${compras.length + 30} lançamentos`

  // Trocar de página guarda a busca; bloquear apaga
  await p.clicar('Lançamentos')
  await p.clicar('Buscar')
  v['a busca continua ao trocar de página'] = await p.ate(`document.querySelector('.achados')`) > 0
  await p.clicar('Limpar busca')
  v['limpa a busca'] = await p.ate(`!document.querySelector('.achados')`) > 0
  await buscar('mercado')
  await p.clicar('Bloquear')
  await p.escrever('senha', esperado.senha)
  await p.enviarForm()
  await p.clicar('Buscar')
  v['bloquear apaga o que foi buscado'] = await p.js(`document.getElementById('busca').value === '' && !document.querySelector('.achados')`)
  await p.cmd('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 2, mobile: true })
  await buscar('ficticio')
  problemas.push(...(await p.problemas()).map((x) => `320 px: ${x}`))

  v['busca: sem rolagem lateral, com rótulos e botões grandes'] = problemas.length === 0
  if (problemas.length) console.error(problemas)
  v['busca: sem erros no console'] = p.erros.length === 0
  if (p.erros.length) console.error(p.erros)
  await p.fim()
  return v
}

async function percorrerAjustes() {
  const p = await pagina(), v = {}, problemas = []
  const olhar = async (nome) => { problemas.push(...(await p.problemas())); await p.foto(nome) }
  const senha1 = senhaNova(), senha2 = senhaNova()
  const enviar = () => p.js(`document.querySelector('dialog form').requestSubmit()`)
  const fechou = () => p.ate(`!document.querySelector('dialog')`)
  const palavras = () => p.js(`[...document.querySelectorAll('.palavras li')].map((l) => l.lastChild.textContent.trim()).join(' ')`)
  const versoes = async () => Object.values(await p.guardados())[0]?.length ?? 0
  const aguardar = async (n) => { for (const fim = Date.now() + 5000; Date.now() < fim; await pausa(50)) if ((await versoes()) >= n) return true; return false }
  const abrir = async (senha) => { await p.escrever('senha', senha); await p.enviarForm() }

  await p.ir()
  await p.clicar('Criar meu cofre')
  await p.escrever('nome', 'Pessoa Exemplo')
  await p.escrever('senha-nova', senha1)
  await p.escrever('senha-repetida', senha1)
  await p.enviarForm()
  await p.tem('Guarde sua frase')
  const frase1 = await palavras()
  await p.js(`document.querySelector('.marcar input').click()`)
  await p.clicar('Entrar')

  // Primeiros passos
  v['cofre novo mostra os primeiros passos'] = await p.tem('0 de 4') > 0
  await p.clicar('Informar o que você recebe')
  await p.escrever('onde', 'Salário Fictício')
  await p.escrever('valor', '3.000,00')
  await enviar()
  await fechou()
  v['passo feito fica marcado'] = await p.tem('1 de 4') > 0 && await p.js(`document.querySelectorAll('.passos .feito').length === 1`)
  await olhar('23-passos')
  await p.clicar('Não preciso disso')
  await p.ate(`!document.querySelector('.passos')`)
  await p.clicar('Desfazer')
  v['dispensar os passos pode ser desfeito'] = await p.tem('1 de 4') > 0
  await p.clicar('Cadastrar as contas')
  await p.escrever('onde', 'Aluguel Exemplo')
  await p.escrever('valor', '1.000,00')
  await enviar()
  await fechou()
  await p.clicar('Cadastrar um cartão')
  await p.escrever('cartao-nome', 'Cartão Azul')
  await p.escolher('banco', 'nubank')
  await p.escrever('fechamento', '25')
  await p.escrever('vencimento', '5')
  await enviar()
  await fechou()
  await p.tem('3 de 4')
  await p.clicar('Lançar um gasto')
  await p.escrever('valor', '50,00')
  await p.escrever('onde', 'Loja Fictícia')
  await enviar()
  await fechou()
  v['com tudo feito, os passos somem e fica o gráfico'] = await p.ate(`!document.querySelector('.passos') && document.querySelector('.grafico')`) > 0

  // Menu
  await p.clicar('Menu')
  v['menu em grupos'] = await p.js(`[...document.querySelectorAll('.cartao h3')].map((h) => h.textContent).join('|')`) === 'Dia a dia|Planejamento|Seu dinheiro|Ajustes'
  await olhar('24-menu')

  // Trocar a senha
  await aguardar(2)
  await p.menu('Cofre')
  await olhar('25-cofre')
  await p.clicar('Trocar senha')
  await p.escrever('senha', 'errada')
  await p.escrever('senha-nova', senha2)
  await p.escrever('senha-repetida', senha2)
  await enviar()
  v['troca de senha confere a atual'] = await p.tem('Senha atual incorreta.') > 0
  await olhar('26-senha')
  await p.escrever('senha', senha1)
  await enviar()
  v['troca a senha'] = await p.tem('Senha trocada.') > 0
  v['a troca fecha a folha e não perde versões'] = await p.js(`!document.querySelector('dialog')`) && await versoes() >= 3
  await p.clicar('Entendi')

  // Nova frase
  await p.clicar('Gerar nova frase')
  await p.escrever('senha', senha2)
  await enviar()
  await p.ate(`document.querySelectorAll('dialog .palavras li').length === 12`)
  const frase2 = await palavras()
  await enviar()
  await p.tem('Marque que você guardou')
  problemas.push(...(await p.problemas()))
  await p.js(`document.querySelector('dialog .marcar input').click()`)
  await enviar()
  v['gera outra frase'] = await p.tem('Frase trocada.') > 0 && frase1 !== frase2
  await p.clicar('Entendi')

  // As versões antigas, no disco, também passam a pedir a senha nova
  const abreTodas = async (segredo) => {
    const id = Object.keys(await p.guardados())[0]
    const chaves = await p.js(`(async () => { const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('boongomoney-novo')).getDirectoryHandle('${id}'); const r = []; for await (const h of d.values()) { const b = await (await h.getFile()).arrayBuffer(); const n = new DataView(b).getUint32(4, true); r.push(JSON.parse(new TextDecoder().decode(b.slice(8, 8 + n))).keys[${JSON.stringify(segredo)}].data) } return r })()`)
    return chaves.length > 2 && new Set(chaves).size === 1
  }
  v['versões guardadas pedem a senha e a frase novas'] = await abreTodas('pw') && await abreTodas('phrase')
  await p.clicar('Bloquear')
  await abrir(senha1)
  v['a senha antiga não abre mais'] = await p.tem('Senha incorreta.') > 0
  await abrir(senha2)
  await p.ate(`document.querySelector('.grafico')`)

  // Restaurar o arquivo de outro cofre
  await p.menu('Cópias')
  const linhasAntes = await p.js(`document.querySelectorAll('.versoes li').length`)
  await p.arquivo(join(saida, 'teste.bgm'))
  await p.tem('Este arquivo tem outra senha')
  await p.escrever('senha', senha2)
  await enviar()
  v['restaurar: pede a senha do arquivo'] = await p.tem('Esta não é a senha do arquivo.') > 0
  await p.escrever('senha', esperado.senha)
  await enviar()
  v['restaurar: mostra o que há em cada lado antes de trocar'] = await p.tem('Hoje neste cofre') > 0 && /No arquivo3\d{3} lançamentosHoje neste cofre1 lançamento/.test(await p.js(`document.querySelector('dialog .detalhe').textContent`))
  await olhar('27-restaurar')
  await p.clicar('Substituir os dados')
  v['restaura o arquivo'] = await p.tem('Dados do arquivo restaurados', 20000) > 0
  v['os dados de antes ficam nas versões'] = await p.ate(`document.querySelectorAll('.versoes li').length > ${linhasAntes}`) > 0
  await p.clicar('Início')
  const meses = await p.js(`[...document.querySelectorAll('[data-mes]')].map((l) => l.dataset.mes + ':' + l.dataset.valores)`)
  v['restaurado: 12 meses iguais aos do arquivo'] = JSON.stringify(meses) === JSON.stringify(esperado.meses.map((m) => `${m.mes}:${m.recorrentes},${m.cartoes},${m.receitaPrevista}`))
  await p.menu('Cópias')
  writeFileSync(join(saida, 'ajustes.json'), JSON.stringify({ ...esperado, senha: senha2, frase: frase2 }))
  v['app atual abre com a senha nova e os dados restaurados'] = await p.conferirNoAppAtual('ajustes', join(saida, 'ajustes.json'))
  await p.arquivo(join(saida, 'esperado.json'))
  v['restaurar: recusa o que não é cofre'] = await p.tem('não é um cofre BoongoMoney') > 0
  await p.clicar('✕')
  await fechou()
  await p.clicar('Voltar para esta')
  await p.tem('restaurados. A versão de antes')

  // Apagar
  await p.menu('Cofre')
  await p.js(`document.querySelector('.apagar').open = true`)
  await p.clicar('Apagar para sempre')
  v['apagar pede confirmação'] = await p.tem('Digite apagar para confirmar.') > 0 && await versoes() > 0
  await p.js(`document.querySelector('.apagar button').scrollIntoView({ block: 'center' })`)
  await olhar('28-apagar')
  await p.escrever('apagar', 'Apagar')
  await p.clicar('Apagar para sempre')
  await p.tem('Criar meu cofre')
  await pausa(2000)
  v['apaga o cofre e ele não volta'] = Object.keys(await p.guardados()).length === 0

  // Apagar um cofre sem ter a senha
  await p.arquivo(join(saida, 'teste.bgm'))
  await p.tem('Abrir arquivo')
  await abrir(esperado.senha)
  await p.ate(`document.querySelector('.grafico')`)
  v['cofre em uso não mostra os primeiros passos'] = await p.js(`!document.querySelector('.passos')`)
  await p.clicar('Bloquear')
  await p.clicar('Esqueci a senha')
  await p.js(`document.querySelector('.apagar').open = true`)
  problemas.push(...(await p.problemas()))
  await p.escrever('apagar', 'apagar')
  await p.clicar('Apagar para sempre')
  await p.tem('Criar meu cofre')
  v['apaga um cofre sem ter a senha nem a frase'] = Object.keys(await p.guardados()).length === 0

  v['ajustes: sem rolagem lateral, com rótulos e botões grandes'] = problemas.length === 0
  if (problemas.length) console.error(problemas)
  v['ajustes: sem erros no console'] = p.erros.length === 0
  if (p.erros.length) console.error(p.erros)
  await p.fim()
  return v
}

async function percorrerPlanejamento() {
  const p = await pagina(), v = {}, problemas = []
  const olhar = async (nome) => { problemas.push(...(await p.problemas())); await p.foto(nome) }
  // Sempre dia 20, antes do fechamento do cartão: a compra de hoje entra na fatura deste mês.
  await p.cmd('Page.addScriptToEvaluateOnNewDocument', { source: `{ const D = Date, h = new D(), d = new D(h.getFullYear(), h.getMonth(), 20, 12) - h; window.Date = class extends D { constructor(...a) { a.length ? super(...a) : super(D.now() + d) } static now() { return D.now() + d } } }` })
  const hoje = new Date()
  const mesDe = (n) => new Date(hoje.getFullYear(), hoje.getMonth() + n, 1)
  const chave = (n) => `${mesDe(n).getFullYear()}-${String(mesDe(n).getMonth() + 1).padStart(2, '0')}`
  const enviar = async () => { await p.js(`document.querySelector('dialog form').requestSubmit()`); await p.ate(`!document.querySelector('dialog')`) }
  const limpo = (t) => t.replace(/\u00a0/g, ' ')
  const linhas = async () => (await p.js(`[...document.querySelectorAll('.lista li')].filter((l) => l.querySelector('.nome')).map((l) => ['.nome', '.valor', 'small'].map((s) => l.querySelector(s)?.textContent ?? '').join('|'))`)).map(limpo)
  const linha = async (nome) => (await linhas()).find((l) => l.startsWith(`${nome}|`)) ?? ''
  const detalhes = async () => JSON.parse(limpo(await p.js(`JSON.stringify(Object.fromEntries([...document.querySelectorAll('.detalhe dt')].map((t) => [t.textContent, t.nextElementSibling.textContent])))`)))
  const total = async () => limpo(await p.js(`document.querySelector('.total').textContent`))
  const marcar = (texto) => p.js(`[...document.querySelectorAll('dialog .marcar')].find((l) => l.textContent.startsWith(${JSON.stringify(texto)})).querySelector('input').click()`)
  const andarNaFolha = async (n) => { for (let i = 0; i < Math.abs(n); i++) { await p.js(`document.querySelector('dialog .passo button:${n > 0 ? 'last' : 'first'}-of-type').click()`); await pausa(60) } }
  const proximoMes = async () => { const m = await p.js(`document.querySelector('.pagina > .passo span').textContent`); await p.js(`document.querySelector('.pagina > .passo button:last-of-type').click()`); await p.ate(`document.querySelector('.pagina > .passo span').textContent !== ${JSON.stringify(m)}`) }
  const categoria = (nome) => p.js(`(() => { const s = document.getElementById('categoria'); s.value = [...s.options].find((o) => o.textContent === ${JSON.stringify(nome)}).value; s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  const gasto = async (onde, valor, { assinatura = false, fatura = 0 } = {}) => {
    await p.clicar('+ Lançar')
    await p.escrever('valor', valor)
    await p.escrever('onde', onde)
    if (assinatura) await marcar('Repete todo mês')
    await andarNaFolha(fatura)
    await enviar()
  }

  const senha = senhaNova()
  await p.ir()
  await p.clicar('Criar meu cofre')
  await p.escrever('nome', 'Pessoa Exemplo')
  await p.escrever('senha-nova', senha)
  await p.escrever('senha-repetida', senha)
  await p.enviarForm()
  await p.tem('Guarde sua frase')
  const frase = await p.js(`[...document.querySelectorAll('.palavras li')].map((l) => l.lastChild.textContent.trim()).join(' ')`)
  await p.js(`document.querySelector('.marcar input').click()`)
  await p.clicar('Entrar')
  await p.clicar('Cadastrar um cartão')
  await p.escrever('cartao-nome', 'Cartão Azul')
  await p.escolher('banco', 'nubank')
  await p.escrever('fechamento', '25')
  await p.escrever('vencimento', '28')
  await enviar()

  // Conta do ano
  await p.menu('Contas fixas')
  v['planejamento: página vazia explica o que fazer'] = await p.tem('divide por 12') > 0 && await total() === 'R$ 0,00'
  await p.clicar('Adicionar conta do ano')
  await p.escrever('valor', '1.200,00')
  await p.escrever('onde', 'IPVA Exemplo')
  await p.escrever('dia', '10')
  await andarNaFolha(2)
  v['conta do ano: o resumo diz o mês'] = limpo(await p.js(`document.querySelector('dialog .resumo').textContent`)).startsWith('R$ 1.200,00 todo ano em ')
  await olhar('29-conta-do-ano')
  await enviar()
  const ipva = await linha('IPVA Exemplo')
  v['conta do ano: mostra quando vence e quanto separar'] = ipva === `IPVA Exemplo|R$ 1.200,00|vence 10/${chave(2).slice(5)}/${chave(2).slice(0, 4)} · R$ 100,00 por mês` && (await detalhes())['Separar para as contas do ano'] === 'R$ 100,00'
  if (!v['conta do ano: mostra quando vence e quanto separar']) console.error(ipva, await detalhes())
  await p.clicar('Adicionar conta de todo mês')
  await p.escrever('valor', '1.000,00')
  await p.escrever('onde', 'Aluguel Exemplo')
  await categoria('Casa')
  await enviar()

  // Assinaturas: preço que muda, cancelada e as que só parecem
  await gasto('Streaming Fictício', '39,90', { assinatura: true })
  await gasto('Academia Exemplo', '90,00', { assinatura: true })
  for (const n of [-2, -1, 0]) await gasto('Nuvem Inventada', '12,90', { fatura: n })
  await p.clicar('Lançamentos')
  await proximoMes()
  await p.clicar('Streaming Fictício')
  await p.escrever('valor', '49,90')
  await enviar()
  await p.clicar('Academia Exemplo')
  await p.clicar('Excluir esta e as próximas')
  await p.ate(`!document.querySelector('dialog')`)
  await p.menu('Contas fixas')
  const streaming = await linha('Streaming Fictício')
  v['assinatura: conta só o preço de agora e avisa a mudança'] = streaming.startsWith('Streaming Fictício|R$ 39,90|Cartão Azul · muda para R$ 49,90 em ')
  v['assinatura cancelada fica fora da soma'] = (await detalhes())['Assinaturas no cartão'] === 'R$ 39,90' && (await linha('Academia Exemplo')).endsWith('última fatura neste mês, fora da soma')
  await p.clicar('Continua?')
  await p.tem('lançada por mais 12 meses')
  v['assinatura que ia acabar pode continuar'] = (await detalhes())['Assinaturas no cartão'] === 'R$ 129,90'
  await p.clicar('Desfazer')
  await p.tem('fora da soma')
  await p.js(`[...document.querySelectorAll('summary')].find((s) => s.textContent === 'Parecem assinaturas (1)').click()`)
  await p.clicar('É assinatura')
  await p.tem('agora é assinatura')
  v['cobrança repetida vira assinatura com um toque'] = (await detalhes())['Assinaturas no cartão'] === 'R$ 52,80' && await p.js(`!document.body.innerText.includes('Parecem assinaturas')`)
  v['compromisso por mês soma tudo'] = await total() === 'R$ 1.152,80' && (await detalhes())['Em um ano'] === 'R$ 13.833,60'
  if (!v['compromisso por mês soma tudo']) console.error(await total(), await detalhes())
  await p.js('scrollTo(0, 0)')
  await p.ate(`!document.querySelector('.aviso')`, 12000)
  await olhar('30-fixos')

  // A conta do ano só aparece no mês dela
  await p.clicar('Fechamento')
  const antes = await linha('IPVA Exemplo') // o mês seguinte, escolhido em Lançamentos
  await proximoMes()
  v['conta do ano: só cai no mês dela'] = antes === '' && (await linha('IPVA Exemplo')).endsWith('uma vez por ano')
  await p.clicar('Voltar para')

  // Orçamento, com um Pix que tem categoria
  await p.clicar('+ Lançar')
  await p.clicar('Pix, boleto')
  await p.escrever('valor', '250,00')
  await p.escrever('onde', 'Feira Inventada')
  await categoria('Mercado')
  problemas.push(...(await p.problemas()))
  await enviar()
  await p.menu('Orçamento')
  v['orçamento: conta e Pix entram na categoria'] = (await linha('Casa')).startsWith('Casa|R$ 1.000,00') && (await linha('Mercado')).startsWith('Mercado|R$ 250,00')
  for (const [nome, limite] of [['Casa', '900,00'], ['Mercado', '400,00']]) {
    await p.clicar(nome)
    await p.escrever('valor', limite)
    if (nome === 'Mercado') await olhar('31-categoria')
    await enviar()
  }
  v['orçamento: diz quanto resta e quanto passou'] = (await linha('Mercado')).endsWith('Restam R$ 150,00 de R$ 400,00') && (await linha('Casa')).endsWith('Passou R$ 100,00 do limite de R$ 900,00') && await total() === 'R$ 50,00' && await p.tem('1 categoria passou do limite.') > 0
  v['orçamento: a mais apertada vem primeiro'] = (await linhas())[0].startsWith('Casa|') && (await linhas())[1].startsWith('Mercado|')
  await p.clicar('Nova categoria')
  await p.escrever('categoria-nome', 'mercado')
  await p.js(`document.querySelector('dialog form').requestSubmit()`)
  v['categoria repetida é recusada'] = await p.tem('Já existe uma categoria com esse nome.') > 0
  await p.escrever('categoria-nome', 'Animais')
  await enviar()
  await p.clicar('Animais')
  await p.clicar('Excluir categoria')
  await p.ate(`!document.querySelector('dialog')`)
  v['cria e exclui categoria'] = await linha('Animais') === ''
  await p.clicar('Casa')
  v['categoria com gastos não oferece excluir'] = await p.js(`![...document.querySelectorAll('dialog button')].some((b) => b.textContent.startsWith('Excluir'))`)
  await p.clicar('✕')
  await p.ate(`!document.querySelector('dialog')`)
  await p.js('scrollTo(0, 0)')
  await p.ate(`!document.querySelector('.aviso')`, 12000)
  await olhar('32-orcamento')
  await p.cmd('Emulation.setDeviceMetricsOverride', { width: 320, height: 812, deviceScaleFactor: 2, mobile: true })
  await pausa(100)
  problemas.push(...(await p.problemas()))
  await p.menu('Contas fixas')
  problemas.push(...(await p.problemas()))
  await p.cmd('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true })

  // A conta feita à parte, conferida no app atual
  const meses = Array.from({ length: 12 }, (_, i) => ({ mes: chave(i), cartoes: 1_290 + (i ? 4_990 : 3_990 + 9_000), recorrentes: 100_000 + (i === 2 ? 120_000 : 0) + (i ? 0 : 25_000), receitaPrevista: 0 }))
  await p.clicar('Início')
  const vistos = await p.js(`[...document.querySelectorAll('[data-mes]')].map((l) => l.dataset.mes + ':' + l.dataset.valores)`)
  v['planejamento: 12 meses com os valores esperados'] = JSON.stringify(vistos) === JSON.stringify(meses.map((m) => `${m.mes}:${m.recorrentes},${m.cartoes},${m.receitaPrevista}`))
  if (!v['planejamento: 12 meses com os valores esperados']) console.error(vistos, meses)
  await p.menu('Cópias')
  writeFileSync(join(saida, 'planejado.json'), JSON.stringify({ senha, frase, meses }))
  v['app atual abre o planejamento com os mesmos 12 meses'] = await p.conferirNoAppAtual('planejado', join(saida, 'planejado.json'))

  v['planejamento: sem rolagem lateral, com rótulos e botões grandes'] = problemas.length === 0
  if (problemas.length) console.error(problemas)
  v['planejamento: sem erros no console'] = p.erros.length === 0
  if (p.erros.length) console.error(p.erros)
  await p.fim()
  return v
}

async function percorrerPatrimonio() {
  const p = await pagina(), v = {}, problemas = []
  const olhar = async (nome) => { await p.js('scrollTo(0, 0)'); await p.ate(`!document.querySelector('.aviso')`, 12000); problemas.push(...(await p.problemas()).map((x) => `${nome}: ${x}`)); await p.foto(nome) }
  // Sempre dia 20, antes do fechamento do cartão.
  await p.cmd('Page.addScriptToEvaluateOnNewDocument', { source: `{ const D = Date, h = new D(), d = new D(h.getFullYear(), h.getMonth(), 20, 12) - h; window.Date = class extends D { constructor(...a) { a.length ? super(...a) : super(D.now() + d) } static now() { return D.now() + d } } }` })
  const hoje = new Date()
  const chave = (n) => { const d = new Date(hoje.getFullYear(), hoje.getMonth() + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` }
  const limpo = (t) => t.replace(/\u00a0/g, ' ')
  const enviar = async () => { await p.js(`document.querySelector('dialog form').requestSubmit()`); await p.ate(`!document.querySelector('dialog')`) }
  const linha = async (nome) => limpo(await p.js(`(() => { const l = [...document.querySelectorAll('.lista li')].find((l) => l.querySelector('.nome')?.textContent === ${JSON.stringify(nome)}); return l ? [...l.querySelectorAll('.valor, small')].map((x) => x.textContent).join('|') : '' })()`))
  const detalhe = async (nome) => limpo(await p.js(`[...document.querySelectorAll('.detalhe dt')].find((t) => t.textContent.startsWith(${JSON.stringify(nome)}))?.nextElementSibling.textContent ?? ''`))
  const total = async () => limpo(await p.js(`document.querySelector('.total').textContent`))
  const texto = async (seletor = 'body') => limpo(await p.js(`document.querySelector(${JSON.stringify(seletor)}).innerText`))
  const marcar = (t) => p.js(`[...document.querySelectorAll('dialog .marcar')].find((l) => l.textContent.startsWith(${JSON.stringify(t)})).querySelector('input').click()`)
  const conferir = (nome, certo, ...vistos) => { v[nome] = certo; if (!certo) console.error(nome, ...vistos) }
  const percentual = async (n) => { await p.js(`document.querySelector('.percentual input').id = 'percentual'`); await p.escrever('percentual', n) }

  const senha = senhaNova()
  await p.ir()
  await p.clicar('Criar meu cofre')
  await p.escrever('nome', 'Pessoa Exemplo')
  await p.escrever('senha-nova', senha)
  await p.escrever('senha-repetida', senha)
  await p.enviarForm()
  await p.tem('Guarde sua frase')
  const frase = await p.js(`[...document.querySelectorAll('.palavras li')].map((l) => l.lastChild.textContent.trim()).join(' ')`)
  await p.js(`document.querySelector('.marcar input').click()`)
  await p.clicar('Entrar')
  await p.clicar('Cadastrar um cartão')
  await p.escrever('cartao-nome', 'Cartão Azul')
  await p.escolher('banco', 'nubank')
  await p.escrever('fechamento', '25')
  await p.escrever('vencimento', '28')
  await p.escrever('valor', '5.000,00')
  await enviar()

  // Sem receita, "Posso comprar?" diz o que falta
  await p.menu('Posso comprar?')
  await p.escrever('valor', '3.000,00')
  v['comprar: sem receita, diz o que falta'] = await p.tem('Falta saber quanto você recebe') > 0
  await p.clicar('+ Lançar')
  await p.clicar('Receita')
  await p.escrever('valor', '4.000,00')
  await p.escrever('onde', 'Salário Fictício')
  await enviar()

  // Contas e investimentos
  await p.menu('Contas e investimentos')
  conferir('patrimônio: página vazia explica o que fazer', await total() === 'R$ 0,00' && (await texto()).includes('Cadastre suas contas'))
  await p.clicar('Nova conta')
  await p.js(`document.querySelector('dialog form').requestSubmit()`)
  v['conta bancária: aponta o que falta'] = await p.tem('Informe o banco.') > 0
  await p.escrever('banco-nome', 'Banco Exemplo')
  await p.escrever('valor', '5.000,00')
  problemas.push(...(await p.problemas()))
  await enviar()
  await p.clicar('Nova conta')
  await p.escrever('banco-nome', 'Banco Modelo')
  await p.escrever('valor', '200,00')
  await marcar('O saldo está negativo')
  await enviar()
  await p.clicar('Novo investimento')
  await p.escrever('investimento-nome', 'Tesouro Inventado')
  await p.escrever('valor', '10.000,00')
  await p.escrever('atual', '10.420,00')
  await p.js(`document.querySelector('dialog .mais').open = true`)
  await p.escrever('indexador', 'IPCA')
  problemas.push(...(await p.problemas()))
  await enviar()
  const tesouro = await linha('Tesouro Inventado')
  conferir('patrimônio: soma contas e investimentos', await total() === 'R$ 15.220,00' && (await linha('Banco Modelo')).startsWith('-R$ 200,00|saldo de 20/'), await total(), await linha('Banco Modelo'))
  conferir('investimento: mostra quanto rendeu', tesouro === 'R$ 10.420,00|Renda fixa · IPCA · rendeu R$ 420,00 (4,2%)', tesouro)

  // Conta fixa ligada ao banco, e a página da conta
  await p.menu('Contas fixas')
  await p.clicar('Adicionar conta de todo mês')
  await p.escrever('valor', '1.650,00')
  await p.escrever('onde', 'Aluguel Exemplo')
  await p.js(`(() => { const s = document.getElementById('banco-da-conta'); s.value = [...s.options].find((o) => o.textContent === 'Banco Exemplo').value; s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await enviar()
  await p.menu('Contas e investimentos')
  await p.clicar('Banco Exemplo')
  await p.tem('Contas fixas que saem daqui')
  conferir('conta bancária: diz quanto fica depois das contas', await detalhe('Fica na conta') === 'R$ 3.350,00' && (await linha('Aluguel Exemplo')).startsWith('R$ 1.650,00'), await detalhe('Fica na conta'))
  await p.clicar('Atualizar saldo')
  await p.escrever('valor', '6.000,00')
  await enviar()
  v['conta bancária: atualizar o saldo'] = await total() === 'R$ 6.000,00'
  await p.js('history.back()')
  await p.ate(`document.body.innerText.includes('Seu patrimônio')`)
  v['conta bancária: voltar leva à lista'] = await total() === 'R$ 16.220,00'
  await p.clicar('Banco Modelo')
  await p.clicar('Atualizar saldo')
  await p.clicar('Excluir conta')
  v['conta bancária: excluída, a página oferece a volta'] = await p.tem('Esta conta não existe mais') > 0
  await p.clicar('Desfazer')
  v['conta bancária: desfazer traz de volta'] = await p.ate(`!document.body.innerText.includes('não existe mais')`) > 0 && await total() === '-R$ 200,00'

  // Metas
  await p.menu('Metas e reserva')
  await p.clicar('Nova meta')
  await p.escrever('meta-nome', 'Viagem Exemplo')
  await p.escrever('valor', '9.000,00')
  await p.js(`(() => { const i = document.getElementById('meta-data'); i.value = '${chave(6)}-28'; i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await marcar('Tesouro Inventado')
  await p.ate(`document.querySelector('.percentual input').value === '100'`)
  await percentual('50')
  const resumo = await texto('dialog .resumo')
  conferir('meta: diz quanto guardar por mês', resumo.startsWith('Faltam R$ 3.790,00. São R$ 631,67 por mês até '), resumo)
  await p.foto('44-meta')
  problemas.push(...(await p.problemas()).map((x) => `44: ${x}`))
  await enviar()
  await p.clicar('Nova meta')
  await p.escrever('meta-nome', 'Curso Modelo')
  await p.escrever('valor', '2.000,00')
  await marcar('Tesouro Inventado')
  const livre = await p.js(`document.querySelector('.percentual input').value`)
  await percentual('60')
  await p.js(`document.querySelector('dialog form').requestSubmit()`)
  conferir('meta: o mesmo dinheiro não conta duas vezes', livre === '50' && await p.tem('Só 50% de Tesouro Inventado está livre') > 0, livre)
  await percentual('10')
  await enviar()
  // Contas: 6.000 − 200. Investimento fora de metas: 40% de 10.420. Gasto: só o aluguel, já previsto.
  conferir('reserva: conta só o que está fora das metas', await detalhe('Guardado') === 'R$ 9.968,00' && await total() === '6,0 meses' && await detalhe('Já comprometido') === 'R$ 1.650,00', await detalhe('Guardado'), await total())
  await olhar('43-metas')
  await p.clicar('Curso Modelo')
  await p.clicar('Concluir meta')
  await p.ate(`!document.querySelector('dialog')`)
  v['meta: concluída sai da lista e pode ser reaberta'] = await p.tem('Concluídas (1)') > 0
  await p.js(`document.querySelector('.fatura details').open = true`)
  await p.clicar('Curso Modelo')
  await p.clicar('Reabrir meta')
  await p.ate(`!document.querySelector('dialog') && !document.body.innerText.includes('Concluídas')`)

  // Posso comprar?
  await p.menu('Posso comprar?')
  await p.escrever('valor', '3.000,00')
  await p.tem('Não cabe')
  conferir('comprar: diz o mês e quanto falta', /Em \S+ de \d{4} faltariam R\$ 650,00\./.test(await texto()), await texto())
  const cartao = await linha('Cartão Azul')
  conferir('comprar: limite, fatura e quando esperar', cartao.startsWith('Melhor opção|R$ 5.000,00 livres no limite|Comprando hoje, cai na fatura de ') && cartao.includes('você paga em 8 dias') && cartao.includes('A partir de 26/'), cartao)
  await p.clicar('Em 2x de R$ 1.500,00, cabe')
  await p.tem('ainda sobram')
  conferir('comprar: sugere em quantas vezes cabe', await total() === 'Cabe' && (await texto()).includes('ainda sobram R$ 850,00'), await total())
  await olhar('45-comprar')
  await p.escolher('vezes', '1')
  await p.escrever('valor', '6.000,00')
  v['comprar: avisa quando não cabe no limite'] = await p.tem('Não cabe no limite: ') > 0
  await p.escrever('valor', '3.000,00')
  await p.clicar('Criar uma meta')
  await p.ate(`document.getElementById('meta-nome')`)
  const prazo = await p.js(`document.getElementById('meta-data').value`)
  conferir('comprar: vira meta com valor e prazo prontos', limpo(await p.js(`document.getElementById('valor').value`)) === 'R$ 3.000,00' && prazo.startsWith(chave(1)), prazo)
  await p.clicar('✕')
  await p.ate(`!document.querySelector('dialog')`)

  // Letra, contraste e largura também na tela mais estreita
  await p.cmd('Emulation.setDeviceMetricsOverride', { width: 320, height: 812, deviceScaleFactor: 2, mobile: true })
  for (const nome of ['Contas e investimentos', 'Metas e reserva', 'Posso comprar?']) {
    await p.menu(nome)
    if (nome === 'Posso comprar?') await p.escrever('valor', '12.345,67')
    await pausa(100)
    problemas.push(...(await p.problemas()).map((x) => `320, ${nome}: ${x}`))
  }
  await p.cmd('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true })
  await p.menu('Contas e investimentos')
  await olhar('41-patrimonio')

  // O que foi gravado aqui, conferido no app atual
  await p.menu('Cópias')
  const guardado = { contas: 580_000, investimentos: 1_042_000, metas: [['Curso Modelo', 200_000, null, 'ativa', 104_200], ['Viagem Exemplo', 900_000, `${chave(6)}-28`, 'ativa', 521_000]] }
  writeFileSync(join(saida, 'patrimonio.json'), JSON.stringify({ senha, frase, guardado }))
  v['app atual abre com as mesmas contas, investimentos e metas'] = await p.conferirNoAppAtual('patrimonio', join(saida, 'patrimonio.json'))

  // Extrato que o app atual importou
  await p.clicar('Bloquear')
  await p.arquivo(join(saida, 'teste.bgm'))
  await p.tem('Abrir arquivo')
  await p.escrever('senha', esperado.senha)
  await p.enviarForm()
  await p.ate(`document.querySelector('.grafico')`)
  await p.menu('Contas e investimentos')
  await p.clicar('Banco Exemplo')
  await p.tem('TARIFA PACOTE')
  conferir('extrato: entradas, saídas e o que vale conferir', await detalhe('Entrou') === 'R$ 6.200,00' && await detalhe('Saiu') === '-R$ 217,30' && (await linha('TARIFA PACOTE INVENTADO')).includes('vale conferir'), await detalhe('Entrou'), await detalhe('Saiu'))
  await olhar('42-extrato')
  await p.clicar('TARIFA PACOTE')
  problemas.push(...(await p.problemas()))
  await p.clicar('Excluir do extrato')
  await p.ate(`!document.querySelector('dialog')`)
  v['extrato: excluir um lançamento'] = await detalhe('Saiu') === '-R$ 187,40'

  v['patrimônio: contraste, letra, rótulos e largura em ordem'] = problemas.length === 0
  if (problemas.length) console.error(problemas)
  v['patrimônio: sem erros no console'] = p.erros.length === 0
  if (p.erros.length) console.error(p.erros)
  await p.fim()
  return v
}

async function percorrerImportar() {
  const p = await pagina(), v = {}, problemas = []
  const olhar = async (nome) => { await p.js('scrollTo(0, 0)'); await p.ate(`!document.querySelector('.aviso')`, 12000); problemas.push(...(await p.problemas()).map((x) => `${nome}: ${x}`)); await p.foto(nome) }
  // Sempre 20 de dezembro de 2026, a data dos documentos inventados.
  await p.cmd('Page.addScriptToEvaluateOnNewDocument', { source: `{ const D = Date, d = new D(2026, 11, 20, 12) - new D(); window.Date = class extends D { constructor(...a) { a.length ? super(...a) : super(D.now() + d) } static now() { return D.now() + d } } }` })
  const limpo = (t) => t.replace(/\u00a0/g, ' ')
  const texto = async (seletor = '.pagina') => limpo(await p.js(`document.querySelector(${JSON.stringify(seletor)}).innerText`))
  const detalhe = async (nome) => limpo(await p.js(`[...document.querySelectorAll('.detalhe dt')].find((t) => t.textContent.startsWith(${JSON.stringify(nome)}))?.nextElementSibling.textContent ?? ''`))
  const nomes = (titulo) => p.js(`[...([...document.querySelectorAll('.fatura')].find((s) => (s.querySelector('h3, summary')?.textContent ?? '').startsWith(${JSON.stringify(titulo)}))?.querySelectorAll('.nome') ?? [])].map((n) => n.textContent).join('|')`)
  const escolhido = (id) => p.js(`(() => { const s = document.getElementById('${id}'); return s.options[s.selectedIndex].textContent })()`)
  const decidir = (sobre, resposta) => p.js(`[...document.querySelectorAll('.opcoes')].find((o) => o.getAttribute('aria-label') === ${JSON.stringify(sobre)}).querySelectorAll('button').forEach((b) => b.textContent === ${JSON.stringify(resposta)} && b.click())`)
  const conferir = (nome, certo, ...vistos) => { v[nome] = certo; if (!certo) console.error(nome, ...vistos) }
  const pasta = join(saida, 'documentos')
  mkdirSync(pasta, { recursive: true })
  const arquivo = (nome, conteudo) => { writeFileSync(join(pasta, nome), conteudo); return join(pasta, nome) }
  const abrir = async (f) => { await p.clicar('Menu'); await p.tem('Dia a dia'); await p.clicar('Importar'); await p.ate(`document.querySelector('input[type=file]')`); await p.arquivo(f) }
  const leitores = () => p.js(`performance.getEntriesByType('resource').map((r) => r.name).filter((n) => n.includes('leitores/')).map((n) => n.split('/').at(-1)).sort().join('|')`)

  // Planilha com o que a pessoa já anotava: a fatura de janeiro traz quase tudo de novo.
  const modelo = structuredClone(PLANILHAS.modelo)
  modelo.find((a) => a[0] === 'Lançamentos')[1].push(
    ['2027-01', 'Cartão Azul', 'Mercado', null, '2026-12-02', 187.4],
    ['2027-01', 'Cartão Azul', 'Notebook novo', null, null, 419.9, 3, 10],
    ['2027-01', 'Cartão Azul', 'Farmácia', null, '2026-12-10', 50],
    ['2027-01', 'Cartão Azul', 'Presente Inventado', null, '2026-12-30', 99])
  const livro = XLSX.utils.book_new()
  for (const [aba, linhas] of modelo) XLSX.utils.book_append_sheet(livro, XLSX.utils.aoa_to_sheet(linhas.map((l) => l.map((c) => (/^\d{4}-\d{2}-\d{2}$/.test(c) ? new Date(c) : c))), { UTC: true }), aba)
  const senhaPdf = String(100000 + Math.floor(Math.random() * 899999))
  const f = {
    planilha: arquivo('planilha.xlsx', XLSX.write(livro, { type: 'buffer', bookType: 'xlsx' })),
    fatura: arquivo('fatura-janeiro.pdf', pdf(DOCUMENTOS['nubank.pdf'], senhaPdf)),
    csv: arquivo('Nubank_2026-12-05.csv', DOCUMENTOS['nubank.csv'].replaceAll('2026-12-', '2026-11-')),
    ofx: arquivo('cartao.ofx', DOCUMENTOS['cartao.ofx']),
    conta: arquivo('conta.ofx', Buffer.from(DOCUMENTOS['conta.ofx'], 'latin1')),
    depois: arquivo('conta-depois.ofx', DOCUMENTOS['conta.ofx'].replace('</BANKTRANLIST>', '<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261219<TRNAMT>-33.00<FITID>b4<MEMO>Livraria Modelo</STMTTRN>\n</BANKTRANLIST>')),
    imagem: arquivo('imagem.pdf', pdf('')),
    desconhecida: arquivo('desconhecida.pdf', pdf(DESCONHECIDA)),
    quebrado: arquivo('quebrado.pdf', '%PDF-1.4 nada aqui'),
    outro: arquivo('foto.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13])),
    grande: arquivo('grande.csv', Buffer.alloc(25 * 1024 * 1024 + 1, 'a')),
  }
  for (const nome of ['caixa.pdf', 'inter.pdf', 'inter-creditos.pdf', 'mercadopago.pdf', 'mercadopago-consumo.pdf', 'itau.pdf', 'itau-parcelas.pdf']) f[nome] = arquivo(nome, pdf(DOCUMENTOS[nome]))

  const senha = senhaNova()
  await p.ir()
  await p.clicar('Criar meu cofre')
  await p.escrever('nome', 'Pessoa Exemplo')
  await p.escrever('senha-nova', senha)
  await p.escrever('senha-repetida', senha)
  await p.enviarForm()
  await p.tem('Guarde sua frase')
  const frase = await p.js(`[...document.querySelectorAll('.palavras li')].map((l) => l.lastChild.textContent.trim()).join(' ')`)
  await p.js(`document.querySelector('.marcar input').click()`)
  await p.clicar('Entrar')
  await p.tem('Ainda não há gastos')

  // Arquivos que não servem
  await p.menu('Importar')
  await olhar('48-importar')
  for (const [qual, aviso] of [['outro', 'não lê este tipo'], ['quebrado', 'Não foi possível abrir este PDF'], ['imagem', 'é uma imagem'], ['grande', 'mais de 25 MB']]) {
    await p.arquivo(f[qual])
    v[`importar: ${qual} é recusado com explicação`] = await p.tem(aviso) > 0
  }

  // Planilha
  conferir('importar: o leitor de planilha só baixa quando é usado', !(await leitores()).includes('xlsx'), await leitores())
  await p.arquivo(f.planilha)
  await p.tem('Modelo BoongoMoney')
  conferir('planilha: mostra o que vai entrar e o que ficou de fora', await detalhe('gastos no cartão') === '7' && (await texto()).includes('novembro de 2026 a janeiro de 2027') && (await texto()).includes('Lançamentos, linha 5'), await texto())
  await olhar('49-planilha')
  await p.clicar('Importar planilha')
  await p.tem('Planilha importada')
  await abrir(f.planilha)
  await p.clicar('Importar planilha')
  v['planilha: a mesma não entra de novo'] = await p.tem('já foi importada') > 0

  // Fatura em PDF com senha
  await abrir(f.fatura)
  await p.tem('Este PDF tem senha')
  await p.escrever('senha-do-arquivo', '000000')
  await p.enviarForm()
  v['fatura: senha errada pede de novo'] = await p.tem('A senha não abriu') > 0
  await olhar('50-senha-do-pdf')
  await p.escrever('senha-do-arquivo', senhaPdf)
  await p.enviarForm()
  await p.tem('Fatura Nubank')
  conferir('fatura: acha o cartão pelo final e o mês pelo vencimento', await escolhido('cartao') === 'Cartão Azul (final 4321)' && (await texto()).includes('Vence em 08/01/2027') && await p.js(`document.querySelector('.passo span').textContent`) === 'janeiro de 2027', await escolhido('cartao'), await texto())
  conferir('fatura: separa novos, já lançados, parecidos e o que sobra', await nomes('Novos') === 'Viagem Inventada|Estorno de Cinema Modelo' && await nomes('Já lançados') === 'Mercado|Notebook novo' && await nomes('São o mesmo') === 'Farmácia Modelo' && await nomes('No app') === 'Presente Inventado', await texto())
  conferir('fatura: a soma mostra a diferença para o banco', await detalhe('Soma no app') === 'R$ 1.447,90' && await detalhe('Diferença') === 'R$ 99,00', await detalhe('Soma no app'))
  v['fatura: avisa que há o que decidir'] = (await texto()).includes('veja 2 gastos que o app não sabe resolver')
  await olhar('51-conferir-fatura')
  await p.js(`document.querySelector('.decidir').scrollIntoView()`)
  await p.foto('55-decidir')
  await decidir('Farmácia Modelo', 'São dois gastos')
  conferir('fatura: "são dois gastos" muda a soma na hora', await p.ate(`document.querySelector('.detalhe dd').textContent.includes('1.497,90')`) > 0)
  await decidir('Farmácia Modelo', 'É o mesmo')
  await p.clicar('✓Viagem')
  await p.ate(`document.querySelector('.detalhe dd').textContent.includes('716,30')`)
  await p.clicar('Viagem')
  await decidir('Presente Inventado', 'Passar para fevereiro')
  await p.ate(`!document.body.innerText.includes('Diferença para o banco')`)
  await p.clicar('Importar fatura')
  await p.tem('Fatura de janeiro de 2027 importada')
  conferir('fatura: resume o que fez', (await texto()).includes('2 gastos novos\n3 já lançados e conferidos\n'), await texto())
  problemas.push(...(await p.problemas()).map((x) => `feito: ${x}`))
  await p.foto('52-importada')
  await p.clicar('Desfazer')
  v['fatura: desfazer avisa na mesma página'] = await p.tem('Importação desfeita') > 0
  await p.clicar('Importar outro arquivo')
  await p.ate(`document.querySelector('input[type=file]')`)
  await p.arquivo(f.fatura)
  await p.escrever('senha-do-arquivo', senhaPdf)
  await p.enviarForm()
  await p.tem('Fatura Nubank')
  conferir('fatura: desfeita, volta como antes', await nomes('Novos') === 'Viagem Inventada|Estorno de Cinema Modelo', await nomes('Novos'))
  await decidir('Presente Inventado', 'Passar para fevereiro')
  await p.clicar('Importar fatura')
  await p.tem('importada')
  await p.clicar('Ver lançamentos')
  await p.ate(`document.querySelector('.passo span').textContent === 'janeiro de 2027'`)
  const noCartao = () => p.js(`[...document.querySelectorAll('.lista li')].filter((l) => l.querySelector('.etiqueta')?.textContent === 'Cartão Azul').map((l) => l.querySelector('.nome').textContent)`)
  conferir('fatura: o cartão fica com o total do banco e os nomes da pessoa', limpo(await p.js(`document.querySelector('.fatura header strong').textContent`)) === 'R$ 1.348,90' && (await noCartao()).includes('Notebook novo'), await texto())
  await p.js(`document.querySelector('[aria-label="Próximo mês"]').click()`)
  await p.ate(`document.querySelector('.passo span').textContent === 'fevereiro de 2027'`)
  conferir('fatura: parcelas seguintes e o que passou para o outro mês', (await noCartao()).sort().join('|') === 'Notebook novo|Presente Inventado|Viagem Inventada', await noCartao())
  await abrir(f.fatura)
  await p.escrever('senha-do-arquivo', senhaPdf)
  await p.enviarForm()
  v['fatura: a mesma não entra de novo'] = await p.tem('já foi importado neste cartão') > 0 && await p.js(`document.querySelector('.salvar[disabled]') !== null`)

  // CSV: o mês vem do nome do arquivo e o banco já é conhecido
  await abrir(f.csv)
  await p.tem('Fatura Nubank')
  conferir('csv: mês pelo nome do arquivo e cartão pelo banco', await escolhido('cartao') === 'Cartão Azul (final 4321)' && await p.js(`document.querySelector('.passo span').textContent`) === 'dezembro de 2026' && (await texto()).includes('vale conferir'), await escolhido('cartao'))
  await p.clicar('Importar fatura')
  await p.tem('importada')

  // OFX de cartão, sem vencimento, em um cartão novo
  await abrir(f.ofx)
  await p.tem('Confira se o mês é este')
  await p.escolher('cartao', 'novo')
  await p.tem('Criar o cartão “Nubank”')
  conferir('ofx: em cartão novo, tudo é novo', await nomes('Novos') === 'Loja Exemplo|Padaria Modelo', await nomes('Novos'))
  await p.clicar('Importar fatura')
  await p.tem('importada')

  // Os outros bancos, só até a conferência
  for (const [nome, titulo, total] of [['caixa.pdf', 'Fatura Caixa', 'R$ 265,30'], ['inter.pdf', 'Fatura Inter', 'R$ 480,00'], ['inter-creditos.pdf', 'Fatura Inter', 'R$ 300,00'],
    ['mercadopago.pdf', 'Fatura Mercado Pago', 'R$ 325,50'], ['mercadopago-consumo.pdf', 'Fatura Mercado Pago', 'R$ 125,50'], ['itau.pdf', 'Fatura Itaú', 'R$ 612,00'], ['itau-parcelas.pdf', 'Fatura Itaú', 'R$ 300,00']]) {
    await abrir(f[nome])
    await p.tem(titulo)
    conferir(`pdf: ${titulo} fecha com o total do banco`, await texto('.total') === total && await detalhe('Soma no app') === total, await texto('.total'), await detalhe('Soma no app'))
  }

  await abrir(f.desconhecida)
  await p.tem('Total da fatura')
  conferir('pdf: banco desconhecido entra quando a soma fecha, com aviso', await texto('.total') === 'R$ 1.012,35' && await detalhe('Soma no app') === 'R$ 1.012,35' && (await texto()).includes('não conhece este banco'), await texto())
  await olhar('60-banco-desconhecido')

  // Extrato
  await p.menu('Contas e investimentos')
  await p.clicar('Banco Exemplo')
  await p.clicar('Importar extrato')
  await p.arquivo(f.conta)
  await p.tem('Extrato Inter')
  conferir('extrato: sugere criar a conta do banco', await escolhido('conta') === 'Criar a conta “Inter”' && await detalhe('Lançamentos novos') === '3' && await detalhe('Saldo passa') === 'R$ 1.188,00' && await nomes('Novos em dezembro') === 'Salário Fictício|Seguro cartão protegido', await texto())
  await olhar('53-conferir-extrato')
  await p.clicar('Importar extrato')
  await p.tem('3 lançamentos novos')
  await p.clicar('Ver extrato')
  await p.tem('Extrato de dezembro de 2026')
  conferir('extrato: atualiza o saldo e mostra o mês', await texto('.total') === 'R$ 1.188,00' && await detalhe('Entrou') === 'R$ 1.200,00', await texto('.total'))
  await abrir(f.depois)
  await p.tem('Extrato Inter')
  conferir('extrato: outro arquivo do mesmo período só traz o que falta', await escolhido('conta') === 'Inter' && await detalhe('Lançamentos novos') === '1' && await detalhe('Já estavam') === '3', await texto())
  await p.clicar('Importar extrato')
  await p.tem('1 lançamento novo')

  // Na tela mais estreita
  await p.cmd('Emulation.setDeviceMetricsOverride', { width: 320, height: 812, deviceScaleFactor: 2, mobile: true })
  await abrir(f['itau.pdf'])
  await p.tem('Fatura Itaú')
  problemas.push(...(await p.problemas()).map((x) => `320, fatura: ${x}`))
  // E na larga
  await p.cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
  await p.js(`document.querySelectorAll('details').forEach((d) => (d.open = true))`)
  await olhar('54-largo-fatura')
  await p.cmd('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true })

  const fora = await p.js(`performance.getEntriesByType('resource').map((r) => r.name).filter((n) => !n.startsWith(location.origin) && !n.startsWith('blob:'))`)
  conferir('importar: nada sai do aparelho', fora.length === 0 && await p.js(`!JSON.stringify(localStorage).includes('${senhaPdf}')`), fora)

  // O app atual reconhece os mesmos arquivos e os mesmos lançamentos
  const resumo = (x) => createHash('sha256').update(readFileSync(x)).digest('hex')
  await p.menu('Cópias')
  const importado = { arquivos: [f.planilha, f.fatura, f.csv, f.ofx, f.conta, f.depois].map(resumo).sort(), janeiro: 134_890 + 12_000 + 10_000, movimentos: 4 }
  writeFileSync(join(saida, 'importado.json'), JSON.stringify({ senha, frase, importado }))
  v['app atual reconhece os arquivos importados aqui'] = await p.conferirNoAppAtual('importado', join(saida, 'importado.json'))

  v['importar: contraste, letra, rótulos e largura em ordem'] = problemas.length === 0
  if (problemas.length) console.error(problemas)
  v['importar: sem erros no console'] = p.erros.length === 0
  if (p.erros.length) console.error(p.erros)
  await p.fim()
  return v
}

async function percorrerVisual() {
  const p = await pagina(), v = {}, problemas = []
  const olhar = async (nome) => { problemas.push(...(await p.problemas()).map((x) => `${nome}: ${x}`)); await p.foto(nome) }
  const tamanho = (width, height) => p.cmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: width < 900 ? 2 : 1, mobile: width < 900 })
  const fundo = () => p.js(`getComputedStyle(document.body).backgroundColor`)
  const CLARO = 'rgb(243, 244, 249)', ESCURO = 'rgb(26, 27, 38)'
  const voltar = () => p.js('history.back()')
  const visivel = (seletor) => p.js(`!!document.querySelector(${JSON.stringify(seletor)})?.getClientRects().length`)
  const naBarra = (nome) => p.js(`[...document.querySelectorAll('.lateral div button')].find((b) => b.textContent === ${JSON.stringify(nome)}).click()`)

  // Voltar antes de abrir o cofre
  await p.ir()
  await p.clicar('Criar meu cofre')
  await p.ate(`document.getElementById('senha-nova')`)
  await voltar()
  v['voltar: sai de "criar" para o começo'] = await p.tem('Suas finanças, só com você') > 0
  await p.arquivo(join(saida, 'teste.bgm'))
  await p.escrever('senha', esperado.senha)
  await p.clicar('Esqueci a senha')
  await p.ate(`document.getElementById('frase')`)
  await p.clicar('Voltar')
  v['voltar: de "esqueci a senha" para a senha do mesmo arquivo'] = await p.ate(`document.getElementById('senha') && !document.getElementById('frase')`) > 0 && await p.js(`document.body.innerText.includes('teste.bgm')`)
  await p.escrever('senha', esperado.senha)
  await p.enviarForm()
  await p.ate(`document.querySelector('.grafico')`)

  // Voltar com o cofre aberto
  await tamanho(375, 500)
  await p.clicar('Lançamentos')
  await p.ate(`document.querySelector('.etiqueta')`)
  const rolado = await p.js('scrollTo(0, 400), scrollY')
  await p.menu('Orçamento')
  await p.ate(`scrollY === 0 && document.body.innerText.includes('Sem limite')`)
  await voltar()
  await p.ate(`document.querySelector('.abas [aria-current]').textContent === 'Menu' && document.body.innerText.includes('Dia a dia')`)
  await voltar()
  v['voltar: refaz o caminho e a rolagem'] = await p.ate(`document.querySelector('.abas [aria-current]').textContent === 'Lançamentos' && scrollY === ${rolado}`) > 0 && rolado > 0
  await tamanho(375, 812)
  await p.clicar('+ Lançar')
  await p.escrever('onde', 'Loja Fictícia')
  await voltar()
  await p.ate(`!document.querySelector('dialog')`)
  await pausa(200)
  v['voltar: com uma folha aberta, fecha só a folha'] = await p.js(`document.querySelector('.abas [aria-current]').textContent`) === 'Lançamentos'
  await voltar()
  v['voltar: chega ao Início'] = await p.ate(`document.querySelector('.grafico')`) > 0
  await p.clicar('Fechamento')
  await p.clicar('Menu')
  await p.clicar('Bloquear')
  await p.ate(`document.getElementById('senha')`)
  await pausa(200)
  v['voltar: bloquear limpa o caminho'] = await p.js(`!history.state?.n`)
  await p.escrever('senha', esperado.senha)
  await p.enviarForm()
  await p.ate(`document.querySelector('.grafico')`)
  await p.clicar('Fechamento')
  await p.recarregar()
  await p.ate(`document.getElementById('senha')`)
  await pausa(200)
  v['voltar: recarregar também limpa'] = await p.js(`!history.state?.n`)

  // Tema
  await p.escrever('senha', esperado.senha)
  await p.enviarForm()
  await p.ate(`document.querySelector('.grafico')`)
  const escuro = await fundo()
  await p.tema('claro')
  v['tema: segue o aparelho'] = escuro === ESCURO && await fundo() === CLARO
  await p.foto('33-claro-inicio')
  await p.menu('Aparência')
  await p.clicar('Escuro')
  const forcado = await fundo(), barra = await p.js(`document.querySelector('meta[name=theme-color]').content`)
  await p.recarregar()
  await p.ate(`document.getElementById('senha')`)
  v['tema: a escolha vale mesmo contra o aparelho e fica guardada'] = forcado === ESCURO && barra === '#1a1b26' && await fundo() === ESCURO
  await p.escrever('senha', esperado.senha)
  await p.enviarForm()
  await p.ate(`document.querySelector('.grafico')`)
  await p.menu('Aparência')
  v['tema: a página mostra o escolhido'] = await p.js(`document.querySelector('[aria-pressed=true]').textContent`) === 'Escuro'
  await p.clicar('Igual ao aparelho')
  v['tema: volta a seguir o aparelho'] = await fundo() === CLARO
  await olhar('34-aparencia')
  await p.tema('claro')
  await p.clicar('Fechamento')
  await p.foto('35-claro-fechamento')
  await p.clicar('+ Lançar')
  await p.foto('36-claro-lancar')
  await p.clicar('✕')

  // Tela larga
  await tamanho(899, 800)
  v['tela média: continua como no celular'] = await visivel('.abas') && !(await visivel('.lateral'))
  await tamanho(1280, 800)
  await pausa(100)
  v['tela larga: páginas ao lado, sem as abas de baixo'] = await visivel('.lateral') && !(await visivel('.abas')) && !(await visivel('.fab'))
  v['tela larga: todas as páginas à vista na barra'] = await p.js(`[...document.querySelectorAll('.lateral button')].at(-1).getBoundingClientRect().bottom <= innerHeight`)
  v['tela larga: duas colunas'] = await p.js(`(() => { const [a, b] = [...document.querySelector('.colunas').children].map((x) => x.getBoundingClientRect()); return Math.abs(a.top - b.top) < 1 && b.left > a.right && b.right <= innerWidth - 20 })()`)
  await p.tema('escuro')
  await p.js('document.activeElement.blur()')
  await p.foto('37-largo-fechamento')
  for (const [i, nome] of ['Início', 'Lançamentos', 'Cartões', 'Buscar', 'Importar', 'Orçamento', 'Contas fixas e assinaturas', 'Posso comprar?', 'Contas e investimentos', 'Metas e reserva', 'Cofre e senha', 'Cópias e versões', 'Aparência'].entries()) {
    await naBarra(nome)
    await p.ate(`document.querySelector('.lateral [aria-current]').textContent === ${JSON.stringify(nome)}`)
    await pausa(60)
    problemas.push(...(await p.problemas()).map((x) => `largo, ${nome}: ${x}`))
    if (i === 0) await p.foto('38-largo-inicio')
    if (nome === 'Posso comprar?') { await p.escrever('valor', '2.500,00'); await p.escolher('vezes', '10'); await p.js('document.activeElement.blur()'); problemas.push(...(await p.problemas()).map((x) => `largo, ${nome}: ${x}`)); await p.foto('46-largo-comprar') }
    if (nome === 'Contas e investimentos') await p.foto('47-largo-patrimonio')
    if (nome === 'Orçamento') { await p.tema('claro'); await p.foto('39-largo-orcamento') }
  }
  await voltar()
  v['tela larga: voltar também funciona'] = await p.ate(`document.querySelector('.lateral [aria-current]').textContent === 'Cópias e versões'`) > 0
  await p.clicar('+ Lançar')
  await p.ate(`document.querySelector('dialog[open]')`)
  await pausa(300)
  const caixa = await p.js(`(() => { const r = document.querySelector('dialog').getBoundingClientRect(); return [r.left, innerWidth - r.right, r.top, innerHeight - r.bottom] })()`)
  v['tela larga: a folha fica no centro'] = Math.abs(caixa[0] - caixa[1]) < 2 && Math.abs(caixa[2] - caixa[3]) < 2 && caixa[2] > 10
  await p.tema('claro')
  await olhar('40-largo-lancar')
  for (const type of ['mousePressed', 'mouseReleased']) await p.cmd('Input.dispatchMouseEvent', { type, x: 60, y: 400, button: 'left', clickCount: 1 })
  v['tela larga: tocar fora fecha a folha vazia'] = await p.ate(`!document.querySelector('dialog')`) > 0
  await tamanho(1920, 1000)
  await naBarra('Início')
  await p.ate(`document.querySelector('.grafico')`)
  problemas.push(...(await p.problemas()).map((x) => `1920: ${x}`))
  await tamanho(900, 700)
  for (const nome of ['Início', 'Fechamento', 'Contas fixas e assinaturas']) { await naBarra(nome); await pausa(100); problemas.push(...(await p.problemas()).map((x) => `900, ${nome}: ${x}`)) }

  v['visual: contraste, letra, rótulos e largura em ordem'] = problemas.length === 0
  if (problemas.length) console.error(problemas)
  v['visual: sem erros no console'] = p.erros.length === 0
  if (p.erros.length) console.error(p.erros)
  await p.fim()
  return v
}

// O contêiner de verdade, em um projeto do Docker só deste teste, com dois navegadores no mesmo cofre.
async function percorrerServidor() {
  const v = {}, problemas = [], copias = join(saida, 'copias'), juntar = join(saida, 'compose-teste.json')
  const conferir = (nome, certo, ...vistos) => { v[nome] = certo; if (!certo) console.error(nome, ...vistos) }
  rmSync(copias, { recursive: true, force: true })
  mkdirSync(copias)
  const porta = await new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)) }) })
  const endereco = `http://localhost:${porta}`
  // Sem bloquear: os outros percursos continuam enquanto o Docker trabalha.
  const docker = (...args) => new Promise((ok, erro) => {
    const c = spawn('docker', args, { cwd: aqui, env: { ...process.env, BOONGO_PORTA: String(porta), BOONGO_COPIAS: copias, BOONGO_CLAUDE: 'teste', BOONGO_CLAUDE_BASE: 'boongo-rust:local' } })
    let s = ''
    for (const f of [c.stdout, c.stderr]) f.on('data', (d) => (s += d))
    c.on('exit', (n) => (n === 0 ? ok(s.trim()) : erro(new Error(`docker ${args.join(' ')}\n${s}`))))
  })
  const compose = (...args) => docker('compose', '-p', 'boongomoney-teste', '-f', 'compose.yml', '-f', juntar, '--profile', 'claude', ...args)
  const api = (caminho, cab = { 'x-boongo': '1' }) => fetch(`${endereco}/api/${caminho}`, { headers: cab })
  const lerCabecalho = (b) => JSON.parse(b.subarray(8, 8 + b.readUInt32LE(4)))
  // Os testes usam imagens com outros nomes, para não trocar as do app de verdade.
  writeFileSync(juntar, JSON.stringify({ services: { app: { image: 'boongomoney-teste:local' }, claude: { image: 'boongomoney-claude-teste:local' } } }))
  await compose('down', '--volumes')
  try {
    await compose('up', '--detach', '--build', '--wait')
    const abrirEm = async () => {
      const p = await pagina({ endereco })
      p.olhar = async (nome) => { await p.js('scrollTo(0, 0)'); problemas.push(...(await p.problemas()).map((x) => `${nome}: ${x}`)); await p.foto(nome) }
      const ultima = async () => Object.values(await p.guardados())[0]?.[0]
      p.pix = async (nome, valor, { esperar = true } = {}) => {
        const antes = await ultima()
        await p.clicar('+ Lançar')
        await p.clicar('Pix, boleto')
        await p.escrever('valor', valor)
        await p.escrever('onde', nome)
        await p.js(`document.querySelector('dialog form').requestSubmit()`)
        await p.ate(`!document.querySelector('dialog')`)
        for (const fim = Date.now() + 5000; esperar && (await ultima()) === antes && Date.now() < fim; ) await pausa(50)
      }
      // Como quando a pessoa volta para a aba: o app confere na hora, sem esperar os 15 segundos.
      p.voltarAba = () => p.js(`document.dispatchEvent(new Event('visibilitychange'))`)
      p.base = () => p.js(`Object.entries(localStorage).find(([k, x]) => k.includes(':base:') && x)?.[1]`)
      p.sincronizado = async (ms = 8000) => { for (const fim = Date.now() + ms; Date.now() < fim; await pausa(60)) { const g = Object.values(await p.guardados())[0], b = await p.base(); if (g && b && g[0] === b && (await noServidor())[0] === b) return true } console.error('não sincronizou', await p.guardados(), await p.base(), await noServidor(), (await p.js('document.body.innerText')).slice(0, 300), p.erros); return false }
      p.entrar = async (senha) => { await p.escrever('senha', senha); await p.enviarForm() }
      p.lista = async () => { await p.clicar('Lançamentos'); await p.ate(`document.querySelector('.abas [aria-current]').textContent === 'Lançamentos'`) }
      p.rede = (ligada) => p.cmd('Network.emulateNetworkConditions', { offline: !ligada, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
      return p
    }
    const noServidor = async () => { const { cofres: [c] } = await (await api('cofres')).json(); return c ? (await (await api(`cofres/${c.id}`)).json()).versoes : [] }
    const arquivosDeCopia = () => readdirSync(copias).flatMap((d) => readdirSync(join(copias, d)).map((f) => join(copias, d, f)))

    // Primeiro navegador
    const a = await abrirEm()
    await a.ir()
    conferir('servidor: a página diz onde os dados ficam', await a.tem('neste aparelho e no seu servidor') > 0)
    const primeira = a.bytes
    let senha = senhaNova()
    await a.clicar('Criar meu cofre')
    await a.escrever('nome', 'Pessoa Exemplo')
    await a.escrever('senha-nova', senha)
    await a.escrever('senha-repetida', senha)
    await a.enviarForm()
    await a.tem('Guarde sua frase')
    const frase = await a.js(`[...document.querySelectorAll('.palavras li')].map((l) => l.lastChild.textContent.trim()).join(' ')`)
    await a.js(`document.querySelector('.marcar input').click()`)
    await a.clicar('Entrar')
    await a.tem('Ainda não há gastos')
    conferir('servidor: o cofre novo chega ao servidor sozinho', await a.sincronizado())
    await a.pix('Mercado Modelo', '80,00')
    conferir('servidor: cada mudança também', await a.sincronizado())
    const [pasta] = readdirSync(copias)
    conferir('servidor: cópia de cada versão na pasta do computador', /^Pessoa Exemplo \([0-9a-f]{8}\)$/.test(pasta) && arquivosDeCopia().length === (await noServidor()).length && /^\d{4}-\d\d-\d\d \d\dh\d\d - .+\.bgm$/.test(readdirSync(join(copias, pasta))[0]), pasta)
    writeFileSync(join(saida, 'servidor.json'), JSON.stringify({ senha, frase }))
    const conferida = appAtual('conferir', arquivosDeCopia().sort((x, y) => x.split(' - ')[1].localeCompare(y.split(' - ')[1])).at(-1), join(saida, 'servidor.json'))
    conferir('servidor: o app atual abre uma dessas cópias', conferida.status === 0, conferida.stderr)

    // Segundo navegador
    const b = await abrirEm()
    await b.ir()
    await b.tem('Cofre de Pessoa Exemplo')
    await b.entrar('errada')
    await b.tem('Senha incorreta.')
    await b.entrar(senha)
    await b.ate(`document.querySelector('.abas')`)
    await b.lista()
    conferir('dois navegadores: o outro abre o mesmo cofre', await b.tem('Mercado Modelo') > 0)
    await b.pix('Padaria Modelo', '12,50')
    await b.sincronizado()
    await a.lista()
    await a.voltarAba()
    conferir('dois navegadores: a mudança aparece no primeiro sem recarregar', await a.tem('Padaria Modelo') > 0)
    // Com uma folha aberta, os dados não mudam debaixo de quem está digitando.
    await a.clicar('+ Lançar')
    await a.clicar('Pix, boleto')
    await a.escrever('onde', 'Pela metade')
    await b.pix('Feira Modelo', '30,00')
    await b.sincronizado()
    await a.voltarAba()
    await pausa(500)
    const intacta = await a.js(`document.getElementById('onde').value`) === 'Pela metade' && !(await a.js(`document.body.innerText`)).includes('Feira Modelo')
    await a.clicar('✕')
    await a.voltarAba()
    conferir('dois navegadores: espera fechar a janela aberta', intacta && await a.tem('Feira Modelo') > 0)

    // Sem conexão, e os dois mudam
    await a.rede(false)
    await a.pix('Só no Primeiro', '45,00')
    conferir('sem conexão: avisa e continua funcionando', await a.tem('Sem conexão com o servidor') > 0)
    await a.olhar('56-sem-conexao')
    await b.pix('Só no Segundo', '99,00')
    await b.sincronizado()
    await a.rede(true)
    await a.voltarAba()
    conferir('conflito: pergunta em vez de escolher', await a.tem('Este cofre mudou em dois aparelhos') > 0 && /Só neste aparelho\s+Só no Primeiro, R\$.45,00\s+Só no servidor\s+Só no Segundo, R\$.99,00\s+Escolha/.test(await a.js(`document.querySelector('.conflito').innerText`)), await a.js(`document.querySelector('.conflito')?.innerText`))
    await a.olhar('57-conflito')
    const antes = await noServidor()
    await a.clicar('Usar a deste aparelho')
    await a.ate(`!document.querySelector('.conflito')`)
    await a.sincronizado()
    await b.lista()
    await b.voltarAba()
    conferir('conflito: a escolha chega ao outro navegador', await b.tem('Só no Primeiro') > 0 && !(await b.js('document.body.innerText')).includes('Só no Segundo'))
    conferir('conflito: a versão que perdeu continua no servidor', (await noServidor()).includes(antes[0]))
    // E dá para voltar a ela pela lista.
    await a.menu('Cópias')
    await a.tem('no servidor e em uma pasta')
    await a.ate(`document.querySelectorAll('.versoes button').length > 3`)
    const perdida = await a.js(`(() => { const l = [...document.querySelectorAll('.versoes button')]; const b = l[0]; b.click(); return l.length })()`)
    await a.tem('restaurados')
    await a.lista()
    conferir('conflito: e volta a valer pela lista de versões', perdida > 1 && await a.tem('Só no Segundo') > 0)
    await a.sincronizado()
    await b.voltarAba()
    await b.tem('Só no Segundo')

    // De novo, agora escolhendo a do servidor
    await a.rede(false)
    await a.pix('Vai Ceder', '10,00')
    await a.tem('Sem conexão com o servidor')
    await b.pix('Vai Ficar', '20,00')
    await b.sincronizado()
    await a.rede(true)
    await a.voltarAba()
    await a.tem('Este cofre mudou em dois aparelhos')
    const locais = async (p) => Object.values(await p.guardados())[0]
    const tinha = (await locais(a)).length
    await a.clicar('Usar a do servidor')
    await a.ate(`!document.querySelector('.conflito')`)
    await a.lista()
    conferir('conflito: usar a do servidor troca os dados e guarda a daqui', await a.tem('Vai Ficar') > 0 && !(await a.js('document.body.innerText')).includes('Vai Ceder') && (await locais(a)).length > tinha && await a.sincronizado())

    // Trocar a senha em um vale para o outro, para o servidor e para as cópias
    const antiga = senha
    senha = senhaNova()
    await a.menu('Cofre')
    await a.clicar('Trocar senha')
    await a.escrever('senha', antiga)
    await a.escrever('senha-nova', senha)
    await a.escrever('senha-repetida', senha)
    await a.js(`document.querySelector('dialog form').requestSubmit()`)
    await a.tem('Senha trocada.', 20000)
    const envelopes = async () => {
      const id = readdirSync(copias)[0].slice(-9, -1), c = (await (await api('cofres')).json()).cofres.find((x) => x.id.startsWith(id))
      const deLa = await Promise.all((await noServidor()).map(async (n) => Buffer.from(await (await api(`cofres/${c.id}/${n}`)).arrayBuffer())))
      return new Set([...deLa, ...arquivosDeCopia().map((f) => readFileSync(f))].map((x) => JSON.stringify(lerCabecalho(x).keys)))
    }
    conferir('senha nova: vale em todas as versões do servidor e nas cópias', (await envelopes()).size === 1)
    await b.voltarAba()
    await b.sincronizado()
    const noOutro = (p) => p.js(`(async () => { const r = new Set(), d = await (await navigator.storage.getDirectory()).getDirectoryHandle('boongomoney-novo'); for await (const c of d.values()) for await (const h of c.values()) { const x = new Uint8Array(await (await h.getFile()).arrayBuffer()), t = new DataView(x.buffer).getUint32(4, true); r.add(JSON.stringify(JSON.parse(new TextDecoder().decode(x.slice(8, 8 + t))).keys)) } return r.size })()`)
    await b.ate(`!Object.entries(localStorage).some(([k, x]) => k.includes(':segredo-aqui:') && x)`)
    conferir('senha nova: vale também nas versões do outro navegador', await noOutro(b) === 1)
    await b.clicar('Bloquear')
    await b.entrar(antiga)
    const recusou = await b.tem('Senha incorreta.') > 0
    await b.entrar(senha)
    conferir('senha nova: o outro navegador pede a nova', recusou && await b.ate(`document.querySelector('.abas')`) > 0)

    // Nova frase troca a chave: o outro precisa entrar de novo
    await a.menu('Cofre')
    await a.clicar('Gerar nova frase')
    await a.escrever('senha', senha)
    await a.js(`document.querySelector('dialog form').requestSubmit()`)
    await a.tem('Guardei a frase', 20000)
    await a.js(`document.querySelector('dialog .marcar input').click()`)
    await a.js(`document.querySelector('dialog form').requestSubmit()`)
    await a.tem('Frase trocada.', 20000)
    await b.voltarAba()
    const bloqueou = await b.tem('foi trocada em outro aparelho') > 0
    await b.olhar('58-frase-trocada')
    await b.entrar(senha)
    await b.ate(`document.querySelector('.abas')`)
    await b.sincronizado()
    await b.ate(`!Object.entries(localStorage).some(([k, x]) => k.includes(':segredo-aqui:') && x)`)
    conferir('nova frase: o outro navegador pede a senha e nada fica com a frase antiga', bloqueou && (await envelopes()).size === 1 && await noOutro(b) === 1, bloqueou, (await envelopes()).size, await noOutro(b))

    // Leitores de fatura e todas as páginas, com as regras de segurança do servidor
    await a.menu('Importar')
    await a.ate(`document.querySelector('input[type=file]')`)
    const documento = join(saida, 'fatura-servidor.pdf')
    writeFileSync(documento, pdf(DOCUMENTOS['nubank.pdf']))
    await a.arquivo(documento)
    conferir('servidor: lê PDF com as regras de segurança ligadas', await a.ate(`document.querySelector('.pagina').innerText.includes('Fatura Nubank')`, 15000) > 0)
    for (const nome of ['Fechamento', 'Início']) await a.clicar(nome)
    for (const nome of ['Orçamento', 'Contas fixas', 'Posso comprar', 'Contas e investimentos', 'Metas', 'Aparência']) { await a.menu(nome); await pausa(80) }
    await a.clicar('Menu')
    conferir('servidor: sem uma ponte, o menu não fala em WhatsApp', await a.tem('Cópias e versões') > 0 && !(await a.js('document.body.textContent')).includes('WhatsApp'))

    // O servidor sai e volta, com os dados
    const tinhaLa = await noServidor()
    await compose('down')
    await b.pix('Servidor Desligado', '15,00')
    const avisou = await b.tem('Sem conexão com o servidor') > 0
    await compose('up', '--detach', '--wait')
    const voltou = (await noServidor())[0] === tinhaLa[0]
    await b.voltarAba()
    conferir('servidor desligado: guarda aqui e envia quando ele volta', avisou && voltou && await b.sincronizado() && await b.ate(`!document.body.innerText.includes('Sem conexão com o servidor')`) > 0)
    // Bloquear logo depois de mudar não abandona o envio.
    await b.pix('Última Hora', '5,00', { esperar: false })
    await b.clicar('Bloquear')
    await b.tem('Cofre de Pessoa Exemplo')
    conferir('bloquear termina o envio', await b.sincronizado())
    await b.entrar(senha)
    await b.ate(`document.querySelector('.abas')`)

    // Apagar em um não apaga calado no outro
    await a.voltarAba()
    await a.sincronizado()
    await a.menu('Cofre')
    await a.js(`document.querySelector('.apagar').open = true`)
    conferir('apagar: diz que sai do servidor e o que continua', await a.tem('as cópias na pasta do computador') > 0)
    await a.escrever('apagar', 'apagar')
    await a.clicar('Apagar para sempre')
    await a.tem('Criar meu cofre')
    conferir('apagar: sai do servidor e as cópias ficam', (await noServidor()).length === 0 && arquivosDeCopia().length > 0)
    await b.voltarAba()
    await b.tem('Este cofre não está mais no servidor')
    await b.olhar('59-sumiu')
    await b.clicar('Guardar no servidor de novo')
    conferir('apagar: o outro navegador avisa e pode devolver', await b.ate(`!document.querySelector('.conflito')`) > 0 && await b.sincronizado())

    // Leitura com o Claude: um programa falso faz o papel dele, sem internet e sem conta
    const noClaude = (comando) => docker('exec', 'boongomoney-teste-claude-1', 'sh', '-c', comando)
    const difSalvo = join(saida, 'dificil.pdf')
    writeFileSync(difSalvo, pdf(DIFICIL))
    const importarDificil = async () => { await a.menu('Importar'); await a.ate(`document.querySelector('input[type=file]')`); await a.arquivo(difSalvo) }
    await a.clicar('Criar meu cofre')
    senha = senhaNova()
    for (const [campo, x] of [['nome', 'Pessoa Exemplo'], ['senha-nova', senha], ['senha-repetida', senha]]) await a.escrever(campo, x)
    await a.enviarForm()
    await a.tem('Guarde sua frase')
    await a.js(`document.querySelector('.marcar input').click()`)
    await a.clicar('Entrar')
    await a.tem('Ainda não há gastos')
    await importarDificil()
    conferir('claude: sem login, a importação só avisa que não leu', await a.tem('não encontrou lançamentos') > 0 && !(await a.js('document.body.innerText')).includes('Claude'))
    await noClaude(`touch /claude/entrou; cat > /claude/resposta.json <<'FIM'\n${JSON.stringify({ ...RESPOSTA, lancamentos: RESPOSTA.lancamentos.slice(1) })}\nFIM`)
    await a.arquivo(difSalvo)
    conferir('claude: com login, oferece a leitura e diz para onde o texto vai', await a.tem('Ler com o Claude') > 0 && await a.tem('vai para a Anthropic') > 0)
    await a.js(`document.querySelector('.pedir-claude details').open = true`)
    await a.olhar('61-claude-pedir')
    const mostrado = await a.js(`document.querySelector('.enviado').textContent`)
    conferir('claude: nada sai antes do toque', await noClaude('ls /claude').then((l) => !l.includes('recebido')))
    await a.clicar('Ler com o Claude')
    conferir('claude: leitura que não fecha com o total é recusada', await a.tem('Nada foi aproveitado') > 0 && await a.tem('O Claude leu R$') > 0, await a.js(`document.querySelector('.pedir-claude').innerText`))
    await noClaude('touch /claude/sem-cota')
    await a.clicar('Ler com o Claude')
    conferir('claude: limite do plano esgotado vira aviso', await a.tem('O limite de uso do plano') > 0)
    await noClaude(`rm /claude/sem-cota; cat > /claude/resposta.json <<'FIM'\n${JSON.stringify(RESPOSTA)}\nFIM`)
    await a.clicar('Ler com o Claude')
    await a.tem('Lida com o Claude')
    const lida = await a.js(`document.querySelector('.pagina').innerText`)
    conferir('claude: a fatura vai para a conferência de sempre', /R\$.512,35/.test(lida) && lida.includes('Vence em 12/01/2027') && lida.includes('Novos (3)') && lida.includes('3 de 8') && lida.includes('Pagamentos, que não entram (1)'), lida)
    await a.olhar('62-claude-conferir')
    await a.clicar('Importar fatura')
    conferir('claude: e entra no cofre', await a.tem('3 gastos novos') > 0)
    // O leitor do Nubank acha só uma das compras, como se o banco tivesse mudado o desenho da fatura.
    writeFileSync(difSalvo, pdf(`${DIFICIL}\nNubank\nFATURA 12 JAN 2027\nPagamento total da fatura\nR$ 512,35\nTRANSAÇÕES DE 10 DEZ A 09 JAN\n11 DEZ Supermercado Ficticio R$ 312,45`))
    await importarDificil()
    const faltava = await a.tem('diferente do total da fatura') > 0
    await a.clicar('Ler com o Claude')
    await a.tem('Lida com o Claude')
    const relida = await a.js(`document.querySelector('.pagina').innerText`)
    conferir('claude: também completa a fatura de banco conhecido que não fecha', faltava && relida.includes('Fatura Nubank') && !relida.includes('diferente do total') && !relida.includes('Ler com o Claude') && relida.includes('Pagamentos, que não entram (1)'), relida)
    const [recebido, pedido, ambiente] = await Promise.all(['recebido', 'pedido', 'ambiente'].map((x) => noClaude(`cat /claude/${x}.txt`)))
    conferir('claude: recebe só o texto mostrado, sem dados pessoais', recebido.startsWith(mostrado) && !/PESSOA|Inventada, 123|000\.000|4444|7788/.test(recebido), recebido)
    conferir('claude: roda no Sonnet 5.6, sem ferramentas e sem chave', /--model\nclaude-sonnet-5-6\n/.test(pedido) && /--tools\n\n/.test(pedido) && !/API_KEY|AUTH_TOKEN/.test(ambiente), pedido, ambiente)
    // Com uma chave de API guardada pela própria pessoa, ela vale no lugar do login
    await noClaude('rm /claude/entrou; umask 077; echo sk-ant-inventada > /claude/chave')
    const comChave = await fetch(`${endereco}/api/claude`, { method: 'POST', body: '1| teste', headers: { 'x-boongo': '1' } }).then((r) => r.json())
    conferir('claude: a chave guardada pela pessoa serve no lugar do login', (await (await api('claude')).json()).situacao === 'pronto' && comChave.situacao === 'lida' && /^ANTHROPIC_API_KEY=sk-ant-inventada$/m.test(await noClaude('cat /claude/ambiente.txt')), comChave)
    const { Config: cc, HostConfig: hc, Mounts: mc, NetworkSettings: nc } = JSON.parse(await docker('inspect', 'boongomoney-teste-claude-1'))[0]
    const redesDoApp = JSON.parse(await docker('inspect', 'boongomoney-teste-app-1'))[0]
    conferir('claude: contêiner sem cofres, sem porta e fora da rede do app', mc.map((x) => x.Destination).sort().join() === '/canal,/claude' && !Object.keys(hc.PortBindings ?? {}).length && cc.User === '65532:65532' && hc.ReadonlyRootfs && hc.CapDrop.includes('ALL') && !Object.keys(nc.Networks).some((r) => r in redesDoApp.NetworkSettings.Networks))
    conferir('claude: o app não enxerga o login', !redesDoApp.Mounts.some((x) => x.Destination === '/claude'))

    // Porta fechada para o resto
    const { Config: config, HostConfig: host } = JSON.parse(await docker('inspect', 'boongomoney-teste-app-1'))[0]
    conferir('contêiner: só este computador alcança, sem administrador e sem gravar fora dos dados', Object.values(host.PortBindings).flat().every((x) => x.HostIp === '127.0.0.1') && config.User !== '' && config.User !== 'root' && host.ReadonlyRootfs && host.CapDrop.includes('ALL'))
    conferir('contêiner: outro site não lê os cofres', (await api('cofres', {})).status === 403 && (await api('cofres', { 'x-boongo': '1', origin: 'https://outro.exemplo.com' })).status === 403)

    conferir('servidor: visual em ordem', problemas.length === 0, problemas)
    const erros = [...a.erros, ...b.erros]
    conferir('servidor: sem erros nem bloqueios no console', erros.length === 0, erros)
    console.error(`primeira visita pelo servidor: ${Math.round(primeira / 1024)} KB`)
    await a.fim()
    await b.fim()
  } catch (e) {
    console.error(await compose('logs').catch(() => ''))
    throw e
  } finally {
    // As imagens de teste também saem: a do Claude daqui é a falsa.
    await compose('down', '--volumes', '--rmi', 'all')
  }
  return v
}

// O app visto do celular: entre o navegador e o servidor fica uma imitação da Cloudflare, com login, queda e versão nova.
async function percorrerCelular() {
  const v = {}, problemas = [], FORA = 'celular.exemplo.com', pasta = join(saida, 'celular'), juntar = join(saida, 'compose-celular.json')
  const conferir = (nome, certo, ...vistos) => { v[nome] = certo; if (!certo) console.error(nome, ...vistos) }
  rmSync(pasta, { recursive: true, force: true })
  mkdirSync(join(pasta, 'copias'), { recursive: true })
  const livre = () => new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)) }) })
  const [porta, portaDeFora] = [await livre(), await livre()]
  const docker = (...args) => new Promise((ok, erro) => {
    const c = spawn('docker', args, { cwd: aqui, env: { ...process.env, MSYS_NO_PATHCONV: '1', BOONGO_PORTA: String(porta), BOONGO_COPIAS: join(pasta, 'copias'), BOONGO_CELULAR: FORA, BOONGO_TUNEL: pasta } })
    let s = ''
    for (const f of [c.stdout, c.stderr]) f.on('data', (d) => (s += d))
    c.on('exit', (n) => (n === 0 ? ok(s.trim()) : erro(new Error(`docker ${args.join(' ')}\n${s}`))))
  })
  const compose = (...args) => docker('compose', '-p', 'boongomoney-celular-teste', '-f', 'compose.yml', '-f', juntar, ...args)
  writeFileSync(juntar, JSON.stringify({ services: { app: { image: 'boongomoney-celular-teste:local' } } }))

  // "dentro" deixa passar; "vencida" e "desviada" pedem login; "pc-desligado" é o que a Cloudflare responde sem o túnel.
  let modo = 'dentro', nova = false, voltas = 0
  const CODIGO = 'ab'.repeat(32), sockets = new Set()
  const deFora = createServer((req, res) => {
    if (req.url.startsWith('/login-falso')) { modo = 'dentro'; voltas++; return res.writeHead(302, { location: `http://localhost:${portaDeFora}/entrar` }).end() }
    // Um pedido que nunca termina, como numa internet que oscila.
    if (req.url === '/leitores/parado') return
    if (modo === 'pc-desligado') return res.writeHead(530).end('error code: 1033')
    if (modo !== 'dentro') {
      if (modo === 'vencida' && req.headers['x-requested-with'] === 'XMLHttpRequest') return res.writeHead(401).end()
      return res.writeHead(302, { location: req.headers['sec-fetch-dest'] === 'document' ? `http://127.0.0.1:${portaDeFora}/login-falso` : `https://equipe-teste.cloudflareaccess.com/cdn-cgi/access/login/${FORA}?kid=${CODIGO}&meta=x` }).end()
    }
    const headers = { ...req.headers, host: FORA, 'x-forwarded-proto': 'https', ...(req.headers.origin && { origin: `https://${FORA}` }) }
    const mudar = nova && { '/': (t) => t.replace('<title>BoongoMoney', `<title>${nova}`), '/sw.js': (t) => t.replace(/VERSAO = '/, `VERSAO = '${nova}-`) }[req.url]
    if (mudar) { delete headers['accept-encoding']; delete headers['if-none-match'] }
    req.pipe(request({ host: '127.0.0.1', port: porta, path: req.url, method: req.method, headers }, (r) => {
      // Na imitação não há HTTPS, e esta regra faria o Chrome exigir.
      const cab = { ...r.headers }
      delete cab['strict-transport-security']
      if (!mudar) return r.pipe(res.writeHead(r.statusCode, cab))
      delete cab['content-length']
      delete cab.etag
      let t = ''
      r.setEncoding('utf8').on('data', (d) => (t += d)).on('end', () => res.writeHead(r.statusCode, cab).end(mudar(t)))
    }).on('error', () => res.destroy()))
  })
  deFora.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
  const abrirDeFora = () => new Promise((ok) => deFora.listen(portaDeFora, '127.0.0.1', ok))
  const cairInternet = () => new Promise((ok) => { deFora.close(ok); for (const s of sockets) s.destroy() })

  // Regras do ligar-celular, sem Docker nem internet
  conferir('túnel: só aceita um endereço de verdade', ['dinheiro.exemplo.com', 'a-b.exemplo.com.br'].every(enderecoValido) && !['exemplo', 'exemplo.com', 'https://a.exemplo.com', 'a.exemplo.com/x', '-a.exemplo.com', 'a.exemplo.com\nx: 1'].some(enderecoValido))
  await compose('down', '--volumes')
  try {
    writeFileSync(join(pasta, 'config.yml'), configuracao({ id: randomUUID(), endereco: FORA, equipe: 'equipe-teste', codigo: CODIGO }))
    const IMAGEM = readFileSync(join(aqui, 'compose.yml'), 'utf8').match(/image: (cloudflare\/cloudflared\S+)/)[1]
    const regra = (...args) => docker('run', '--rm', '--network', 'none', '-v', `${pasta}:/etc/cloudflared:ro`, IMAGEM, 'tunnel', '--config', '/etc/cloudflared/config.yml', 'ingress', ...args)
    const [, valida, certa, outra, servicos] = await Promise.all([
      compose('up', '--detach', '--build', '--wait'), regra('validate'), regra('rule', `https://${FORA}/`), regra('rule', 'https://outro.exemplo.com/'),
      docker('compose', '--profile', 'celular', '-f', 'compose.yml', 'config', '--format', 'json'),
    ])
    conferir('túnel: o cloudflared aceita as regras e só atende o endereço', /OK/.test(valida) && certa.includes('http://app:8080') && outra.includes('http_status:404'), valida, certa, outra)
    const { tunel, app } = JSON.parse(servicos).services
    conferir('túnel: sem porta, sem gravar e sem os cofres nem a autorização da conta', !tunel.ports && tunel.read_only && tunel.cap_drop.includes('ALL') && tunel.volumes.length === 1 && tunel.volumes[0].read_only && tunel.volumes[0].target === '/etc/cloudflared' && app.ports.every((x) => x.host_ip === '127.0.0.1'))

    await abrirDeFora()
    const buscar = (url, o) => fetch(url.replace(`https://${FORA}`, `http://127.0.0.1:${portaDeFora}`), o)
    const situacao = async (m) => { modo = m; return JSON.stringify(await conferirLogin(FORA, buscar)) }
    conferir('túnel: percebe quando o login está na frente e quando não está', await situacao('vencida') === JSON.stringify({ situacao: 'protegido', equipe: 'equipe-teste', codigo: CODIGO }) && await situacao('dentro') === '{"situacao":"aberto"}' && await situacao('pc-desligado') === '{"situacao":"aberto"}')
    modo = 'dentro'

    const p = await pagina({ endereco: `http://localhost:${portaDeFora}` })
    const olhar = async (nome) => { await p.js('scrollTo(0, 0)'); problemas.push(...(await p.problemas()).map((x) => `${nome}: ${x}`)); await p.foto(nome) }
    const noServidor = async () => { const cab = { 'x-boongo': '1' }, { cofres: [c] } = await (await fetch(`http://localhost:${porta}/api/cofres`, { headers: cab })).json(); return c?.versao }
    const sincronizado = async (ms = 8000) => { for (const fim = Date.now() + ms; Date.now() < fim; await pausa(60)) { const g = Object.values(await p.guardados())[0]; if (g && g[0] === (await noServidor())) return true } return false }
    const pix = async (nome) => { const antes = Object.values(await p.guardados())[0]?.[0]; await p.clicar('+ Lançar'); await p.clicar('Pix, boleto'); await p.escrever('valor', '10,00'); await p.escrever('onde', nome); await p.js(`document.querySelector('dialog form').requestSubmit()`); await p.ate(`!document.querySelector('dialog')`); for (const fim = Date.now() + 5000; Object.values(await p.guardados())[0]?.[0] === antes && Date.now() < fim; ) await pausa(50) }
    const voltarAba = () => p.js(`document.dispatchEvent(new Event('visibilitychange'))`)
    // A página troca de endereço no meio da espera.
    const chegar = async (condicao) => { for (const fim = Date.now() + 10_000; Date.now() < fim; await pausa(50)) if (await p.js(`!!(${condicao})`).catch(() => false)) return; await p.ate(condicao, 1) }
    const entrar = async () => { await chegar(`document.body.innerText.includes('Cofre de Pessoa Exemplo')`); await p.escrever('senha', senha); await p.enviarForm(); await p.ate(`document.querySelector('.abas')`) }
    const lista = async () => { await p.clicar('Lançamentos'); await p.ate(`document.querySelector('.abas [aria-current]').textContent === 'Lançamentos'`) }
    const senha = senhaNova()

    await p.ir()
    await p.clicar('Criar meu cofre')
    for (const [campo, x] of [['nome', 'Pessoa Exemplo'], ['senha-nova', senha], ['senha-repetida', senha]]) await p.escrever(campo, x)
    await p.enviarForm()
    await p.tem('Guarde sua frase')
    await p.js(`document.querySelector('.marcar input').click()`)
    await p.clicar('Entrar')
    await p.tem('Ainda não há gastos')
    await pix('Antes de Vencer')
    conferir('celular: usa o cofre pelo endereço de fora', await sincronizado())
    await p.ate(`navigator.serviceWorker.controller`)
    const { errors: noManifesto, data: manifesto } = await p.cmd('Page.getAppManifest')
    const { installabilityErrors } = await p.cmd('Page.getInstallabilityErrors')
    // O teste usa um contexto descartável, que o Chrome trata como janela anônima.
    const impedem = installabilityErrors.filter((x) => x.errorId !== 'in-incognito')
    conferir('celular: o Chrome aceita instalar', noManifesto.length === 0 && JSON.parse(manifesto).name === 'BoongoMoney' && impedem.length === 0, noManifesto, impedem)
    await p.menu('Aparência')
    conferir('celular: explica como instalar', await p.tem('Usar como aplicativo') > 0)
    await olhar('63-instalar')

    // A entrada venceu, das duas formas que a Cloudflare pode responder
    for (const [como, gasto] of [['vencida', 'Durante o Aviso'], ['desviada', 'Durante o Desvio']]) {
      modo = como
      await pix(gasto)
      const avisou = await p.tem('Sua entrada pela internet venceu') > 0 && !(await p.js('document.body.innerText')).includes('Sem conexão')
      if (como === 'vencida') await olhar('64-entrada-vencida')
      const antes = voltas
      await p.clicar('Entrar de novo')
      for (const fim = Date.now() + 5000; voltas === antes && Date.now() < fim; ) await pausa(20)
      await entrar()
      await lista()
      conferir(`celular: entrada ${como}: avisa, volta pelo login e envia o que ficou`, avisou && voltas === antes + 1 && await p.tem(gasto) > 0 && await sincronizado() && !(await p.js('document.body.innerText')).includes('venceu'))
    }
    modo = 'vencida'
    await p.recarregar()
    conferir('celular: entrada vencida ao abrir: avisa e abre o cofre daqui', await p.tem('Sua entrada pela internet venceu') > 0 && (await entrar(), true))
    modo = 'dentro'

    // Um PDF lido uma vez deixa o leitor guardado
    const documento = join(pasta, 'fatura.pdf')
    writeFileSync(documento, pdf(DOCUMENTOS['nubank.pdf']))
    const importar = async () => { await p.menu('Importar'); await p.ate(`document.querySelector('input[type=file]')`); await p.arquivo(documento); return await p.ate(`document.querySelector('.pagina').innerText.includes('Fatura Nubank')`, 15000) > 0 }
    await importar()
    await lista()

    // Sem internet e com o computador desligado
    for (const [como, gasto] of [['sem internet', 'Lançado no Metrô'], ['computador desligado', 'Lançado com PC Desligado']]) {
      if (como === 'sem internet') await cairInternet(); else modo = 'pc-desligado'
      await p.recarregar()
      const avisou = await p.tem('Dá para abrir os cofres guardados neste aparelho') > 0
      await entrar()
      await pix(gasto)
      const leu = await importar()
      if (como === 'sem internet') await abrirDeFora()
      modo = 'dentro'
      await lista()
      await voltarAba()
      conferir(`celular: ${como}: abre, lança, lê fatura e envia depois`, avisou && leu && await p.tem(gasto) > 0 && await sincronizado(), avisou, leu)
    }

    // Versão nova do app: espera a pessoa terminar
    nova = 'Outra'
    await voltarAba()
    await p.tem('Há uma versão nova do app')
    await olhar('74-versao-nova')
    await p.js(`fetch('leitores/parado').catch(() => {}); 1`)
    await pausa(300)
    await p.clicar('Atualizar')
    await chegar(`document.title === 'Outra' && document.querySelector('main')`)
    await entrar()
    conferir('celular: com o cofre aberto, avisa da versão nova e troca com um toque', !(await p.js('document.body.innerText')).includes('Há uma versão nova'))
    nova = 'Nova'
    await p.js('window.mesma = true')
    await voltarAba()
    await p.ate(`(window.r ??= null, navigator.serviceWorker.getRegistration().then((x) => (window.r = x)), window.r?.waiting)`)
    await pausa(2000)
    const esperou = await p.js(`window.mesma === true && !!document.querySelector('.abas')`)
    await p.clicar('Bloquear')
    await chegar(`document.title === 'Nova' && document.querySelector('main')`)
    await entrar()
    conferir('celular: versão nova entra só depois de bloquear, e a antiga sai', esperou && (await p.js('caches.keys()')).length === 1, await p.js('caches.keys()'))
    const guardadas = await p.js(`caches.keys().then(async ([n]) => (await (await caches.open(n)).keys()).map((x) => new URL(x.url).pathname))`)
    conferir('celular: o que fica guardado são só as páginas', guardadas.includes('/') && guardadas.includes('/app_bg.wasm') && !guardadas.some((x) => /api|entrar|login/.test(x)), guardadas)

    conferir('celular: visual em ordem', problemas.length === 0, problemas)
    conferir('celular: sem erros no console', p.erros.length === 0, p.erros)
    await p.fim()
  } catch (e) {
    console.error(await compose('logs').catch(() => ''))
    throw e
  } finally {
    if (deFora.listening) await cairInternet()
    await compose('down', '--volumes', '--rmi', 'all')
  }
  return v
}

// O que chega pelo WhatsApp: a pessoa liga, a ponte manda cifrado e nada entra sem ela aceitar.
async function percorrerConferir() {
  const v = {}, problemas = [], copias = join(saida, 'copias-conferir'), juntar = join(saida, 'compose-conferir.json')
  const conferir = (nome, certo, ...vistos) => { v[nome] = certo; if (!certo) console.error(nome, ...vistos) }
  rmSync(copias, { recursive: true, force: true })
  mkdirSync(copias)
  const porta = await new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)) }) })
  const endereco = `http://localhost:${porta}`, senha = senhaNova()
  let ponte = 'sim'
  const compose = (...args) => new Promise((ok, erro) => {
    const c = spawn('docker', ['compose', '-p', 'boongomoney-conferir-teste', '-f', 'compose.yml', '-f', juntar, ...args], { cwd: aqui, env: { ...process.env, BOONGO_PORTA: String(porta), BOONGO_COPIAS: copias, BOONGO_WHATSAPP: ponte } })
    let s = ''
    for (const f of [c.stdout, c.stderr]) f.on('data', (d) => (s += d))
    c.on('exit', (n) => (n === 0 ? ok(s.trim()) : erro(new Error(`docker compose ${args.join(' ')}\n${s}`))))
  })
  const api = (caminho, o = {}) => fetch(`${endereco}/api/cofres${caminho}`, { ...o, headers: { 'x-boongo': '1' } })
  writeFileSync(juntar, JSON.stringify({ services: { app: { image: 'boongomoney-conferir-teste:local' } } }))
  await compose('down', '--volumes')
  try {
    await compose('up', '--detach', '--build', '--wait')
    const p = await pagina({ endereco })
    const olhar = async (nome) => { await p.js('scrollTo(0, 0)'); problemas.push(...(await p.problemas()).map((x) => `${nome}: ${x}`)); await p.foto(nome) }
    const voltarAba = (q = p) => q.js(`document.dispatchEvent(new Event('visibilitychange'))`)
    const texto = async (q = p) => (await q.js(`document.querySelector('.pagina').innerText`)).replace(/\u00a0/g, ' ')
    const cartaoDe = (nome) => `[...document.querySelectorAll('.decidir li')].find((l) => l.innerText.includes(${JSON.stringify(nome)}))`
    const tocar = async (nome, botao) => { const b = `[...(${cartaoDe(nome)})?.querySelectorAll('button') ?? []].find((b) => b.textContent.startsWith(${JSON.stringify(botao)}))`; await p.ate(b); await p.js(`${b}.click()`) }
    const cofre = async () => (await (await api('')).json()).cofres[0].id
    const caixa = async () => (await api(`/${await cofre()}/entrada`)).json()
    const quando = async (teste, ms = 8000) => { for (const fim = Date.now() + ms; Date.now() < fim; await pausa(60)) if (await teste()) return true; return false }
    const falhaDe = (o) => mandar({ endereco, ...o }).then(() => '', (e) => e.codigo)
    const dia = (n = 0) => { const d = new Date(); d.setDate(d.getDate() - n); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((x) => String(x).padStart(2, '0')).join('-') }

    await p.ir()
    await p.clicar('Criar meu cofre')
    for (const [campo, x] of [['nome', 'Pessoa Exemplo'], ['senha-nova', senha], ['senha-repetida', senha]]) await p.escrever(campo, x)
    await p.enviarForm()
    await p.tem('Guarde sua frase')
    const frase = await p.js(`[...document.querySelectorAll('.palavras li')].map((l) => l.lastChild.textContent.trim()).join(' ')`)
    await p.js(`document.querySelector('.marcar input').click()`)
    await p.clicar('Entrar')
    await p.clicar('Cadastrar um cartão')
    for (const [campo, x] of [['cartao-nome', 'Cartão Roxo'], ['fechamento', '3'], ['vencimento', '10'], ['final', '1234']]) await p.escrever(campo, x)
    await p.escolher('banco', 'nubank')
    await p.js(`document.querySelector('dialog form').requestSubmit()`)
    await p.ate(`!document.querySelector('dialog')`)
    await quando(async () => (await (await api('')).json()).cofres.length === 1)
    const mercado = { mensagem: 'm1', texto: 'mercado de hoje', gasto: { onde: 'Mercado Exemplo', valor: 15990, forma: 'credito', cartao_final: '1234', data: dia() } }
    conferir('whatsapp: desligado, nada é aceito', await falhaDe(mercado) === 'desligado' && (await caixa()).chave === null)

    await p.menu('WhatsApp')
    await p.tem('Receber pelo WhatsApp')
    await p.ate(`!document.querySelector('.aviso')`, 12000); await olhar('65-whatsapp-ligar')
    await p.clicar('Receber neste cofre')
    conferir('whatsapp: liga com um toque e o servidor recebe só a chave pública', await p.tem('Nada para conferir') > 0 && await quando(async () => Buffer.from((await caixa()).chave ?? '', 'base64').length === 65))

    const entregues = []
    const nubank = pdf(DOCUMENTOS['nubank.pdf'])
    for (const o of [mercado,
      { mensagem: 'm2', gasto: { onde: 'Loja Exemplo', valor: 30000, forma: 'credito', cartao_final: '1234', parcelas: 3, data: dia(1) } },
      { mensagem: 'm3', texto: 'pix de ontem', gasto: { onde: '', valor: 4550, forma: 'pix', data: dia(1) } },
      { mensagem: 'm4', arquivo: { nome: 'fatura-nubank.pdf', bytes: nubank } }]) { entregues.push(await mandar({ endereco, ...o })); await pausa(5) }
    entregues.push(await mandar({ endereco, ...mercado }))
    conferir('whatsapp: a mesma mensagem só entra uma vez', entregues.join() === 'novo,novo,novo,novo,repetido', entregues)
    const { chave, itens } = await caixa(), id = await cofre(), estranho = 'e'.repeat(32)
    const bruto = Buffer.from(await (await api(`/${id}/entrada/${itens[0].id}`)).arrayBuffer())
    conferir('whatsapp: o servidor só tem o item fechado', itens.length === 4 && bruto.subarray(0, 4).toString() === 'BGE1' && !['Mercado', 'mercado', '15990', 'gasto'].some((t) => bruto.includes(t)))
    // Fechado para outro item: é o mesmo que alguém trocar o conteúdo no caminho.
    await api(`/${id}/entrada/${estranho}`, { method: 'PUT', body: await fechar(Buffer.from(chave, 'base64'), id, 'f'.repeat(32), { v: 1, recebido: dia(), gasto: mercado.gasto }) })

    await voltarAba()
    await p.tem('Chegou pelo WhatsApp (5)')
    const chegou = await texto()
    conferir('whatsapp: mostra o que entendeu de cada item', ['Mercado Exemplo', 'R$ 159,90', 'Cartão Roxo · fatura de', '“mercado de hoje”', '3x de R$ 100,00', 'Gasto sem nome', 'Falta dizer onde foi.', 'fatura-nubank.pdf', 'Lançar os 2 prontos', 'fechado com outra chave'].every((t) => chegou.includes(t)), chegou)
    await olhar('66-whatsapp-conferir')
    await p.cmd('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 2, mobile: true })
    problemas.push(...(await p.problemas()).map((x) => `320 px: ${x}`))
    await p.cmd('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true })
    await p.clicar('Início')
    await p.tem('5 itens do WhatsApp para conferir')
    await olhar('67-whatsapp-aviso')

    // Lançar com um toque, desfazer e lançar de novo
    await p.clicar('Conferir')
    await tocar('Mercado Exemplo', 'Lançar')
    const saiu = await p.tem('Chegou pelo WhatsApp (4)') > 0
    await p.clicar('Desfazer')
    const voltou = await p.tem('Chegou pelo WhatsApp (5)') > 0
    await tocar('Mercado Exemplo', 'Lançar')
    await p.tem('Chegou pelo WhatsApp (4)')
    conferir('whatsapp: lança com um toque e desfazer devolve o item', saiu && voltou)

    // Completar o que faltou
    await tocar('Gasto sem nome', 'Completar')
    await p.ate(`document.getElementById('valor')`)
    const preenchido = await p.js(`document.getElementById('valor').value + document.querySelector('dialog [aria-pressed=true]').textContent + document.getElementById('data').value`)
    await olhar('68-whatsapp-completar')
    await p.escrever('onde', 'Feira Exemplo')
    await p.js(`document.querySelector('dialog form').requestSubmit()`)
    conferir('whatsapp: completar já vem preenchido', await p.tem('Chegou pelo WhatsApp (3)') > 0 && preenchido.replace(/\u00a0/g, ' ') === `R$ 45,50Pix, boleto ou dinheiro${dia(1)}`, preenchido)

    // Outra mensagem com a mesma compra
    await mandar({ endereco, ...mercado, mensagem: 'm5' })
    await voltarAba()
    await p.tem('Pode ser repetido')
    const repetido = await p.js(`${cartaoDe('Pode ser repetido')}.innerText`)
    await p.ate(`!document.querySelector('.aviso')`, 12000); await olhar('69-whatsapp-repetido')
    await tocar('Pode ser repetido', 'Descartar')
    await tocar('outra chave', 'Descartar')
    conferir('whatsapp: avisa quando a compra já está no app', repetido.includes('Mercado Exemplo,') && repetido.includes('Lançar mesmo assim') && await p.tem('Chegou pelo WhatsApp (2)') > 0, repetido)

    // Fatura em PDF: passa pela conferência de sempre
    await tocar('fatura-nubank.pdf', 'Abrir e conferir')
    await p.tem('Fatura Nubank', 15000)
    await p.clicar('Importar fatura')
    await p.ate(`document.querySelector('.pagina').innerText.includes('importada')`)
    await p.menu('WhatsApp')
    conferir('whatsapp: a fatura em PDF abre na importação e sai da caixa', await p.tem('Chegou pelo WhatsApp (1)') > 0 && (await texto()).includes('Loja Exemplo'))

    // Outro aparelho vê só o que falta
    await quando(async () => { const g = Object.values(await p.guardados())[0], b = await p.js(`Object.entries(localStorage).find(([k, x]) => k.includes(':base:') && x)?.[1]`); return g[0] === b })
    const q = await pagina({ endereco })
    await q.ir()
    await q.clicar('Cofre de Pessoa Exemplo').catch(() => {})
    await q.escrever('senha', senha)
    await q.enviarForm()
    conferir('whatsapp: outro aparelho mostra só o que falta', await q.tem('1 item do WhatsApp para conferir') > 0)
    conferir('whatsapp: sem erros no outro aparelho', q.erros.length === 0, q.erros)
    await q.fim()

    // Depois de um minuto, o que foi tratado sai do servidor; a mensagem continua lembrada
    conferir('whatsapp: por um minuto, o servidor ainda guarda o que foi tratado', (await caixa()).itens.length === 6)
    await p.js(`(() => { const D = Date; window.Date = class extends D { constructor(...a) { a.length ? super(...a) : super(D.now() + 90000) } static now() { return D.now() + 90000 } } })()`)
    await voltarAba()
    conferir('whatsapp: depois, apaga do servidor e a mensagem não volta', await quando(async () => (await caixa()).itens.length === 1) && await mandar({ endereco, ...mercado }) === 'repetido', (await caixa()).itens)

    await p.clicar('Bloquear')
    await p.ate(`document.getElementById('senha')`)
    conferir('whatsapp: bloqueado, nada do que chegou aparece', !(await p.js('document.body.innerText')).includes('WhatsApp'))
    // Quem já recebe não perde a página se o servidor deixar de dizer que há uma ponte
    ponte = ''
    await compose('up', '--detach', '--wait')
    await p.ir()
    await p.clicar('Cofre de Pessoa Exemplo').catch(() => {})
    await p.escrever('senha', senha)
    await p.enviarForm()
    conferir('whatsapp: quem já recebe continua vendo a página', (await (await api('')).json()).whatsapp === false && await p.tem('1 item do WhatsApp para conferir') > 0)
    await p.menu('WhatsApp')
    await p.clicar('Parar de receber pelo WhatsApp')
    await olhar('70-whatsapp-parar')
    // Uma busca lenta em andamento não pode religar o que a pessoa acabou de desligar
    await p.js(`(() => { const f = window.fetch; window.fetch = async (u, o) => { const r = await f(u, o); if (/\\/entrada$/.test(String(u?.url ?? u)) && (o?.method ?? u?.method ?? 'GET') === 'GET') { window.lentas = (window.lentas ?? 0) + 1; await new Promise((ok) => setTimeout(ok, 1500)) } return r } })()`)
    await voltarAba()
    await p.ate('window.lentas > 0')
    await p.clicar('Parar de receber')
    conferir('whatsapp: parar apaga a caixa e recusa novos', await p.tem('Receber neste cofre') > 0 && await quando(async () => (await caixa()).chave === null) && (await pausa(2000), (await caixa()).chave === null) && (await caixa()).itens.length === 0 && await falhaDe({ ...mercado, mensagem: 'm9' }) === 'desligado')
    await p.clicar('Menu')
    conferir('whatsapp: sem ponte e sem receber, some do menu', await p.tem('Cópias e versões') > 0 && !(await p.js('document.body.textContent')).includes('WhatsApp'))
    await p.clicar('Cópias e versões')
    writeFileSync(join(saida, 'whatsapp.json'), JSON.stringify({ senha, frase }))
    conferir('whatsapp: o app atual abre o cofre', await p.conferirNoAppAtual('whatsapp', join(saida, 'whatsapp.json')))
    conferir('whatsapp: visual em ordem', problemas.length === 0, problemas)
    conferir('whatsapp: sem erros no console', p.erros.length === 0, p.erros)
    await p.fim()
  } catch (e) {
    console.error(await compose('logs').catch(() => ''))
    throw e
  } finally {
    await compose('down', '--volumes', '--rmi', 'all')
  }
  return v
}

async function medir() {
  const carregar = [], abrir = []
  let kb = 0
  for (let i = 0; i < 3; i++) {
    const p = await pagina({ lento: true })
    await p.ir()
    carregar.push(await p.ate(`document.querySelector('.salvar')`))
    kb = p.bytes / 1024
    await p.arquivo(join(saida, 'teste.bgm'))
    await p.escrever('senha', esperado.senha)
    const antes = await p.js('performance.now()')
    await p.enviarForm()
    abrir.push(await p.ate(`document.querySelector('.grafico')`) - antes)
    await p.fim()
  }
  return { 'KB baixados (gzip)': Math.round(kb), 'ms até aparecer': Math.round(mediana(carregar)), 'ms para importar, salvar e mostrar': Math.round(mediana(abrir)) }
}

let falhou = true
try {
  // SO=Ajustes roda só um percurso, para acertar uma tela mais rápido.
  const percursos = [percorrerCofre, percorrerLancamentos, percorrerFechamento, percorrerCartoes, percorrerBusca, percorrerAjustes, percorrerPlanejamento, percorrerPatrimonio, percorrerImportar, percorrerVisual, percorrerServidor, percorrerCelular, percorrerConferir].filter((f) => f.name.endsWith(process.env.SO ?? ''))
  // Seis por vez, os do servidor primeiro: todos juntos ocupam o processador inteiro, e os prazos passam a falhar por acaso.
  const fila = percursos.reverse(), resultados = []
  await Promise.all(Array.from({ length: 6 }, async () => { while (fila.length) resultados.push(await fila.shift()()) }))
  const verificacoes = Object.assign({}, ...resultados)
  const r = { verificacoes, ...(!process.env.SO && { 'celular e rede lentos simulados': await medir() }) }
  console.log(JSON.stringify(r, null, 2))
  falhou = Object.values(verificacoes).some((x) => x !== true)
} catch (e) {
  console.error(e)
} finally {
  const saiu = new Promise((ok) => chrome.on('exit', ok))
  await enviar('Browser.close').catch(() => {})
  await saiu
  servidor.close()
  rmSync(perfil, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
process.exit(falhou ? 1 : 0)
