// Liga a leitura de faturas com o Claude, usando a assinatura de quem fizer o login. Não usa chave de API.
//   node rust/ligar-claude.mjs       baixa o Claude Code para dentro do Docker, pede o login e liga
//   node rust/ligar-claude.mjs entrar  o mesmo, mas pede o login de novo
//   node rust/ligar-claude.mjs sair  sai da conta e apaga o login e o programa
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const aqui = fileURLToPath(new URL('.', import.meta.url))
const rodar = (cmd, args, stdio = 'inherit') => execFileSync(cmd, args, { stdio, cwd: aqui })
const compose = (...args) => rodar('docker', ['compose', '--profile', 'claude', ...args])
const claude = (args, stdio) => rodar('docker', ['compose', '--profile', 'claude', 'run', '--rm', '--no-deps', '--entrypoint', 'claude', 'claude', ...args], stdio)
const tentar = (f) => { try { f(); return true } catch { return false } }
const entrou = () => tentar(() => claude(['auth', 'status'], 'ignore'))

if (process.argv[2] === 'sair') {
  tentar(() => claude(['auth', 'logout']))
  tentar(() => compose('rm', '--stop', '--force', 'claude'))
  tentar(() => rodar('docker', ['volume', 'rm', `${process.env.COMPOSE_PROJECT_NAME ?? 'boongomoney'}_login`]))
  tentar(() => rodar('docker', ['image', 'rm', 'boongomoney-claude:local']))
  console.log('\nLeitura com o Claude desligada. O resto do app continua igual.')
} else {
  try {
    if (!existsSync(`${aqui}bin/servidor`)) rodar(process.execPath, ['construir.mjs'])
    console.log('Preparando o Claude Code dentro do Docker. Na primeira vez, baixa cerca de 360 MB.\n')
    compose('build', 'claude')
    if (process.argv[2] === 'entrar' || !entrou()) {
      console.log('\nAgora entre na sua conta do Claude: abra o endereço abaixo, autorize e cole aqui o código que aparecer.\n')
      claude(['auth', 'login', '--claudeai'])
    }
  } catch {
    console.error('\nNão foi possível ligar. Confira se o Docker Desktop está aberto e se o login foi até o fim, e tente de novo.')
    process.exit(1)
  }
  if (!entrou()) {
    console.error('\nO login não foi concluído. Rode o comando de novo.')
    process.exit(1)
  }
  rodar(process.execPath, ['abrir.mjs'])
}
