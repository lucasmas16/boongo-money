// Junta as capturas de cada passo em uma imagem, React à esquerda e Dioxus à direita.
// Uso: node montar-capturas.mjs <pasta-de-destino>
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const origem = fileURLToPath(new URL('./test-output/capturas/', import.meta.url))
const destino = resolve(process.argv[2] ?? join(origem, 'pares'))
const CHROME = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((c) => c && existsSync(c))
const PASSOS = { '1-inicio': 'Tela inicial', '2-formulario': 'Formulário aberto', '3-erros': 'Salvar sem preencher', '4-preenchido': 'Compra em 3 parcelas', '5-lancado': 'Gasto lançado' }
mkdirSync(destino, { recursive: true })
const tmp = mkdtempSync(join(tmpdir(), 'pares-'))
for (const [passo, titulo] of Object.entries(PASSOS)) {
  const lado = (v, nome) => `<figure><figcaption>${nome}</figcaption><img src="${pathToFileURL(join(origem, `${passo}-${v}.png`))}"></figure>`
  const html = join(tmp, `${passo}.html`)
  writeFileSync(html, `<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:20px 24px;background:#fff;font:600 16px 'Segoe UI',sans-serif;color:#1a1b26}h1{margin:0 0 12px;font-size:20px}div{display:flex;gap:24px}figure{margin:0}figcaption{margin-bottom:8px;color:#50556b}img{display:block;width:375px;border-radius:20px}</style><h1>${titulo}</h1><div>${lado('react', 'React')}${lado('dioxus', 'Rust (Dioxus)')}</div>`)
  const r = spawnSync(CHROME, ['--headless=new', `--user-data-dir=${join(tmp, 'perfil')}`, '--hide-scrollbars', '--allow-file-access-from-files', '--window-size=822,930', `--screenshot=${join(destino, `${passo}.png`)}`, pathToFileURL(html).href], { stdio: 'ignore' })
  if (r.status) throw new Error(`Falha ao montar ${passo}`)
}
rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
console.log(destino)
