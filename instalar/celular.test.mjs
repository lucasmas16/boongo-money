// O acesso pelo celular, com uma Cloudflare de mentira: sem internet, sem conta e sem token.
import assert from 'node:assert/strict'
import test from 'node:test'
import { conferirLogin } from '../rust/celular.mjs'
import { Aviso, LINK, abrirNuvem, conferirToken, criar, desfazer, loginCerto } from './celular.mjs'

const TOKEN = 't'.repeat(40), CONTA = 'c'.repeat(32), ZONA = 'd'.repeat(32), AUD = 'ab'.repeat(32), HOST = 'dinheiro.exemplo.com', EMAIL = ['ana', 'exemplo.com'].join('@')
const pedido = { endereco: HOST, email: EMAIL }

/** Guarda o que foi criado e responde como a API. "falhas" troca a resposta de um pedido. */
function simular({ falhas = {}, dns = [], apps = [], idps = [], zonas = [{ id: ZONA, name: 'exemplo.com', status: 'active', type: 'full', account: { id: CONTA } }], equipe = 'ana' } = {}) {
  const feitos = [], vivos = { dns: [...dns], apps: [...apps], idps: [...idps], tuneis: [] }
  const buscar = async (url, { method, headers, body }) => {
    assert.equal(headers.authorization, `Bearer ${TOKEN}`)
    const u = new URL(url), p = u.pathname.replace('/client/v4', ''), corpo = body && JSON.parse(body)
    const nome = `${method} ${p.replace(`/accounts/${CONTA}`, '').replace(`/zones/${ZONA}`, '')}`
    feitos.push(nome)
    const resposta = (status, result, errors = []) => ({ ok: status < 400, status, json: async () => ({ success: status < 400, result, errors }) })
    const falha = Object.entries(falhas).find(([k]) => nome.startsWith(k))?.[1]
    if (falha?.length) { const [s, m] = falha.shift(); if (s) return resposta(s, null, [{ message: m }]) }
    const lista = { '/dns_records': vivos.dns, '/access/apps': vivos.apps, '/access/identity_providers': vivos.idps, '/cfd_tunnel': vivos.tuneis }
    const [, tipo] = nome.match(/^\w+ (\/(?:dns_records|access\/apps|access\/identity_providers|cfd_tunnel))/) ?? []
    if (p === '/zones') return resposta(200, zonas.filter((z) => z.name === u.searchParams.get('name')))
    if (p.endsWith('/access/organizations')) return equipe ? resposta(200, { auth_domain: `${equipe}.cloudflareaccess.com` }) : resposta(403, null, [{ message: 'access.api.error.not_enabled' }])
    if (method === 'GET') return resposta(200, tipo === '/dns_records' ? vivos.dns.filter((x) => x.name === u.searchParams.get('name.exact')) : lista[tipo])
    if (method === 'POST') { const novo = { ...corpo, id: `id-${feitos.length}`, aud: AUD }; lista[tipo].push(novo); return resposta(200, novo) }
    const i = lista[tipo].findIndex((x) => p.endsWith(x.id))
    return i < 0 ? resposta(404, null) : (lista[tipo].splice(i, 1), resposta(200, {}))
  }
  return { nuvem: abrirNuvem(TOKEN, buscar), feitos, vivos }
}
const anotacoes = () => { const a = []; return { a, guardar: (e, c) => a.push(structuredClone({ e, c })) } }

test('cria a proteção antes do túnel e do endereço, só para o e-mail dito', async () => {
  const s = simular(), { a, guardar } = anotacoes()
  const estado = await criar(s.nuvem, pedido, guardar)
  assert.deepEqual(s.feitos.filter((x) => x.startsWith('POST')), ['POST /access/identity_providers', 'POST /access/apps', 'POST /cfd_tunnel', 'POST /dns_records'])
  const [app] = s.vivos.apps, [tunel] = s.vivos.tuneis, [dns] = s.vivos.dns
  assert.deepEqual(app.policies.map((p) => [p.decision, p.include]), [['allow', [{ email: { email: EMAIL } }]]])
  assert.deepEqual([app.type, app.domain, app.destinations, app.allowed_idps], ['self_hosted', HOST, [{ type: 'public', uri: HOST }], [s.vivos.idps[0].id]])
  assert.deepEqual([dns.type, dns.name, dns.content, dns.proxied], ['CNAME', HOST, `${tunel.id}.cfargotunnel.com`, true])
  const { c } = a.find((x) => x.c)
  assert.deepEqual(c, { AccountTag: CONTA, TunnelSecret: tunel.tunnel_secret, TunnelID: tunel.id })
  assert.equal(Buffer.from(c.TunnelSecret, 'base64').length, 32)
  assert.ok(!JSON.stringify(a).includes(TOKEN))
  assert.deepEqual(Object.keys(estado.criados), ['app', 'tunel', 'dns'])
  await desfazer(s.nuvem, estado, guardar, 0)
  assert.deepEqual(s.feitos.slice(-3).map((x) => x.split('/id-')[0]), ['DELETE /dns_records', 'DELETE /cfd_tunnel', 'DELETE /access/apps'])
  assert.deepEqual([s.vivos.dns, s.vivos.tuneis, s.vivos.apps, estado.criados], [[], [], [], {}])
})

test('usa o login por código que já existe', async () => {
  const s = simular({ idps: [{ id: 'g', type: 'google' }, { id: 'pin', type: 'onetimepin' }] })
  await criar(s.nuvem, pedido, () => {})
  assert.deepEqual([s.vivos.idps.length, s.vivos.apps[0].allowed_idps], [2, ['pin']])
})

test('para sem criar nada quando algo não está certo', async () => {
  const casos = [
    [{ dns: [{ id: 'x', name: HOST }] }, pedido, /já é usado/],
    [{ apps: [{ id: 'x', domain: `${HOST}/privado` }] }, pedido, /já tem um aplicativo/],
    [{ apps: [{ id: 'x', destinations: [{ type: 'public', uri: HOST }] }] }, pedido, /já tem um aplicativo/],
    [{ equipe: '' }, pedido, /Zero Trust/],
    [{ zonas: [] }, pedido, /não enxerga/],
    [{ zonas: [{ id: ZONA, name: 'exemplo.com', status: 'pending', type: 'full', account: { id: CONTA } }] }, pedido, /não está ativo/],
    [{}, { ...pedido, endereco: 'a.b.exemplo.com' }, /a\.exemplo\.com/],
    [{ falhas: { 'GET /zones': [[403, 'x']] } }, pedido, /permissões/],
  ]
  for (const [como, p, texto] of casos) {
    const s = simular(como)
    await assert.rejects(criar(s.nuvem, p, () => {}), (e) => e instanceof Aviso && texto.test(e.message) && !e.message.includes(TOKEN))
    assert.ok(!s.feitos.some((x) => x.startsWith('POST')), texto)
  }
})

test('se falha no meio, desfaz só o que criou', async () => {
  for (const passo of ['POST /access/apps', 'POST /cfd_tunnel', 'POST /dns_records']) {
    const s = simular({ falhas: { [passo]: [[400, 'recusado']] }, apps: [{ id: 'da-pessoa', domain: 'outro.exemplo.com' }], dns: [{ id: 'site', name: 'exemplo.com' }] })
    await assert.rejects(criar(s.nuvem, pedido, () => {}), /recusado/)
    assert.deepEqual([s.vivos.apps.map((x) => x.id), s.vivos.tuneis, s.vivos.dns.map((x) => x.id)], [['da-pessoa'], [], ['site']], passo)
  }
})

test('sem conseguir desfazer, deixa anotado para a próxima vez', async () => {
  const s = simular({ falhas: { 'POST /dns_records': [[400, 'recusado']], 'DELETE /cfd_tunnel': [[403, 'x'], [0]] } }), { a, guardar } = anotacoes()
  await assert.rejects(criar(s.nuvem, pedido, guardar), /Rode o comando de novo/)
  const sobra = a.at(-1).e
  assert.deepEqual(Object.keys(sobra.criados), ['app', 'tunel'])
  await desfazer(s.nuvem, sobra, guardar, 0)
  assert.deepEqual([s.vivos.apps, s.vivos.tuneis], [[], []])
})

test('ao remover, espera o túnel desconectar e aceita o que já foi apagado no painel', async () => {
  const s = simular({ falhas: { 'DELETE /cfd_tunnel': [[400, 'active connections'], [400, 'active connections']] } })
  const estado = await criar(s.nuvem, pedido, () => {})
  s.vivos.dns.length = 0
  await desfazer(s.nuvem, estado, () => {}, 0)
  assert.deepEqual([s.vivos.tuneis, s.vivos.apps], [[], []])
})

test('só aceita a página de login deste aplicativo e desta equipe', async () => {
  const estado = { codigo: AUD, equipe: 'ana.cloudflareaccess.com' }
  const ver = async (equipe, kid, status = 302) => loginCerto(await conferirLogin(HOST, async () => ({ status, headers: new Headers({ location: `https://${equipe}.cloudflareaccess.com/cdn-cgi/access/login/${HOST}?kid=${kid}` }) })), estado)
  assert.deepEqual([await ver('ana', AUD), await ver('outra', AUD), await ver('ana', 'cd'.repeat(32)), await ver('ana', AUD, 200)], [true, false, false, false])
})

test('diz por que o token não serve, e espera um token recém-criado', async () => {
  const com = (...respostas) => abrirNuvem(TOKEN, async () => { const [status, j] = respostas.length > 1 ? respostas.shift() : respostas[0]; return { ok: status < 400, status, json: async () => j } })
  const ruim = [401, { success: false, errors: [{ code: 1000, message: 'Invalid API Token' }] }], bom = [200, { success: true, result: { status: 'active' } }]
  assert.equal(await conferirToken(com(ruim, bom), TOKEN, 0), null)
  assert.match(await conferirToken(com(ruim), TOKEN, 0), /Invalid API Token \(1000\)/)
  const ficha = (x) => com([200, { success: true, result: { status: 'active', ...x } }])
  assert.match(await conferirToken(ficha({ not_before: '2999-01-02T00:00:00Z' }), TOKEN, 0), /só começa a valer em 2999-01-02/)
  assert.match(await conferirToken(ficha({ expires_on: '2001-01-02T00:00:00Z' }), TOKEN, 0), /venceu/)
  const semZona = [403, { success: false, errors: [{ code: 9109, message: 'Invalid access token' }] }]
  assert.match(await conferirToken(com(bom, semZona, bom, semZona, bom, semZona, semZona), TOKEN, 0), /existe e está ligado.*9109/)
  assert.match(await conferirToken(com(semZona), `cfat_${TOKEN}`, 0), /da conta/)
})

test('o link do token pede só as cinco permissões', () => {
  assert.deepEqual(JSON.parse(new URL(LINK).searchParams.get('permissionGroupKeys')).map((x) => `${x.key}:${x.type}`), ['access:edit', 'access_acct:edit', 'argotunnel:edit', 'zone:read', 'dns:edit'])
})
