// Liga o acesso pelo celular: um túnel da Cloudflare até o app, com login por e-mail na frente.
//   node rust/ligar-celular.mjs dinheiro.exemplo.com   prepara, confere o login e só então liga
//   node rust/ligar-celular.mjs conferir               confere de fora se o login continua na frente
//   node rust/ligar-celular.mjs desligar               fecha o túnel; o app continua neste computador
// O túnel recusa sozinho qualquer pedido sem o login (originRequest.access), mesmo que a proteção suma do painel.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buscarDeFora as buscar, configuracao, conferirLogin, enderecoValido, esperarLogin } from './celular.mjs'

const aqui = fileURLToPath(new URL('.', import.meta.url))
const nuvem = join(homedir(), '.cloudflared')
const pasta = process.env.BOONGO_TUNEL ?? join(nuvem, 'boongomoney')
const credencial = join(pasta, 'tunel.json'), config = join(pasta, 'config.yml'), env = join(aqui, '.env')
// A mesma versão do compose.yml.
const IMAGEM = readFileSync(join(aqui, 'compose.yml'), 'utf8').match(/image: (cloudflare\/cloudflared\S+)/)[1]
const rodar = (cmd, args, stdio = 'inherit') => execFileSync(cmd, args, { stdio, cwd: aqui, encoding: 'utf8' })
const compose = (...args) => rodar('docker', ['compose', '--profile', 'celular', ...args])
const cloudflared = (args, stdio) => rodar('docker', ['run', '--rm', '-v', `${nuvem}:/nuvem`, '-v', `${pasta}:/tunel`, IMAGEM, 'tunnel', '--origincert', '/nuvem/cert.pem', ...args], stdio)
const sair = (texto) => { console.error(`\n${texto}`); process.exit(1) }
const lerEnv = () => (existsSync(env) ? readFileSync(env, 'utf8') : '')
const guardado = () => lerEnv().match(/^BOONGO_CELULAR=(\S+)$/m)?.[1]

const pedido = process.argv[2]
if (pedido === 'desligar') {
  compose('rm', '--stop', '--force', 'tunel')
  // Sem este arquivo, "npm run novo:abrir" não liga o túnel de novo.
  if (existsSync(config)) renameSync(config, `${config}.desligado`)
  console.log('\nAcesso pelo celular desligado. Para ligar de novo, rode o comando com o endereço.')
  process.exit()
}
if (pedido === 'conferir') {
  const endereco = guardado() ?? sair('O acesso pelo celular ainda não foi ligado.')
  const r = await conferirLogin(endereco, buscar)
  if (r.situacao !== 'protegido') sair(r.situacao === 'fora' ? `Não foi possível alcançar ${endereco}.` : `ATENÇÃO: ${endereco} respondeu sem pedir login. Desligue com: npm run novo:celular -- desligar`)
  console.log(`${endereco} pede login antes de qualquer coisa.`)
  process.exit()
}

const endereco = pedido?.toLowerCase() ?? guardado()
if (!endereco || !enderecoValido(endereco)) sair('Diga o endereço. Por exemplo: npm run novo:celular -- dinheiro.exemplo.com')
mkdirSync(pasta, { recursive: true })
try {
  if (!existsSync(join(nuvem, 'cert.pem'))) {
    console.log('Autorize este computador na sua conta da Cloudflare: abra o endereço abaixo e escolha o domínio.\n')
    rodar('docker', ['run', '--rm', '-e', 'HOME=/casa', '-v', `${nuvem}:/casa/.cloudflared`, IMAGEM, 'tunnel', 'login'])
  }
  if (!existsSync(credencial)) cloudflared(['create', '--credentials-file', '/tunel/tunel.json', 'boongomoney'])
  const { TunnelID: id } = JSON.parse(readFileSync(credencial, 'utf8'))
  // O túnel ainda está desligado: o endereço passa a existir, mas não leva a lugar nenhum.
  cloudflared(['route', 'dns', id, endereco])
  const login = await esperarLogin(endereco, buscar)
  if (login.situacao !== 'protegido') {
    sair(login.situacao === 'fora'
      ? `O endereço ${endereco} ainda não respondeu. Espere alguns minutos e rode o comando de novo. Nada foi aberto.`
      : `Falta a proteção na Cloudflare: ${endereco} não pede login. Crie o aplicativo no Access, como explica rust/README.md, e rode de novo. Nada foi aberto.`)
  }
  writeFileSync(config, configuracao({ id, endereco, ...login }))
  writeFileSync(env, `${lerEnv().replace(/^BOONGO_CELULAR=.*\n?/m, '').replace(/([^\n])$/, '$1\n')}BOONGO_CELULAR=${endereco}\n`)
  rodar(process.execPath, ['abrir.mjs', '--sem-navegador'])
  compose('up', '--detach', '--wait', '--force-recreate', '--no-deps', 'tunel')
} catch (e) {
  sair(`Não foi possível ligar. Confira se o Docker Desktop está aberto e se há internet.\n${e.message}`)
}
// Com o túnel no ar, confere outra vez de fora. Se algo responder sem login, fecha na hora.
const depois = await conferirLogin(endereco, buscar)
if (depois.situacao === 'aberto') {
  compose('rm', '--stop', '--force', 'tunel')
  sair(`${endereco} respondeu sem pedir login. O túnel foi fechado.`)
}
console.log(`\nPronto. No celular, abra https://${endereco}, entre com o seu e-mail e instale pelo menu do navegador.\nSe o endereço não abrir no Wi-Fi de casa, use a rede do celular ou espere meia hora: o roteador demora a conhecer um endereço novo.`)
