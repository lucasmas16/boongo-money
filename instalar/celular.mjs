// Prepara o acesso pelo celular na conta Cloudflare de quem instalou. Roda em um contêiner à parte, aberto por "boongo celular".
//   node celular.mjs ligar [endereço] [e-mail]   cria a proteção, o túnel e o endereço, nesta ordem, e confere o login de fora
//   node celular.mjs conferir | endereco | remover
// Sai com 0 se deu certo, 3 se o endereço respondeu sem pedir login, 1 no resto.
// O token é lido do teclado, usado e esquecido. Em /tunel fica só a credencial deste túnel, que não dá acesso à conta.
import { randomBytes } from 'node:crypto'
import { chownSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { pathToFileURL } from 'node:url'
import { buscarDeFora, configuracao, conferirLogin, enderecoValido, esperarLogin } from '../rust/celular.mjs'

const PERMISSOES = `  Account > Access: Apps and Policies > Edit
  Account > Access: Organizations, Identity Providers, and Groups > Edit
  Account > Cloudflare Tunnel > Edit
  Zone > Zone > Read
  Zone > DNS > Edit`
const chaves = [['access', 'edit'], ['access_acct', 'edit'], ['argotunnel', 'edit'], ['zone', 'read'], ['dns', 'edit']].map(([key, type]) => ({ key, type }))
/** Abre o painel com as permissões já escolhidas. A pessoa confere, porque o painel ignora sem avisar o que não reconhece. */
export const LINK = `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodeURIComponent(JSON.stringify(chaves))}&accountId=*&zoneId=all&name=BoongoMoney`

export class Aviso extends Error {}
const pausa = (ms) => new Promise((ok) => setTimeout(ok, ms))

/** Pedidos à API da Cloudflare. Os erros dizem o que ela respondeu, e nunca levam o token. */
export const abrirNuvem = (token, buscar = fetch) => {
  const pedir = async (metodo, caminho, corpo) => {
    let r, j
    try {
      r = await buscar(`https://api.cloudflare.com/client/v4${caminho}`, {
        method: metodo, signal: AbortSignal.timeout(30_000), body: corpo && JSON.stringify(corpo),
        headers: { authorization: `Bearer ${token}`, ...(corpo && { 'content-type': 'application/json' }) },
      })
      j = await r.json()
    } catch {
      throw new Aviso('A Cloudflare não respondeu. Confira a internet e rode de novo.')
    }
    if (r.ok && j.success !== false) return j
    const disse = (j.errors ?? []).map((x) => `${x.message}${x.code ? ` (${x.code})` : ''}`).join('; ') || r.status
    const e = new Aviso([401, 403].includes(r.status)
      ? `A Cloudflare recusou o token em ${caminho.split('?')[0].replace(/[0-9a-f]{32}/g, '…')}: ${disse}. Confira se ele tem estas permissões, na conta e no domínio certos:\n${PERMISSOES}`
      : `A Cloudflare recusou um pedido: ${disse}`)
    throw Object.assign(e, { disse, situacao: r.status, semZeroTrust: JSON.stringify(j.errors ?? '').includes('not_enabled') })
  }
  const listar = async (caminho) => {
    const tudo = []
    for (let pagina = 1; ; pagina++) {
      const j = await pedir('GET', `${caminho}?per_page=100&page=${pagina}`)
      tudo.push(...(j.result ?? []))
      if (!j.result?.length || pagina >= (j.result_info?.total_pages ?? 1)) return tudo
    }
  }
  return { pedir, listar }
}

/** Null se o token serve, ou o motivo de não servir. Um token novo pode levar alguns segundos para ser conhecido. */
export async function conferirToken({ pedir }, token, espera = 4000) {
  // O token criado na conta, e não no perfil, não tem esta ficha: para ele vale só o pedido de verdade, no fim.
  const daConta = token.startsWith('cfat_')
  const dia = (d) => d.slice(0, 16).replace('T', ' ') + ' UTC'
  for (let i = 0; ; i++) {
    let ficha = null
    try {
      if (!daConta) {
        ficha = (await pedir('GET', '/user/tokens/verify')).result
        if (ficha.not_before && Date.parse(ficha.not_before) > Date.now()) return `só começa a valer em ${dia(ficha.not_before)}. No painel, edite o token e deixe a data de início vazia ou em hoje`
        if (ficha.expires_on && Date.parse(ficha.expires_on) < Date.now()) return `venceu em ${dia(ficha.expires_on)}. Crie outro`
        if (ficha.status !== 'active') return 'está desligado no painel'
      }
      await pedir('GET', '/zones?per_page=5')
      return null
    } catch (e) {
      if (!e.situacao) throw e
      if (i === 2) return ficha
        ? `existe e está ligado, mas a Cloudflare não o deixa ver os domínios: ${e.disse}. Confira no painel a permissão Zone > Zone > Read, o domínio escolhido e se há filtro de IP`
        : `não foi reconhecido: ${e.disse}. Ele é um token ${daConta ? 'da conta' : token.startsWith('cfut_') ? 'do perfil' : 'de formato antigo ou incompleto'}, com ${token.length} caracteres. Copie só o valor que aparece ao criar o token, sem o comando de teste abaixo dele`
      await pausa(espera)
    }
  }
}

/** O domínio precisa estar ativo nesta conta, e o endereço, um nível abaixo dele: o certificado grátis só cobre esse. */
async function acharDominio({ pedir }, endereco) {
  const partes = endereco.split('.')
  for (let i = 1; i < partes.length - 1; i++) {
    const nome = partes.slice(i).join('.')
    const zona = (await pedir('GET', `/zones?name=${nome}`)).result.find((z) => z.name === nome)
    if (!zona) continue
    if (zona.status !== 'active' || zona.type === 'partial') throw new Aviso(`O domínio ${nome} ainda não está ativo na Cloudflare. Conclua a troca dos servidores de nome no painel e rode de novo.`)
    if (i > 1) throw new Aviso(`Use só um nome antes do domínio, como ${partes[0]}.${nome}. O certificado grátis da Cloudflare não cobre ${endereco}.`)
    return { zona: zona.id, conta: zona.account.id }
  }
  throw new Aviso(`Este token não enxerga o domínio de ${endereco}. Confira se ele está na sua Cloudflare e se o token vale para ele.`)
}

const hostDe = (uri) => String(uri ?? '').replace(/^https?:\/\//, '').split('/')[0].toLowerCase()

/** Cria tudo na conta da pessoa. "guardar" anota cada passo, para desfazer mesmo se o computador desligar no meio. */
export async function criar(nuvem, { endereco, email }, guardar) {
  const { pedir, listar } = nuvem
  const { zona, conta } = await acharDominio(nuvem, endereco)
  const c = `/accounts/${conta}`
  const equipe = await pedir('GET', `${c}/access/organizations`).then((j) => j.result?.auth_domain, (e) => { if (e.situacao !== 404 && !e.semZeroTrust) throw e })
  if (!equipe) throw new Aviso('Falta ativar o Zero Trust na sua conta. Abra https://one.dash.cloudflare.com, escolha um nome de equipe e o plano Free, e rode de novo.')
  // Nada que já exista é trocado.
  if ((await pedir('GET', `/zones/${zona}/dns_records?name.exact=${endereco}`)).result.length) throw new Aviso(`${endereco} já é usado por outra coisa na sua Cloudflare. Escolha outro endereço. Nada foi mudado.`)
  const usado = (a) => [a.domain, ...(a.self_hosted_domains ?? []), ...(a.destinations ?? []).map((d) => d.uri)].some((u) => hostDe(u) === endereco)
  if ((await listar(`${c}/access/apps`)).some(usado)) throw new Aviso(`${endereco} já tem um aplicativo no Access da sua Cloudflare. Escolha outro endereço. Nada foi mudado.`)

  const estado = { endereco, email, conta, zona, equipe, criados: {} }
  const anotar = (nome, id) => { estado.criados[nome] = id; guardar(estado) }
  // O login por código no e-mail fica na conta ao remover: outro aplicativo da pessoa pode passar a usá-lo.
  const idp = (await listar(`${c}/access/identity_providers`)).find((x) => x.type === 'onetimepin')?.id
    ?? (await pedir('POST', `${c}/access/identity_providers`, { name: 'One-time PIN login', type: 'onetimepin', config: {} })).result.id
  try {
    const app = (await pedir('POST', `${c}/access/apps`, {
      name: 'BoongoMoney', type: 'self_hosted', domain: endereco, destinations: [{ type: 'public', uri: endereco }],
      session_duration: '720h', allowed_idps: [idp], app_launcher_visible: false,
      http_only_cookie_attribute: true, same_site_cookie_attribute: 'lax',
      policies: [{ name: 'BoongoMoney: só este e-mail', decision: 'allow', precedence: 1, include: [{ email: { email } }] }],
    })).result
    estado.codigo = app.aud
    anotar('app', app.id)
    const segredo = randomBytes(32).toString('base64')
    const tunel = (await pedir('POST', `${c}/cfd_tunnel`, { name: `boongomoney-${randomBytes(3).toString('hex')}`, config_src: 'local', tunnel_secret: segredo })).result
    anotar('tunel', tunel.id)
    guardar(estado, { AccountTag: conta, TunnelSecret: segredo, TunnelID: tunel.id })
    const dns = (await pedir('POST', `/zones/${zona}/dns_records`, { type: 'CNAME', name: endereco, content: `${tunel.id}.cfargotunnel.com`, proxied: true, ttl: 1, comment: 'BoongoMoney' })).result
    anotar('dns', dns.id)
    return estado
  } catch (e) {
    await desfazer(nuvem, estado, guardar).catch(() => { e.message += '\nParte do que foi criado continua na Cloudflare. Rode o comando de novo para limpar e tentar outra vez.' })
    throw e
  }
}

/** Apaga só o que foi criado aqui, pelos códigos anotados. O endereço sai primeiro, e a proteção, por último. */
export async function desfazer({ pedir }, estado, guardar, espera = 5000) {
  const { conta, zona, criados } = estado
  for (const [nome, caminho] of [['dns', `/zones/${zona}/dns_records/`], ['tunel', `/accounts/${conta}/cfd_tunnel/`], ['app', `/accounts/${conta}/access/apps/`]]) {
    if (!criados[nome]) continue
    for (let i = 0; ; i++) {
      try {
        await pedir('DELETE', caminho + criados[nome])
        break
      } catch (e) {
        if (e.situacao === 404) break
        // O túnel acabou de desligar, e a Cloudflare ainda pode contar a conexão antiga.
        if (nome !== 'tunel' || [401, 403].includes(e.situacao) || i === 11) throw e
        await pausa(espera)
      }
    }
    delete criados[nome]
    guardar(estado)
  }
}

/** Só vale se a página de login for a deste aplicativo, e não a de outro. */
export const loginCerto = (l, estado) => l.situacao === 'protegido' && l.codigo === estado.codigo && `${l.equipe}.cloudflareaccess.com` === estado.equipe

// ---------- daqui para baixo, só quando aberto por "boongo celular" ----------
const PASTA = '/tunel', ESTADO = join(PASTA, 'estado.json'), CONFIG = join(PASTA, 'config.yml')
/** O túnel roda como 65532 e só lê. Troca de arquivo inteiro, para nunca ficar pela metade. */
const gravar = (arquivo, texto, dono = 65532) => {
  writeFileSync(`${arquivo}.novo`, texto, { mode: 0o400 })
  chownSync(`${arquivo}.novo`, dono, dono)
  renameSync(`${arquivo}.novo`, arquivo)
}
const guardar = (estado, credencial) => {
  gravar(ESTADO, JSON.stringify(estado), 0)
  if (credencial) gravar(join(PASTA, 'tunel.json'), JSON.stringify(credencial))
}
const lerEstado = () => (existsSync(ESTADO) ? JSON.parse(readFileSync(ESTADO, 'utf8')) : null)
const completo = (e) => !!(e?.criados.app && e.criados.tunel && e.criados.dns)

async function perguntar(texto) {
  if (!process.stdin.isTTY) return ''
  const r = createInterface({ input: process.stdin, output: process.stdout })
  const t = await r.question(texto)
  r.close()
  return t.trim()
}
/** Lê uma linha sem mostrar. Sem teclado, aceita pela entrada do comando. */
function lerToken() {
  const { stdin, stdout } = process
  return new Promise((ok) => {
    let t = ''
    const fim = () => { if (stdin.isTTY) { stdin.setRawMode(false); stdout.write('\n') } stdin.pause(); stdin.removeAllListeners('data'); stdin.removeAllListeners('end'); ok(t.trim()) }
    if (stdin.isTTY) { stdout.write('Cole o token (ele não aparece na tela) e aperte Enter: '); stdin.setRawMode(true) }
    stdin.setEncoding('utf8').on('end', fim).on('data', (d) => {
      for (const x of d) {
        if (x === '\u0003') { stdout.write('\n'); process.exit(130) }
        if (x === '\r' || x === '\n') return fim()
        t = x === '\u007f' || x === '\b' ? t.slice(0, -1) : t + x
      }
    })
    // A pergunta anterior deixa o teclado em pausa.
    stdin.resume()
  })
}
async function pedirToken() {
  console.log(`
Crie um token na Cloudflare, com validade de um dia:
  1. Abra este link, que já traz as permissões:
${LINK}
  2. Confira se as cinco estão marcadas, três em Account Policy e duas em Zone Policy:
${PERMISSOES}
  3. Escolha só o seu domínio. Na validade, deixe o início vazio ou em hoje, e o fim em amanhã.
Ele é usado agora e não fica guardado.
`)
  for (let i = 0; ; i++) {
    const token = await lerToken(), nuvem = abrirNuvem(token)
    const problema = /^[\w-]{30,200}$/.test(token) ? await conferirToken(nuvem, token) : `não parece completo: tem ${token.length} caracteres, ou algum que não deveria`
    if (!problema) return nuvem
    const aviso = `O token ${problema}.`
    if (!process.stdin.isTTY || i === 2) throw new Aviso(`${aviso} Nada foi mudado.`)
    console.log(`\n${aviso} Cole de novo.`)
  }
}
const LEMBRETE = '\nAgora apague o token em https://dash.cloudflare.com/profile/api-tokens. Ele não é mais necessário.'

async function ligar(pedido, emailDito) {
  let estado = lerEstado()
  const endereco = (pedido || estado?.endereco || await perguntar('Endereço para o celular, como dinheiro.exemplo.com: ')).toLowerCase()
  if (!enderecoValido(endereco)) throw new Aviso('Diga o endereço, com um nome antes do seu domínio. Por exemplo: boongo celular dinheiro.exemplo.com')
  let criado = false
  if (completo(estado)) {
    if (estado.endereco !== endereco) throw new Aviso(`O celular já usa ${estado.endereco}. Para trocar, rode antes: boongo celular remover`)
    if (emailDito && emailDito.toLowerCase() !== estado.email) throw new Aviso(`Só ${estado.email} pode entrar. Para trocar o e-mail, rode antes: boongo celular remover`)
  } else {
    const email = (emailDito || await perguntar('E-mail que vai poder entrar: ')).toLowerCase()
    if (!/^[^\s@"<>]+@[^\s@"<>]+\.[a-z]{2,}$/.test(email)) throw new Aviso('Diga o e-mail que vai poder entrar. Por exemplo: boongo celular dinheiro.exemplo.com seu@email')
    const nuvem = await pedirToken()
    // Sobras de uma tentativa interrompida.
    if (estado) await desfazer(nuvem, estado, guardar)
    console.log('Criando a proteção, o túnel e o endereço...')
    estado = await criar(nuvem, { endereco, email }, guardar)
    criado = nuvem
  }
  console.log('Conferindo de fora se o login aparece. Pode levar 2 minutos.')
  const l = await esperarLogin(endereco, buscarDeFora)
  if (l.situacao === 'fora') throw new Aviso(`${endereco} ainda não respondeu. Espere alguns minutos e rode: boongo celular\nNada foi aberto.${criado ? LEMBRETE : ''}`)
  if (!loginCerto(l, estado)) {
    rmSync(CONFIG, { force: true })
    if (criado) await desfazer(criado, estado, guardar)
    throw Object.assign(new Aviso(`${endereco} não mostrou o login esperado. ${criado ? 'O que foi criado foi desfeito, e nada' : 'Nada'} foi aberto.`), { saida: 3 })
  }
  gravar(CONFIG, configuracao({ id: estado.criados.tunel, endereco, equipe: l.equipe, codigo: l.codigo }))
  if (criado) console.log(LEMBRETE)
}
async function conferir() {
  const estado = lerEstado()
  if (!completo(estado)) throw new Aviso('O acesso pelo celular ainda não foi criado. Rode: boongo celular dinheiro.exemplo.com')
  const l = await conferirLogin(estado.endereco, buscarDeFora)
  if (l.situacao === 'fora') throw new Aviso(`Não consegui alcançar ${estado.endereco}. Confira a internet.`)
  if (!loginCerto(l, estado)) throw Object.assign(new Aviso(`ATENÇÃO: ${estado.endereco} não mostrou o login esperado.`), { saida: 3 })
  console.log(`${estado.endereco} pede o login de ${estado.email} antes de qualquer coisa.`)
}
async function remover() {
  const estado = lerEstado()
  if (estado && Object.keys(estado.criados).length) {
    await desfazer(await pedirToken(), estado, guardar)
    console.log(`${estado.endereco}, o túnel e a proteção foram apagados da sua Cloudflare.${LEMBRETE}`)
  }
  for (const f of readdirSync(PASTA)) rmSync(join(PASTA, f), { recursive: true })
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [pedido, ...resto] = process.argv.slice(2)
  try {
    if (pedido === 'ligar') await ligar(...resto)
    else if (pedido === 'conferir') await conferir()
    else if (pedido === 'remover') await remover()
    else if (pedido === 'endereco') console.log(lerEstado()?.endereco ?? '')
    else throw new Aviso('Use: boongo celular')
    process.exit(0)
  } catch (e) {
    console.error(`\n${e instanceof Aviso ? e.message : `Algo deu errado: ${e.message}`}`)
    process.exit(e.saida ?? 1)
  }
}
