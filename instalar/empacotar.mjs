// Gera em release/instalador o que vai para a página da versão: o pacote do código, os dois instaladores, o guia do agente e as somas.
//   node instalar/empacotar.mjs <dono/repositório> [pasta]
// A versão é a de rust/Cargo.toml. O pacote sai igual em qualquer computador: mesma ordem, datas e fins de linha.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const raiz = fileURLToPath(new URL('..', import.meta.url))
const [repo, pasta = join(raiz, 'release/instalador')] = process.argv.slice(2)
if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) throw new Error('Diga o repositório. Por exemplo: node instalar/empacotar.mjs dono/boongo-money')
const versao = process.env.BOONGO_VERSAO_TESTE ?? readFileSync(join(raiz, 'rust/Cargo.toml'), 'utf8').match(/^version = "([^"]+)"/m)[1]

// Uma lista do que pode entrar, e não do que não pode: um arquivo esquecido na pasta nunca vai junto.
const ENTRA = [
  'LICENSE', 'LICENCAS-DE-TERCEIROS.txt', 'drizzle/*.sql', 'vendor/xlsx-0.20.3.tgz',
  'instalar/Dockerfile', 'instalar/Dockerfile.dockerignore', 'instalar/compose.yml', 'instalar/comandos.ps1', 'instalar/comandos.sh', 'instalar/boongo.cmd', 'instalar/celular.mjs',
  'instalar/leitores/package.json', 'instalar/leitores/package-lock.json',
  'rust/Cargo.toml', 'rust/Cargo.lock', 'rust/compose.yml', 'rust/paginas.mjs', 'rust/celular.mjs', 'rust/Dockerfile.claude', 'rust/Dockerfile.claude.dockerignore', 'rust/claude-regras-livre.json',
  'rust/nucleo/Cargo.toml', 'rust/nucleo/src/**', 'rust/cofre/Cargo.toml', 'rust/cofre/src/**', 'rust/servidor/Cargo.toml', 'rust/servidor/src/**',
  'rust/tela/Cargo.toml', 'rust/tela/src/**', 'rust/tela/icones/*.png', 'rust/tela/index.html', 'rust/tela/estilo.css', 'rust/tela/app.webmanifest', 'rust/tela/sw.js',
]
const listar = (item) => {
  const i = item.indexOf('*')
  if (i < 0) return [item]
  const dir = item.slice(0, i - 1), fim = item.slice(i).replace(/^\*+/, '')
  return readdirSync(join(raiz, dir), { recursive: item.includes('**') }).map((f) => `${dir}/${f.replaceAll('\\', '/')}`).filter((f) => f.endsWith(fim) && statSync(join(raiz, f)).isFile())
}
/** Textos com fim de linha do Linux. O Windows PowerShell só entende os acentos de um arquivo com a marca UTF-8. */
const ler = (f) => {
  const b = readFileSync(join(raiz, f))
  if (b.includes(0)) return b
  const t = b.toString('utf8').replace(/^\uFEFF/, '').replaceAll('\r\n', '\n')
  return Buffer.from(f.endsWith('.ps1') ? `\uFEFF${t.replaceAll('\n', '\r\n')}` : f.endsWith('.cmd') ? t.replaceAll('\n', '\r\n') : t)
}
/** Um arquivo no formato tar (ustar), sem dono nem data deste computador. */
const entrada = (nome, dados) => {
  if (Buffer.byteLength(nome) > 100) throw new Error(`Nome longo demais: ${nome}`)
  const c = Buffer.alloc(512)
  const por = (t, i) => c.write(t, i, 'utf8')
  por(nome, 0); por(nome.endsWith('.sh') ? '0000755\0' : '0000644\0', 100); por('0000000\0', 108); por('0000000\0', 116)
  por(`${dados.length.toString(8).padStart(11, '0')}\0`, 124); por(`${'0'.repeat(11)}\0`, 136); por('        ', 148); por('0', 156); por('ustar\x0000', 257)
  por(`${c.reduce((s, b) => s + b, 0).toString(8).padStart(6, '0')}\0 `, 148)
  return Buffer.concat([c, dados, Buffer.alloc((512 - (dados.length % 512)) % 512)])
}
const arquivos = new Map([...new Set(ENTRA.flatMap(listar))].map((f) => [f, ler(f)]))
arquivos.set('instalar/repositorio.txt', Buffer.from(`${repo}\n`))
const pacote = gzipSync(Buffer.concat([...[...arquivos].sort(([a], [b]) => (a < b ? -1 : 1)).map(([f, b]) => entrada(f, b)), Buffer.alloc(1024)]), { level: 9 })
// O compactador anota aqui o sistema em que rodou. 255 é "desconhecido".
pacote[9] = 255
const soma = (b) => createHash('sha256').update(b).digest('hex')

const saem = new Map([[`boongomoney-${versao}.tar.gz`, pacote]])
for (const f of ['instalar.ps1', 'instalar.sh']) {
  const t = readFileSync(join(raiz, 'instalar', f), 'utf8').replaceAll('\r\n', '\n')
  if (f.endsWith('.ps1') && /[^\x00-\x7f]/.test(t)) throw new Error('instalar.ps1 não pode ter acentos; veja o começo dele.')
  saem.set(f, Buffer.from(t.replaceAll('__VERSAO__', versao).replaceAll('__REPO__', repo).replaceAll('__SOMA__', soma(pacote))))
}
// O guia sai com o endereço do repositório informado, para quem publica uma cópia do projeto.
saem.set('INSTALAR-COM-AGENTE.md', Buffer.from(readFileSync(join(raiz, 'INSTALAR-COM-AGENTE.md'), 'utf8').replaceAll('\r\n', '\n').replaceAll('lucasmas16/boongo-money', repo)))
saem.set('SHA256SUMS', Buffer.from([...saem].map(([f, b]) => `${soma(b)}  ${f}\n`).join('')))
rmSync(pasta, { recursive: true, force: true })
mkdirSync(pasta, { recursive: true })
for (const [f, b] of saem) writeFileSync(join(pasta, f), b)
console.log(`${arquivos.size} arquivos, ${Math.round(pacote.length / 1024)} KB, versão ${versao}, em ${resolve(pasta)}`)
