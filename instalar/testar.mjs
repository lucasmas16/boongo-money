// Instala, usa, atualiza e desinstala o BoongoMoney de verdade, com o pacote gerado aqui e um cofre inventado.
//   node instalar/testar.mjs            monta do zero, como a pessoa faria
//   node instalar/testar.mjs <imagem>   aproveita uma imagem já montada, para testar só os comandos
// Requer Docker e "npm ci". Usa nome, porta e pastas próprios, e não toca em um BoongoMoney já instalado.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const raiz = fileURLToPath(new URL('..', import.meta.url)), windows = process.platform === 'win32'
const NOME = 'boongo-teste-instalador', PORTA = 4191, APP = `http://localhost:${PORTA}`, GUARDADA = `${NOME}-guardada:1`
const base = readFileSync(join(raiz, 'rust/Cargo.toml'), 'utf8').match(/^version = "([^"]+)"/m)[1]
const V = [1, 2, 3].map((n) => `${base}-teste.${n}`)
const docker = (...a) => execFileSync('docker', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const existe = (tipo, nome) => { try { docker(tipo, 'inspect', nome); return true } catch { return false } }

const sobras = [...docker('ps', '-aq', '--filter', `label=com.docker.compose.project=${NOME}`).split('\n'), ...docker('volume', 'ls', '-q', '--filter', `name=${NOME}_`).split('\n')].filter(Boolean)
if (sobras.length) throw new Error(`Há restos de outro teste. Confira e apague: ${sobras.join(', ')}`)

const tinhaHello = existe('image', 'hello-world')
const tmp = mkdtempSync(join(tmpdir(), 'boongo-instalador-'))
const pasta = join(tmp, 'Boongo Money'), copias = join(tmp, 'Cópias da Ana')
const limpo = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('BOONGO_')))

// Faz o papel da página de versões.
let atual = '', estragar = false
const site = createServer((q, r) => {
  const f = join(tmp, atual, basename(q.url))
  if (!existsSync(f)) return r.writeHead(404).end()
  const b = readFileSync(f)
  if (estragar && f.endsWith('.gz')) b[b.length >> 1] ^= 1
  r.end(b)
})
await new Promise((ok) => site.listen(0, '127.0.0.1', ok))
const ORIGEM = `http://127.0.0.1:${site.address().port}`
const env = { ...limpo, BOONGO_ORIGEM: ORIGEM, BOONGO_PASTA: pasta, BOONGO_NOME: NOME, BOONGO_PORTA: String(PORTA), BOONGO_COPIAS: copias, BOONGO_SEM_NAVEGADOR: '1' }

/** Roda um comando mostrando a saída, e devolve o código e o texto. */
const rodar = (programa, args, mais = {}) => new Promise((ok, erro) => {
  let texto = ''
  const c = spawn(programa, args, { env: { ...env, ...mais }, stdio: ['ignore', 'pipe', 'pipe'] })
  for (const s of [c.stdout, c.stderr]) s.setEncoding('utf8').on('data', (d) => { texto += d; process.stdout.write(d) })
  c.on('error', erro).on('close', (codigo) => ok({ codigo, texto }))
})
// Como está no README: baixar e executar.
const instalar = (mais) => windows
  ? rodar('powershell.exe', ['-NoProfile', '-Command', `irm ${ORIGEM}/instalar.ps1 | iex; exit $LASTEXITCODE`], mais)
  : rodar('sh', ['-c', `curl -fsSL ${ORIGEM}/instalar.sh | sh`], mais)
const boongo = (...a) => windows
  ? rodar('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(pasta, 'comandos.ps1'), ...a])
  : rodar(join(pasta, 'boongo'), a)
/** "boongo desinstalar" em um terminal, com uma resposta por pergunta. */
const conversar = async (respostas, salvar) => {
  if (!windows) {
    return rodar('sh', ['-c', 'for r in "$@"; do sleep 4; echo "$r"; done | script -qec "$COMANDO" /dev/null', 'sh', ...respostas], { COMANDO: `'${join(pasta, 'boongo')}' desinstalar`, BOONGO_SALVAR: salvar })
  }
  // Uma janela escondida é um terminal de verdade. Só a leitura do teclado é trocada pelas respostas.
  const ps = join(tmp, 'conversa.ps1'), saiu = join(tmp, 'conversa.txt'), aspas = (t) => `'${t.replaceAll("'", "''")}'`
  writeFileSync(ps, `\ufeff$global:r = [Collections.Queue]@(${respostas.map(aspas).join(', ')})
function global:Read-Host([string]$p) { $x = $global:r.Dequeue(); Write-Host "$p $x"; return $x }
$env:BOONGO_SALVAR = ${aspas(salvar)}
& ${aspas(join(pasta, 'comandos.ps1'))} desinstalar *> ${aspas(saiu)}
exit $LASTEXITCODE`)
  const r = await rodar('powershell.exe', ['-NoProfile', '-Command', `exit (Start-Process powershell.exe -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File "${ps}"').ExitCode`])
  // O PowerShell quebra as linhas na largura da janela.
  const texto = existsSync(saiu) ? readFileSync(saiu, 'utf16le') : 'sem saída'
  console.log(texto)
  return { ...r, texto: texto.replace(/\s+/g, ' ') }
}
const config = (k) => readFileSync(join(pasta, '.env'), 'utf8').match(new RegExp(`^${k}=(.*?)\\r?$`, 'm'))?.[1]
const api = async (caminho, opcoes = {}) => {
  const r = await fetch(`${APP}/api/cofres${caminho}`, { ...opcoes, headers: { 'x-boongo': '1' } })
  assert.equal(r.status, 200, `${caminho}: ${r.status}`)
  return r
}

let passos = 0
const passo = async (nome, f) => {
  const inicio = Date.now()
  console.log(`\n=== ${nome}`)
  await f()
  passos++
  console.log(`=== certo: ${nome} (${Math.round((Date.now() - inicio) / 1000)} s)`)
}
const codigo = (r, esperado) => assert.equal(r.codigo, esperado, `saiu com ${r.codigo}, e não ${esperado}`)

const cofre = join(tmp, 'cofre.bgm'), esperado = join(tmp, 'esperado.json')
const id = randomUUID(), versao = `0000000001-${Date.now()}.bgm`
const cofreIntacto = async () => {
  const lista = (await (await api('')).json()).cofres
  assert.deepEqual(lista.map((c) => [c.id, c.nome, c.versao]), [[id, 'Cofre de teste', versao]])
  assert.ok(Buffer.from(await (await api(`/${id}/${versao}`)).arrayBuffer()).equals(readFileSync(cofre)), 'o cofre voltou diferente')
}
const copiasGuardadas = () => readdirSync(copias, { recursive: true }).filter((f) => f.endsWith('.bgm')).map((f) => join(copias, f))

try {
  mkdirSync(copias)
  for (const v of V) execFileSync(process.execPath, [join(raiz, 'instalar/empacotar.mjs'), 'exemplo/boongo-money', join(tmp, v)], { env: { ...limpo, BOONGO_VERSAO_TESTE: v }, stdio: 'inherit' })
  execFileSync(process.execPath, [join(raiz, 'rust/app-atual.mjs'), 'gerar', cofre, esperado], { env: limpo, stdio: 'inherit' })
  const pronta = process.argv[2]
  if (pronta) docker('tag', pronta, `${NOME}:${V[0]}`)
  atual = V[0]

  await passo('recusa um pacote diferente do publicado', async () => {
    estragar = true
    const r = await instalar()
    estragar = false
    assert.notEqual(r.codigo, 0)
    assert.match(r.texto, /diferente do publicado/)
    assert.ok(!existsSync(pasta), 'algo foi instalado')
  })
  await passo('instala do zero', async () => {
    const r = await instalar()
    codigo(r, 0)
    assert.match(r.texto, /Pronto: BoongoMoney/)
    assert.equal(config('BOONGO_VERSAO'), V[0])
    docker('tag', `${NOME}:${V[0]}`, GUARDADA)
    codigo(await boongo('conferir'), 0)
  })
  await passo('entrega as páginas e recusa outros sites', async () => {
    const r = await fetch(`${APP}/`)
    assert.equal(r.status, 200)
    assert.match(r.headers.get('content-security-policy') ?? '', /connect-src 'self'/)
    const wasm = await fetch(`${APP}/app_bg.wasm`)
    assert.ok(WebAssembly.validate(await wasm.arrayBuffer()), 'o programa das páginas não é válido')
    assert.equal((await fetch(`${APP}/api/cofres`)).status, 403)
    const host = await new Promise((ok, erro) => request(`${APP}/`, { headers: { host: 'outro.exemplo.com' } }, (x) => { x.resume(); ok(x.statusCode) }).on('error', erro).end())
    assert.equal(host, 403)
  })
  await passo('guarda um cofre e a cópia dele', async () => {
    assert.equal((await (await api(`/${id}/${versao}?base=`, { method: 'PUT', body: readFileSync(cofre) })).json()).copia, true)
    await cofreIntacto()
    assert.equal(copiasGuardadas().length, 1)
    // A pessoa precisa conseguir ler a própria cópia.
    assert.ok(readFileSync(copiasGuardadas()[0]).equals(readFileSync(cofre)))
  })
  await passo('desliga e liga', async () => {
    codigo(await boongo('desligar'), 0)
    codigo(await boongo('conferir'), 1)
    codigo(await boongo('ligar'), 0)
    await cofreIntacto()
  })
  await passo('atualiza', async () => {
    docker('tag', GUARDADA, `${NOME}:${V[1]}`)
    atual = V[1]
    codigo(await boongo('atualizar'), 0)
    assert.equal(config('BOONGO_VERSAO'), V[1])
    assert.deepEqual(readdirSync(join(pasta, 'versoes')).sort(), V.slice(0, 2))
    await cofreIntacto()
    const r = await boongo('atualizar')
    codigo(r, 0)
    assert.match(r.texto, /já está na versão|mais nova/)
  })
  await passo('volta sozinho de uma versão que não liga', async () => {
    docker('pull', '-q', 'hello-world')
    docker('tag', 'hello-world', `${NOME}:${V[2]}`)
    atual = V[2]
    codigo(await boongo('atualizar'), 1)
    assert.equal(config('BOONGO_VERSAO'), V[1])
    codigo(await boongo('conferir'), 0)
    await cofreIntacto()
    atual = V[1]
  })
  await passo('recusa uma segunda instalação com o mesmo nome', async () => {
    const r = await instalar({ BOONGO_PASTA: join(tmp, 'outra') })
    codigo(r, 1)
    assert.match(r.texto, /existe um BoongoMoney/)
    await cofreIntacto()
  })
  const salvos = (base) => readdirSync(base, { recursive: true }).filter((f) => f.endsWith('.bgm')).map((f) => join(base, f))
  const cofreSalvo = (base) => {
    assert.equal(salvos(base).length, 1)
    assert.ok(readFileSync(salvos(base)[0]).equals(readFileSync(cofre)), 'o cofre salvo é diferente')
  }
  await passo('salva o cofre em outra pasta', async () => {
    const r = await boongo('salvar', join(tmp, 'Pen drive da Ana'))
    codigo(r, 0)
    assert.match(r.texto, /Salvo e conferido/)
    cofreSalvo(join(tmp, 'Pen drive da Ana'))
    await cofreIntacto()
  })
  await passo('desinstala e mantém os dados', async () => {
    codigo(await boongo('desinstalar'), 2)
    await cofreIntacto()
    codigo(await boongo('desinstalar', 'sim'), 0)
    assert.equal(docker('ps', '-aq', '--filter', `label=com.docker.compose.project=${NOME}`), '')
    assert.equal(docker('images', '-q', NOME), '')
    assert.ok(existe('volume', `${NOME}_dados`))
    assert.equal(copiasGuardadas().length, 1)
  })
  await passo('instala de novo, e o cofre volta', async () => {
    docker('tag', GUARDADA, `${NOME}:${V[1]}`)
    codigo(await instalar(), 0)
    await cofreIntacto()
    // Abre com a senha e com a frase, e compara o conteúdo.
    execFileSync(process.execPath, [join(raiz, 'rust/app-atual.mjs'), 'conferir', copiasGuardadas()[0], esperado], { env: limpo, stdio: 'inherit' })
  })
  // Com perguntas, o comando exige um terminal de verdade. No Mac, o "script" tem outras opções.
  if (process.platform !== 'darwin') {
    await passo('não remove nada se não der para salvar, ou sem confirmar', async () => {
      const arquivo = join(tmp, 'ocupado')
      writeFileSync(arquivo, '')
      const falhou = await conversar(['', 's', 'apagar'], arquivo)
      codigo(falhou, 1)
      assert.match(falhou.texto, /nada foi removido/)
      await cofreIntacto()
      const desistiu = await conversar(['n', '', 'apagar'], join(tmp, 'nada'))
      codigo(desistiu, 1)
      assert.match(desistiu.texto, /Nada foi removido/)
      assert.ok(!existsSync(join(tmp, 'nada')))
      await cofreIntacto()
    })
    await passo('salva o cofre, desinstala e apaga o que a pessoa pediu', async () => {
      const levar = join(tmp, 'Downloads da Ana')
      codigo(await conversar(['', 's', 'apagar'], levar), 0)
      assert.ok(!existe('volume', `${NOME}_dados`), 'os cofres do Docker continuam lá')
      cofreSalvo(levar)
      assert.equal(copiasGuardadas().length, 1)
      execFileSync(process.execPath, [join(raiz, 'rust/app-atual.mjs'), 'conferir', salvos(levar)[0], esperado], { env: limpo, stdio: 'inherit' })
    })
  }
  console.log(`\nInstalador certo: ${passos} passos em ${process.platform} ${process.arch}.`)
} catch (e) {
  process.exitCode = 1
  console.error(`\nFALHOU depois de ${passos} passos.`, e)
  try { console.error(docker('ps', '-a', '--filter', `label=com.docker.compose.project=${NOME}`), '\n', docker('logs', '--tail', '40', `${NOME}-app-1`)) } catch { /* não chegou a ligar */ }
} finally {
  site.close()
  // Só o que tem o nome deste teste, e que não existia antes dele.
  const apagar = (...a) => { try { docker(...a) } catch { /* já não existe */ } }
  for (const c of docker('ps', '-aq', '--filter', `label=com.docker.compose.project=${NOME}`).split('\n').filter(Boolean)) apagar('rm', '-f', c)
  for (const s of ['dados', 'canal', 'login', 'tunel']) apagar('volume', 'rm', `${NOME}_${s}`)
  for (const s of ['default', 'claude', 'ferramenta']) apagar('network', 'rm', `${NOME}_${s}`)
  for (const i of [...V.map((v) => `${NOME}:${v}`), GUARDADA]) apagar('image', 'rm', i)
  if (!tinhaHello) apagar('image', 'rm', 'hello-world')
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5 })
}
