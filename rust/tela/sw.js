// Guarda as páginas do app no aparelho, para ele abrir sem internet. Nunca guarda dados: os pedidos a "api/" passam direto.
// construir.mjs preenche a versão e a lista de arquivos.
const VERSAO = '__VERSAO__'
const ARQUIVOS = [/* __ARQUIVOS__ */]
const PREFIXO = 'boongomoney-paginas-'
const NOME = PREFIXO + VERSAO

const raiz = new URL('./', location).href
const fixos = new Set(ARQUIVOS.map((a) => new URL(a, raiz).href))
const leitores = new URL('leitores/', raiz).href

// Uma versão só entra inteira: se um arquivo falhar, continua valendo a que já estava.
addEventListener('install', (e) => e.waitUntil(caches.open(NOME).then((c) => c.addAll(ARQUIVOS.map((a) => new Request(a, { cache: 'no-cache' }))))))

addEventListener('activate', (e) =>
  e.waitUntil(
    caches
      .keys()
      .then((l) => Promise.all(l.filter((n) => n.startsWith(PREFIXO) && n !== NOME).map((n) => caches.delete(n))))
      .then(() => clients.claim()),
  ),
)

// A página avisa quando ninguém está no meio de alguma coisa. O navegador só troca quando a versão antiga termina
// tudo o que começou, e um pedido preso na rede seguraria a troca por minutos: por isso ela larga os que faltam.
let desistir = new AbortController()
addEventListener('message', (e) => {
  if (e.data === 'trocar') skipWaiting()
  if (e.data === 'largar') {
    desistir.abort()
    desistir = new AbortController()
  }
})

async function daqui(pedido) {
  const c = await caches.open(NOME)
  const pronto = await c.match(pedido, { ignoreSearch: true, ignoreVary: true })
  if (pronto) return pronto
  const r = await fetch(pedido, { signal: desistir.signal })
  // Os leitores de PDF e de planilha são grandes: ficam guardados a partir do primeiro uso.
  if (r.ok && !r.redirected && pedido.url.startsWith(leitores)) await c.put(pedido, r.clone()).catch(() => {})
  return r
}

addEventListener('fetch', (e) => {
  const url = e.request.url.split(/[?#]/)[0]
  if (e.request.method !== 'GET') return
  // Outros endereços, como "entrar" e as páginas de login da Cloudflare, precisam ir à internet.
  if (e.request.mode === 'navigate' ? url === raiz : fixos.has(url) || url.startsWith(leitores)) e.respondWith(daqui(e.request))
})
