// Gera LICENCAS-DE-TERCEIROS.txt: as bibliotecas que entram no app e no servidor, com os textos das licenças.
//   node tools/licencas.mjs
// Usa o Docker e a imagem de "npm run novo:construir". Rode de novo ao mudar rust/Cargo.lock ou instalar/leitores.
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const raiz = fileURLToPath(new URL('..', import.meta.url))
// Só o que fica no programa pronto: nada de testes, nem de ferramentas que só rodam durante a compilação.
const script = `
set -e
cd /w/rust
for p in "tela wasm32-unknown-unknown" "servidor x86_64-unknown-linux-gnu" "servidor aarch64-unknown-linux-gnu"; do
  set -- $p
  cargo tree --offline --locked -p $1 --target $2 -e normal,no-proc-macro --prefix none --no-dedupe -f '{p}'
done | grep -v '(/w' | sed 's/ (.*//; s/ v/ /' | sort -u | while read nome versao; do
  d=$(ls -d /usr/local/cargo/registry/src/*/"$nome-$versao")
  echo "C $nome $versao $(base64 -w0 < "$d/Cargo.toml")"
  { find "$d" -maxdepth 1 -type f | grep -iE '/(licen[sc]e|copying|unlicense|notice)[^/]*$' || true; } | sort | while read f; do echo "T $(base64 -w0 < "$f")"; done
done`
const saida = execFileSync('docker', ['run', '--rm', '--network', 'none', '-v', `${raiz}:/w:ro`, '-v', 'bm-cargo-reg:/usr/local/cargo/registry', '--entrypoint', 'bash', 'boongo-rust:local', '-o', 'pipefail', '-c', script], { encoding: 'utf8', maxBuffer: 1e8 })
const claro = (b) => Buffer.from(b, 'base64').toString('utf8')
const pacotes = []
for (const linha of saida.trim().split('\n')) {
  const [tipo, ...r] = linha.split(' ')
  if (tipo === 'T') { pacotes.at(-1).textos.push(claro(r[0])); continue }
  const toml = claro(r[2])
  pacotes.push({
    nome: r[0], versao: r[1], textos: [], licenca: toml.match(/^license = "([^"]+)"/m)?.[1],
    autores: [...(toml.match(/^authors = \[([^\]]*)\]/m)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]),
  })
}
for (const [nome, pasta] of [['pdfjs-dist', 'pdfjs-dist'], ['xlsx (SheetJS Community Edition)', 'xlsx']]) {
  const d = `${raiz}node_modules/${pasta}`, p = JSON.parse(readFileSync(`${d}/package.json`, 'utf8'))
  pacotes.push({ nome, versao: p.version, licenca: p.license, autores: [], textos: readdirSync(d).filter((f) => /^(licen[sc]e|notice)/i.test(f)).map((f) => readFileSync(`${d}/${f}`, 'utf8')) })
}

const semLicenca = pacotes.filter((p) => !p.licenca)
if (semLicenca.length) throw new Error(`Sem licença declarada: ${semLicenca.map((p) => p.nome).join(', ')}`)
// Uma licença nova nesta lista precisa ser lida por alguém antes de entrar.
const ACEITAS = new Set(['MIT', 'Apache-2.0', 'Zlib', 'CC0-1.0', 'BSD-3-Clause', 'BSL-1.0', 'Unlicense', '0BSD', 'Unicode-3.0'])
for (const p of pacotes) {
  const nova = p.licenca.split(/\s+(?:OR|AND)\s+|[/()]/).map((x) => x.trim()).filter((x) => x && !ACEITAS.has(x))
  if (nova.length) throw new Error(`Licença para conferir em ${p.nome}: ${p.licenca}`)
}

const limpo = (t) => t.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n').replace(/[ \t]+$/gm, '').trim()
const MIT = limpo(readFileSync(`${raiz}LICENSE`, 'utf8')).replace(/^Copyright.*\n\n/m, '')
const textos = new Map()
const juntar = (t, p) => textos.set(t, [...(textos.get(t) ?? []), `${p.nome} ${p.versao}`])
const cc0 = pacotes.flatMap((p) => p.textos).map(limpo).find((t) => /CC0 1\.0 Universal/i.test(t))
const sem = []
for (const p of pacotes) {
  for (const t of p.textos) juntar(limpo(t), p)
  if (p.textos.length) continue
  // O pacote diz qual é a licença, mas não traz o arquivo. Vale o texto padrão dela.
  sem.push(p)
  if (/\bMIT\b/.test(p.licenca)) juntar(MIT, p)
  else if (p.licenca === 'CC0-1.0' && cc0) juntar(cc0, p)
  else throw new Error(`Falta o texto da licença de ${p.nome}: ${p.licenca}`)
}

const traco = '='.repeat(80)
writeFileSync(`${raiz}LICENCAS-DE-TERCEIROS.txt`, `LICENÇAS DE TERCEIROS

O BoongoMoney usa a licença MIT, no arquivo LICENSE. Ele inclui as bibliotecas
abaixo, que mantêm as próprias licenças. Arquivo gerado por tools/licencas.mjs.

Também fazem parte do programa o SQLite, que é de domínio público, e a
biblioteca padrão do Rust, em MIT ou Apache-2.0.

As imagens de base do Docker, o cloudflared e o Claude Code não vêm neste
projeto: são baixados de quem os publica, com os termos de cada um.

${traco}
BIBLIOTECAS

${pacotes.map((p) => `${p.nome} ${p.versao}: ${p.licenca}`).join('\n')}

${traco}
SEM ARQUIVO DE LICENÇA NO PACOTE

Estas declaram a licença, mas não trazem o texto. Vale o texto padrão, e os
autores são os que o pacote informa.

${sem.map((p) => `${p.nome} ${p.versao}: ${p.autores.join(', ') || 'autores não informados'}`).join('\n')}

${[...textos].map(([t, quem]) => `${traco}\n${quem.join(', ').replace(/(.{1,78})(?:\s|$)/g, '$1\n').trim()}\n\n${t}\n`).join('\n')}`)
console.log(`${pacotes.length} bibliotecas, ${textos.size} textos, ${sem.length} com o texto padrão`)
