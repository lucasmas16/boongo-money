// Termina as páginas que o wasm-bindgen deixou em uma pasta: junta os arquivos fixos, otimiza, lista o que funciona sem
// internet e compacta. Usado por construir.mjs e pela montagem do instalador (instalar/Dockerfile).
//   node rust/paginas.mjs <pasta> <node_modules>
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, constants } from 'node:zlib'

const tela = fileURLToPath(new URL('tela/', import.meta.url))
const [dist, modulos] = process.argv.slice(2).map((p) => resolve(p))
if (!modulos) throw new Error('Use: node rust/paginas.mjs <pasta> <node_modules>')

for (const f of ['index.html', 'estilo.css', 'app.webmanifest', 'icones']) cpSync(join(tela, f), join(dist, f), { recursive: true })
// Leitores de PDF e de planilha, os mesmos do app atual. O navegador só baixa quando a pessoa importa um arquivo desses.
mkdirSync(join(dist, 'leitores'))
for (const f of ['pdfjs-dist/legacy/build/pdf.min.mjs', 'pdfjs-dist/legacy/build/pdf.worker.min.mjs', 'xlsx/dist/xlsx.mini.min.js']) copyFileSync(join(modulos, f), join(dist, 'leitores', basename(f)))
// Só recursos que os navegadores atuais aceitam; "--all-features" gera arquivo que o Chrome recusa.
const recursos = ['bulk-memory', 'reference-types', 'mutable-globals', 'sign-ext', 'nontrapping-float-to-int', 'multivalue'].map((r) => `--enable-${r}`)
const wasm = join(dist, 'app_bg.wasm')
const otimizar = ['-O3', ...recursos, '--strip-debug', '--strip-producers']
const instalado = join(modulos, 'binaryen/bin/wasm-opt')
if (existsSync(instalado)) execFileSync(process.execPath, [instalado, ...otimizar, wasm, '-o', wasm], { stdio: 'inherit' })
// A mesma versão de instalar/leitores/package.json.
else execFileSync('npx', ['--yes', '--package=binaryen@134.0.0', 'wasm-opt', ...otimizar, `"${wasm}"`, '-o', `"${wasm}"`], { stdio: 'inherit', shell: true })
// O que fica no aparelho para abrir sem internet. Qualquer arquivo diferente vira uma versão nova.
const arquivos = readdirSync(dist, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(dist, join(e.parentPath, e.name)).replaceAll('\\', '/')).sort()
const versao = createHash('sha256')
for (const f of arquivos) versao.update(`${f}\0`).update(readFileSync(join(dist, f)))
versao.update(readFileSync(join(tela, 'sw.js')))
const guardar = arquivos.filter((f) => !f.startsWith('leitores/')).map((f) => (f === 'index.html' ? './' : `./${f}`))
writeFileSync(join(dist, 'sw.js'), readFileSync(join(tela, 'sw.js'), 'utf8').replace('__VERSAO__', versao.digest('hex').slice(0, 16)).replace('/* __ARQUIVOS__ */', guardar.map((f) => JSON.stringify(f)).join(', ')))
// O servidor entrega esta versão compactada; fazer isso uma vez só permite o nível mais alto.
for (const f of [...arquivos, 'sw.js'].filter((f) => !f.endsWith('.png')).map((f) => join(dist, f))) {
  writeFileSync(`${f}.br`, brotliCompressSync(readFileSync(f), { params: { [constants.BROTLI_PARAM_SIZE_HINT]: statSync(f).size } }))
}
console.log(`Páginas prontas (${Math.round(statSync(wasm).size / 1024)} KB sem compactar)`)
