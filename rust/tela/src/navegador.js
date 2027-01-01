// Acesso ao navegador que o Rust não alcança direto: arquivos privados (OPFS), travas entre abas e eventos.

// Pasta própria: o app novo nunca toca nos cofres do app atual ("boongomoney").
const RAIZ = 'boongomoney-novo'

async function pasta(caminho, create = false) {
  let d = await navigator.storage.getDirectory()
  for (const parte of [RAIZ, ...caminho.split('/').filter(Boolean)]) d = await d.getDirectoryHandle(parte, { create })
  return d
}

const inexistente = (e) => e?.name === 'NotFoundError'

/**
 * Nomes em uma pasta. Pasta que não existe conta como vazia; outras falhas são informadas.
 * Arquivo de zero byte é gravação que nunca terminou, por exemplo numa queda de energia, e fica de fora.
 */
export async function listar(caminho, tipo) {
  try {
    const nomes = []
    for await (const [nome, item] of (await pasta(caminho)).entries()) {
      if (item.kind !== tipo || (tipo === 'file' && (await item.getFile()).size === 0)) continue
      nomes.push(nome)
    }
    return nomes
  } catch (e) {
    if (inexistente(e)) return []
    throw e
  }
}

export async function ler(caminho, nome, limite) {
  const arquivo = await (await (await pasta(caminho)).getFileHandle(nome)).getFile()
  return new Uint8Array(await arquivo.slice(0, limite).arrayBuffer())
}

/** O navegador só troca o arquivo quando a escrita termina; uma queda no meio não deixa arquivo pela metade. */
export async function gravar(caminho, nome, bytes) {
  const d = await pasta(caminho, true)
  // Ao regravar uma versão que já existe, uma falha não pode levar a original junto.
  const existia = await d.getFileHandle(nome).then(() => true, () => false)
  const destino = await d.getFileHandle(nome, { create: true })
  let saida
  try {
    saida = await destino.createWritable()
    await saida.write(bytes)
    await saida.close()
  } catch (e) {
    await saida?.abort().catch(() => {})
    if (!existia) await apagar(caminho, nome).catch(() => {})
    throw e
  }
}

export async function apagar(caminho, nome, tudo = false) {
  try {
    await (await pasta(caminho)).removeEntry(nome, { recursive: tudo })
  } catch (e) {
    if (!inexistente(e)) throw e
  }
}

export const disponivel = () => !!navigator.storage?.getDirectory && !!navigator.locks && !!globalThis.FileSystemFileHandle?.prototype.createWritable

/** Pede ao navegador para não apagar os dados quando faltar espaço. */
export const manter = () => void navigator.storage?.persist?.().catch(() => {})

/** Reserva o cofre para esta aba. Devolve a função que libera, ou null se outra aba já o abriu. */
export const travar = (nome) =>
  new Promise((ok, erro) => {
    navigator.locks
      .request(`${RAIZ}/${nome}`, { ifAvailable: true }, (trava) => (trava ? new Promise((soltar) => ok(() => soltar())) : ok(null)))
      .catch(erro)
  })

export function baixar(nome, bytes) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
  const a = document.createElement('a')
  a.href = url
  a.download = nome
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** Abre a folha como janela modal do navegador: prende o foco, aceita Esc e o "voltar" do celular. */
export function mostrar(id) {
  const d = document.getElementById(id)
  if (!d || d.open) return
  const sair = () => d.querySelector('.fechar')?.click()
  d.addEventListener('cancel', (e) => {
    if (e.target !== d) return
    e.preventDefault()
    sair()
  })
  d.addEventListener('close', () => d.isConnected && !d.dataset.fim && sair())
  // Um toque fora fecha, mas não joga fora o que já foi preenchido.
  d.addEventListener('click', (e) => {
    const r = d.getBoundingClientRect()
    const fora = e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right
    if (e.target === d && fora && d.dataset.mudou !== 'true') sair()
  })
  d.showModal()
}

/** Fecha e devolve o foco ao botão que abriu. */
export function esconder(id) {
  const d = document.getElementById(id)
  if (!d) return
  d.dataset.fim = '1'
  d.close()
}

export const aoTopo = () => scrollTo(0, 0)

// Histórico: cada página aberta é uma entrada, para o "voltar" do celular e do navegador.
// O endereço não muda. `n` é a profundidade e `y`, a rolagem de quando a pessoa saiu dali.
let zerando = false
const entrada = () => history.state ?? {}

export function empilhar(pagina) {
  history.replaceState({ ...entrada(), y: scrollY }, '')
  history.pushState({ n: (entrada().n ?? 0) + 1, pagina }, '')
  aoTopo()
}

export const voltar = () => history.back()

/** Volta ao começo sem avisar o app: ao abrir e ao bloquear, as páginas de antes deixam de valer. */
export function zerarPilha() {
  const { n } = entrada()
  if (!n) return history.replaceState({}, '')
  zerando = true
  history.go(-n)
}

function aoVoltar(aviso) {
  if (zerando) return void ((zerando = false), history.replaceState({}, ''))
  const folha = document.querySelector('dialog[open] .fechar')
  if (folha) {
    // O Chrome do celular já fecha a folha antes de chegar aqui. Nos outros, o "voltar" fecha só a folha.
    folha.click()
    return history.forward()
  }
  const { pagina = 0, y } = entrada()
  aviso(`voltar:${pagina}`)
  if (y !== undefined) requestAnimationFrame(() => requestAnimationFrame(() => scrollTo(0, y)))
}

/** "claro", "escuro" ou vazio, para seguir o aparelho. */
export function usarTema(t) {
  try {
    t ? localStorage.setItem(`${RAIZ}:tema`, t) : localStorage.removeItem(`${RAIZ}:tema`)
  } catch {
    // Sem armazenamento, vale só até fechar a página.
  }
  window.usarTema(t || null)
}

export const copiar = (texto) => navigator.clipboard.writeText(texto)

export function lembrar(chave, valor) {
  try {
    if (valor !== undefined) localStorage.setItem(`${RAIZ}:${chave}`, valor)
    return localStorage.getItem(`${RAIZ}:${chave}`) ?? undefined
  } catch {
    return undefined
  }
}

export const data = (ms) => new Date(ms).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

/** `aviso` recebe "uso", "oculta", "visivel" ou "voltar:<página>"; em "sair", devolve true se ainda há algo por gravar. */
export function observar(aviso) {
  for (const e of ['pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(e, () => aviso('uso'), { passive: true, capture: true })
  // Escolher de novo o mesmo arquivo também precisa avisar o app.
  document.addEventListener('click', (e) => e.target.type === 'file' && (e.target.value = ''))
  document.addEventListener('visibilitychange', () => aviso(document.hidden ? 'oculta' : 'visivel'))
  history.scrollRestoration = 'manual'
  addEventListener('popstate', () => aoVoltar(aviso))
  addEventListener('beforeunload', (e) => {
    if (aviso('sair')) e.preventDefault()
  })
}

// ---------- Servidor ----------

/** Devolve [situação, corpo]; situação 0 é falta de conexão, e 401, login da Cloudflare vencido. `corpo` pequeno sai mesmo se a pessoa fechar a página. */
export async function pedir(metodo, caminho, corpo, espera) {
  try {
    const r = await fetch(new URL(`api/${caminho}`, document.baseURI), {
      method: metodo,
      // O segundo pede à Cloudflare um 401, e não a página de login, quando a entrada venceu.
      headers: { 'x-boongo': '1', 'x-requested-with': 'XMLHttpRequest' },
      redirect: 'manual',
      body: corpo,
      cache: 'no-store',
      keepalive: !!corpo && corpo.length < 60_000,
      signal: AbortSignal.timeout(espera),
    })
    // O servidor nunca desvia um pedido destes: se desviou, foi para o login.
    if (r.type === 'opaqueredirect') return [401, new Uint8Array()]
    return [r.status, new Uint8Array(await r.arrayBuffer())]
  } catch {
    return [0, new Uint8Array()]
  }
}

// ---------- Caixa de entrada ----------
// Quem envia cifra com a chave pública do cofre; o formato está em rust/entrada/README.md.

const CURVA = { name: 'ECDH', namedCurve: 'P-256' }
const emBytes = (t) => new TextEncoder().encode(t)

/** Par de chaves novo: [pública, privada]. */
export async function criar_par() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey(CURVA, true, ['deriveBits'])
  return [new Uint8Array(await crypto.subtle.exportKey('raw', publicKey)), new Uint8Array(await crypto.subtle.exportKey('pkcs8', privateKey))]
}

/** O conteúdo de um item, ou null se ele foi alterado ou não é deste cofre. */
export async function abrir_item(publica, privada, cofre, item, b) {
  const { subtle } = crypto, descartavel = b.slice(12, 77)
  try {
    const minha = await subtle.importKey('pkcs8', privada, CURVA, false, ['deriveBits'])
    const dela = await subtle.importKey('raw', descartavel, CURVA, false, [])
    const comum = await subtle.importKey('raw', await subtle.deriveBits({ name: 'ECDH', public: dela }, minha, 256), 'HKDF', false, ['deriveBits'])
    const salt = new Uint8Array([...descartavel, ...publica])
    const segredo = await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: emBytes('boongomoney entrada 1') }, comum, 352)
    const chave = await subtle.importKey('raw', segredo.slice(0, 32), 'AES-GCM', false, ['decrypt'])
    const aberto = await subtle.decrypt({ name: 'AES-GCM', iv: segredo.slice(32), additionalData: emBytes(`BGE1 ${cofre} ${item}`) }, chave, b.slice(77))
    return new Uint8Array(aberto)
  } catch {
    return null
  }
}

/** Passa pelo login da Cloudflare e volta ao app. O service worker deixa este endereço ir à internet. */
export const entrar_de_novo = () => location.assign(new URL('entrar', document.baseURI))

/** "instalado", "pronto" (há um botão para isso), "iphone" ou vazio, quando só o menu do navegador instala. */
export function instalacao() {
  if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) return 'instalado'
  if (window.convite) return 'pronto'
  // O iPad se apresenta como Mac, mas tem tela de toque.
  return /iPhone|iPad/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) ? 'iphone' : ''
}

/** Cada convite do navegador vale para uma pergunta só. */
export async function instalar() {
  const convite = window.convite
  window.convite = null
  await convite?.prompt()
}

/** Uma versão nova do app já foi baixada e espera para entrar. Quem cuida disso é o index.html. */
export const versao_nova = () => !!window.versaoNova?.()
export const trocar_versao = () => window.trocarVersao?.()

/** Há uma folha aberta, com algo que a pessoa pode estar preenchendo. */
export const ocupada = () => !!document.querySelector('dialog[open]')

// ---------- Faturas, extratos e planilhas ----------

const PAGINAS = 250
// As bibliotecas são as do app atual e só são baixadas quando um PDF ou uma planilha é aberto. Tudo é lido neste aparelho.
const leitor = (nome) => new URL(`leitores/${nome}`, document.baseURI).href

/** Descobre o que é o arquivo e devolve [tipo, texto]: "ofx", "csv", "pdf", "planilha", "senha", "senha-errada" ou "erro". */
export async function ler_documento(bytes, senha) {
  const comeco = new TextDecoder('latin1').decode(bytes.subarray(0, 1024))
  if (comeco.includes('%PDF-')) return lerPdf(bytes, senha)
  if (comeco.startsWith('PK')) return lerPlanilha(bytes)
  if (comeco.startsWith('\xd0\xcf\x11\xe0')) return ['erro', 'Esta é uma planilha de formato antigo (.xls). Abra no Excel e salve como .xlsx.']
  if (comeco.includes('\0')) return ['erro', 'O app não lê este tipo de arquivo. Use OFX, CSV, PDF ou a planilha .xlsx.']
  // Arquivo de banco vem em UTF-8 ou na codificação antiga do Windows.
  let texto
  try {
    texto = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    texto = new TextDecoder('windows-1252').decode(bytes)
  }
  return [/OFXHEADER|<OFX>/i.test(comeco) ? 'ofx' : 'csv', texto]
}

async function lerPdf(bytes, senha) {
  const pdfjs = await import(leitor('pdf.min.mjs'))
  pdfjs.GlobalWorkerOptions.workerSrc = leitor('pdf.worker.min.mjs')
  // O pdf.js fica com os bytes que recebe; a cópia deixa os nossos para tentar de novo com a senha.
  const tarefa = pdfjs.getDocument({ data: bytes.slice(), password: senha, verbosity: 0 })
  try {
    const pdf = await tarefa.promise
    if (pdf.numPages > PAGINAS) return ['erro', `O PDF tem mais de ${PAGINAS} páginas.`]
    const linhas = []
    for (let n = 1; n <= pdf.numPages; n++) linhas.push(...emLinhas((await (await pdf.getPage(n)).getTextContent()).items))
    return ['pdf', linhas.join('\n')]
  } catch (e) {
    if (e?.name === 'PasswordException') return [e.code === 2 ? 'senha-errada' : 'senha', '']
    return ['erro', 'Não foi possível abrir este PDF. Baixe o arquivo de novo e tente outra vez.']
  } finally {
    void tarefa.destroy()
  }
}

/** O PDF guarda pedaços soltos de texto: junta os que estão na mesma altura, da esquerda para a direita. */
function emLinhas(pedacos) {
  const linhas = []
  for (const { str, transform } of pedacos) {
    if (!str?.trim()) continue
    const [x, y] = transform.slice(4)
    let linha = linhas.find((l) => Math.abs(l.y - y) <= 2.5)
    if (!linha) linhas.push((linha = { y, partes: [] }))
    linha.partes.push({ x, str })
  }
  return linhas
    .sort((a, b) => b.y - a.y)
    .map((l) => l.partes.sort((a, b) => a.x - b.x).map((p) => p.str).join(' ').replace(/\s+/g, ' ').trim())
}

async function lerPlanilha(bytes) {
  await import(leitor('xlsx.mini.min.js'))
  try {
    const livro = window.XLSX.read(bytes, { cellDates: true })
    const celula = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v)
    const abas = livro.SheetNames.map((nome) => [
      nome,
      window.XLSX.utils.sheet_to_json(livro.Sheets[nome], { header: 1, defval: null, UTC: true, blankrows: true }).map((l) => l.map(celula)),
    ])
    return ['planilha', JSON.stringify(abas)]
  } catch {
    return ['erro', 'Não foi possível abrir esta planilha. Salve como .xlsx e tente de novo.']
  }
}
