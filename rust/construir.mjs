// Compila o app novo em rust/dist e o servidor em rust/bin. O Rust roda dentro do Docker; nada é instalado no computador.
//   node rust/construir.mjs           compila
//   node rust/construir.mjs --testar  roda antes os testes do núcleo e do cofre
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const aqui = fileURLToPath(new URL('.', import.meta.url))
const raiz = fileURLToPath(new URL('..', import.meta.url))
const IMAGEM = 'boongo-rust:local'
const rodar = (cmd, args, o = {}) => execFileSync(cmd, args, { stdio: 'inherit', cwd: raiz, ...o })

try {
  rodar('docker', ['image', 'inspect', IMAGEM], { stdio: 'ignore' })
} catch {
  rodar('docker', ['build', '-t', IMAGEM, '-f', `${aqui}Dockerfile`, aqui])
}
for (const p of ['dist', 'bin']) rmSync(`${aqui}${p}`, { recursive: true, force: true })
mkdirSync(`${aqui}bin`)
mkdirSync(`${aqui}dist`, { recursive: true })
const testar = process.argv.includes('--testar') ? 'cargo test --quiet --locked -p nucleo -p cofre -p servidor &&' : ''
rodar('docker', ['run', '--rm', '-v', `${raiz}:/w`, '-v', 'bm-cargo-reg:/usr/local/cargo/registry', '-v', 'bm-alvo:/alvo',
  '-e', 'CARGO_TARGET_DIR=/alvo/novo', '-w', '/w/rust', IMAGEM, 'bash', '-euc',
  `${testar} cargo build --profile servidor --locked -p servidor & servidor=$!
   cargo build --release --locked -p tela --target wasm32-unknown-unknown
   wait $servidor
   cp /alvo/novo/servidor/servidor bin/
   wasm-bindgen --target web --no-typescript --out-dir dist --out-name app /alvo/novo/wasm32-unknown-unknown/release/tela.wasm`])
rodar(process.execPath, [`${aqui}paginas.mjs`, `${aqui}dist`, `${raiz}node_modules`])
