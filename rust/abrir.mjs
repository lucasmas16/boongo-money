// Liga o BoongoMoney no Docker deste computador e abre no navegador. Compila antes, se ainda não foi compilado.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const aqui = fileURLToPath(new URL('.', import.meta.url))
const rodar = (cmd, args, stdio = 'inherit') => execFileSync(cmd, args, { stdio, cwd: aqui })
// A imagem só existe para quem ligou a leitura com o Claude (npm run novo:claude).
const comClaude = () => { try { rodar('docker', ['image', 'inspect', 'boongomoney-claude:local'], 'ignore'); return ['--profile', 'claude'] } catch { return [] } }
try {
  if (!existsSync(`${aqui}bin/servidor`) || !existsSync(`${aqui}dist/index.html`)) rodar(process.execPath, ['construir.mjs'])
  rodar('docker', ['compose', ...comClaude(), 'up', '--detach', '--build', '--wait'])
  // Sem esperar: sem internet o túnel não fica pronto, e o app neste computador não depende dele.
  if (existsSync(join(process.env.BOONGO_TUNEL ?? join(homedir(), '.cloudflared', 'boongomoney'), 'config.yml'))) rodar('docker', ['compose', '--profile', 'celular', 'up', '--detach', '--no-deps', 'tunel'])
} catch {
  console.error('\nNão foi possível ligar. Confira se o Docker Desktop está aberto e se nada mais usa o endereço localhost:4180.')
  process.exit(1)
}
const endereco = `http://localhost:${process.env.BOONGO_PORTA ?? 4180}`
console.log(`\nBoongoMoney no ar em ${endereco}. Ele liga junto com o Docker; para desligar, use: npm run novo:desligar`)
const [cmd, ...args] = { win32: ['cmd', '/c', 'start', '', endereco], darwin: ['open', endereco] }[process.platform] ?? ['xdg-open', endereco]
try {
  if (!process.env.BOONGO_SEM_NAVEGADOR && !process.argv.includes('--sem-navegador')) execFileSync(cmd, args, { stdio: 'ignore' })
} catch {
  // Sem navegador padrão, basta o endereço acima.
}
