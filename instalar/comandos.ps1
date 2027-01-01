# Comandos do BoongoMoney no Windows. O mesmo que comandos.sh faz no Mac e no Linux: ao mudar um, mude o outro.
# Funciona no Windows PowerShell 5.1, que já vem no Windows. Fica em BoongoMoney\comandos.ps1 e é aberto por boongo.cmd.
param([Parameter(Position = 0)][string]$Pedido = 'ajuda', [Parameter(Position = 1)][string]$Opcao = '', [Parameter(Position = 2)][string]$Email = '')
# "Continue": no 5.1, qualquer aviso do Docker viraria erro. Cada chamada confere $LASTEXITCODE.
$ErrorActionPreference = 'Continue'

# Sem as propagandas do Docker no meio das mensagens.
$env:DOCKER_CLI_HINTS = 'false'

$instalando = Test-Path (Join-Path $PSScriptRoot 'leitores')
$Pasta = if ($instalando) { (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path } else { $PSScriptRoot }
$Config = Join-Path $Pasta '.env'
$SemPerguntas = [Console]::IsInputRedirected

function Sair([string]$texto, [int]$codigo = 1) { Write-Host "`n$texto" -ForegroundColor Yellow; exit $codigo }
function Mudo([string[]]$a) { & docker @a *> $null; return $LASTEXITCODE -eq 0 }
function Saida([string[]]$a) { return (& docker @a 2> $null | Out-String).Trim() }

# ---------- configuração: uma linha por item, "NOME=valor", sem aspas ----------
function Ler-Config {
  $c = [ordered]@{}
  if (Test-Path $Config) {
    foreach ($l in [IO.File]::ReadAllLines($Config)) { if ($l -match '^(BOONGO_[A-Z_]+)=(.*)$') { $c[$Matches[1]] = $Matches[2].Trim() } }
  }
  return $c
}
function Gravar-Config($c) {
  $l = @('# Configuração do BoongoMoney deste computador. Depois de mudar, rode: boongo ligar') + @($c.Keys | ForEach-Object { "$_=$($c[$_])" })
  [IO.File]::WriteAllLines("$Config.novo", $l)
  Move-Item "$Config.novo" $Config -Force
}
function Codigo { return Join-Path $Pasta "versoes\$($script:C.BOONGO_VERSAO)" }
function Imagem([string]$versao = $script:C.BOONGO_VERSAO) { return "$($script:C.BOONGO_NOME):$versao" }
function Imagem-Claude([string]$versao = $script:C.BOONGO_VERSAO) { return "$($script:C.BOONGO_NOME)-claude:$versao" }
function Endereco { return "http://localhost:$($script:C.BOONGO_PORTA)" }
function Partes-Compor {
  # Valores do arquivo, e não de outra variável de mesmo nome que esteja no terminal.
  foreach ($k in $script:C.Keys) { Set-Item "env:$k" $script:C[$k] }
  $p = @('compose', '-p', $script:C.BOONGO_NOME, '-f', (Join-Path (Codigo) 'rust\compose.yml'), '-f', (Join-Path (Codigo) 'instalar\compose.yml'))
  if (Mudo @('image', 'inspect', (Imagem-Claude))) { $p += '--profile', 'claude' }
  return $p
}
function Compor([string[]]$a) { $p = @(Partes-Compor) + $a; & docker @p | Out-Host; return $LASTEXITCODE -eq 0 }
# Direto no terminal, quando há perguntas: o texto aparece na hora, e o que a pessoa digita não passa por aqui. Devolve o código de saída.
function Conversar([string[]]$a) {
  $p = @(Partes-Compor) + @('run', '--rm', '--no-deps') + $a
  return (Start-Process docker -ArgumentList ($p | ForEach-Object { "`"$_`"" }) -NoNewWindow -Wait -PassThru).ExitCode
}
# O app primeiro. O túnel vem depois e à parte: sem internet, o app liga do mesmo jeito.
function Subir {
  if (-not ((Compor @('up', '--detach', '--wait', '--remove-orphans')) -and (Responde))) { return $false }
  $script:semTunel = $script:C.BOONGO_CELULAR -and -not (Compor @('--profile', 'celular', 'up', '--detach', '--wait', '--no-deps', 'tunel'))
  if ($semTunel) { Write-Host 'O app ligou, mas o celular ainda não alcança. Confira a internet; ele tenta de novo sozinho.' -ForegroundColor Yellow }
  return $true
}
function Responde { try { return (Invoke-WebRequest -UseBasicParsing "$(Endereco)/saude" -TimeoutSec 10).StatusCode -eq 200 } catch { return $false } }

# ---------- o que o computador precisa ter ----------
function Exigir-Docker {
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    $comando = 'winget install --exact --id Docker.DockerDesktop'
    if (-not $SemPerguntas -and (Get-Command winget -ErrorAction SilentlyContinue)) {
      Write-Host 'Falta o Docker Desktop, o programa que roda o BoongoMoney. É grátis para uso pessoal.'
      if ((Read-Host 'Instalar agora? O Windows pode pedir permissão e reiniciar. (s/N)') -eq 's') {
        & winget install --exact --id Docker.DockerDesktop | Out-Host
        Sair 'Abra o Docker Desktop, leia e aceite os termos, espere ele terminar de ligar e rode o instalador de novo.' 2
      }
    }
    Sair "Falta o Docker Desktop. Instale com:`n  $comando`nou por https://docs.docker.com/desktop/setup/install/windows-install/ e rode de novo." 2
  }
  if (-not (Mudo @('info'))) { Sair 'O Docker está desligado. Abra o Docker Desktop, espere ele terminar de ligar e rode de novo.' 2 }
  if ((Saida @('info', '--format', '{{.OSType}}')) -ne 'linux') { Sair 'O Docker está no modo de contêineres do Windows. No ícone dele, escolha "Switch to Linux containers" e rode de novo.' 2 }
  $motor = Saida @('version', '--format', '{{.Server.Version}}'); $compose = Saida @('compose', 'version', '--short')
  if ([int]($motor -split '\.')[0] -lt 25) { Sair "O Docker está na versão $motor, e é preciso a 25 ou mais nova. Atualize o Docker Desktop." 2 }
  if (-not ($compose -match '^v?(\d+)\.(\d+)' -and ([int]$Matches[1] -gt 2 -or ([int]$Matches[1] -eq 2 -and [int]$Matches[2] -ge 24)))) { Sair 'O Docker Compose é antigo. Atualize o Docker Desktop.' 2 }
  if (-not (Mudo @('buildx', 'version'))) { Sair 'Falta o Docker Buildx, que vem no Docker Desktop. Atualize o Docker Desktop.' 2 }
}
# Outra instalação com o mesmo nome perderia o lugar para esta.
function Exigir-Nome-Livre {
  foreach ($arquivos in @(& docker ps -a --filter "label=com.docker.compose.project=$($C.BOONGO_NOME)" --format 'de {{.Label \"com.docker.compose.project.config_files\"}}' 2> $null)) {
    if ($arquivos.IndexOf("$Pasta\", [StringComparison]::OrdinalIgnoreCase) -lt 0) {
      Sair "Já existe um BoongoMoney neste computador, ligado por outra pasta:`n  $(($arquivos.Substring(3) -split ',')[0])`nNada foi mudado. Use aquele, ou desligue-o antes de instalar este."
    }
  }
}
function Exigir-Porta-Livre {
  if (Saida @('ps', '-q', '--filter', "label=com.docker.compose.project=$($C.BOONGO_NOME)", '--filter', 'label=com.docker.compose.service=app')) { return }
  try { $t = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, [int]$C.BOONGO_PORTA); $t.Start(); $t.Stop() }
  catch {
    $como = if (Test-Path $Config) { "troque BOONGO_PORTA em $Config" } else { "`$env:BOONGO_PORTA = '4181'" }
    Sair "O endereço localhost:$($C.BOONGO_PORTA) já está em uso por outro programa. Escolha outro número e rode de novo:`n  $como"
  }
}
function Avisar-Recursos {
  $gb = [math]::Round([double](Saida @('info', '--format', '{{.MemTotal}}')) / 1GB, 1)
  if ($gb -lt 3.5) { Write-Host "Aviso: o Docker só tem $gb GB de memória. A montagem pode falhar; feche outros programas." -ForegroundColor Yellow }
  $livre = [math]::Floor((Get-PSDrive ($env:LOCALAPPDATA).Substring(0, 1)).Free / 1GB)
  if ($livre -lt 10) { Write-Host "Aviso: há $livre GB livres no disco, e a montagem usa cerca de 6 GB por alguns minutos." -ForegroundColor Yellow }
}

# ---------- montagem ----------
function Montar {
  if (Mudo @('image', 'inspect', (Imagem))) { return }
  Avisar-Recursos
  Write-Host "`nMontando o BoongoMoney neste computador. Na primeira vez leva de 5 a 20 minutos; pode deixar rodando.`n"
  # Um montador só nosso, apagado no fim: libera o espaço sem mexer no que outros projetos guardaram no Docker.
  $montador = $env:BOONGO_MONTADOR; $nosso = -not $montador
  $tinhaMotor = Mudo @('image', 'inspect', 'moby/buildkit:buildx-stable-1')
  if ($nosso) {
    $montador = "$($C.BOONGO_NOME)-montagem"
    $null = Mudo @('buildx', 'rm', '--force', $montador)
    if (-not (Mudo @('buildx', 'create', '--name', $montador, '--driver', 'docker-container'))) { Sair 'O Docker não conseguiu preparar a montagem.' }
  }
  try {
    & docker buildx build --builder $montador --load --provenance=false -t (Imagem) -f (Join-Path (Codigo) 'instalar\Dockerfile') (Codigo) | Out-Host
    $certo = $LASTEXITCODE -eq 0
  } finally {
    if ($nosso) { $null = Mudo @('buildx', 'rm', '--force', $montador); if (-not $tinhaMotor) { $null = Mudo @('image', 'rm', 'moby/buildkit:buildx-stable-1') } }
  }
  if (-not $certo) { Voltar-Versao; Sair 'A montagem não terminou. Confira a internet, o espaço em disco e a memória, e rode de novo. O que já funcionava continua como estava.' }
}
function Montar-Claude {
  # O montador do próprio Docker, com o nome do contexto em uso, enxerga a imagem do app, que só existe neste computador.
  & docker buildx build --builder (Saida @('context', 'show')) --provenance=false --build-arg ORIGEM=imagem --build-arg "APP=$(Imagem)" --build-arg REGRAS=claude-regras-livre.json --build-arg CONTA=qualquer -t (Imagem-Claude) -f (Join-Path (Codigo) 'rust\Dockerfile.claude') (Join-Path (Codigo) 'rust') | Out-Host
  return $LASTEXITCODE -eq 0
}
function Voltar-Versao {
  if (-not $script:antes) { return }
  $script:C.BOONGO_VERSAO = $script:antes
  Gravar-Config $script:C
}

# ---------- pedidos ----------
function Instalar {
  $script:C = Ler-Config
  $nova = Split-Path (Split-Path $PSScriptRoot) -Leaf
  $script:antes = if ($C.BOONGO_VERSAO -ne $nova) { $C.BOONGO_VERSAO }
  foreach ($p in @(@('BOONGO_NOME', 'boongomoney'), @('BOONGO_PORTA', '4180'), @('BOONGO_USUARIO', '65532:65532'),
      @('BOONGO_COPIAS', (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'BoongoMoney-copias')))) {
    if (-not $C[$p[0]]) { $v = [Environment]::GetEnvironmentVariable($p[0]); $C[$p[0]] = if ($v) { $v } else { $p[1] } }
  }
  $C.BOONGO_VERSAO = $nova
  Exigir-Docker
  Exigir-Nome-Livre
  Exigir-Porta-Livre
  Montar
  $comClaude = $antes -and (Mudo @('image', 'inspect', (Imagem-Claude $antes)))
  if ($comClaude -and -not (Mudo @('image', 'inspect', (Imagem-Claude))) -and -not (Montar-Claude)) { Write-Host 'A leitura com o Claude não foi atualizada. Depois, rode: boongo claude' -ForegroundColor Yellow }
  New-Item -ItemType Directory $C.BOONGO_COPIAS -Force | Out-Null
  Gravar-Config $C
  if (-not (Subir)) {
    $null = Compor @('logs', '--tail', '20', 'app')
    if (-not $antes) { Sair 'O BoongoMoney foi montado, mas não ligou. As linhas acima dizem por quê.' }
    Write-Host "`nA versão $nova não ligou. Voltando para a $antes." -ForegroundColor Yellow
    Voltar-Versao
    if (Subir) { Sair "A versão $antes está no ar de novo, com os seus dados." }
    Sair "A versão $antes também não ligou. Seus cofres continuam guardados no Docker e em $($C.BOONGO_COPIAS)."
  }
  Copy-Item (Join-Path $PSScriptRoot 'comandos.ps1'), (Join-Path $PSScriptRoot 'boongo.cmd') $Pasta -Force
  # Fica só a versão de agora e a anterior.
  foreach ($v in Get-ChildItem (Join-Path $Pasta 'versoes') -Directory | Where-Object { $_.Name -notin @($nova, $antes) }) {
    if (-not $antes -and $v.Name -eq $C.BOONGO_ANTERIOR) { continue }
    $null = Mudo @('image', 'rm', (Imagem $v.Name)); $null = Mudo @('image', 'rm', (Imagem-Claude $v.Name))
    Remove-Item $v.FullName -Recurse -Force
  }
  if ($antes) { $C.BOONGO_ANTERIOR = $antes; Gravar-Config $C }
  Write-Host "`nPronto: BoongoMoney $nova em $(Endereco)" -ForegroundColor Green
  Write-Host "Use sempre esse endereço, com `"localhost`".`nComandos: $(Join-Path $Pasta 'boongo') ajuda`nCópias dos cofres, cifradas: $($C.BOONGO_COPIAS)"
  if ($C.BOONGO_COPIAS -match 'OneDrive') { Write-Host 'Essa pasta é do OneDrive, então as cópias, que são cifradas, também vão para a sua nuvem.' }
  Write-Host 'Guarde a senha e as 12 palavras do cofre: sem elas, ninguém recupera os dados.'
  if (-not $env:BOONGO_SEM_NAVEGADOR) { Start-Process (Endereco) }
}
function Ligar {
  Exigir-Docker; Exigir-Nome-Livre; Exigir-Porta-Livre
  if (-not (Subir)) { Sair 'Não ligou. Veja o que falta com: boongo conferir' }
  Write-Host "`nBoongoMoney no ar em $(Endereco)"
}
function Conferir {
  Exigir-Docker
  $script:falhas = 0
  function Item([string]$nome, [bool]$certo, [string]$ajuda) {
    if ($certo) { Write-Host "ok     $nome" } else { $script:falhas++; Write-Host "FALHA  $nome`n       $ajuda" -ForegroundColor Yellow }
  }
  $app = Saida @('ps', '-q', '--filter', "label=com.docker.compose.project=$($C.BOONGO_NOME)", '--filter', 'label=com.docker.compose.service=app')
  Item "versão $($C.BOONGO_VERSAO) montada" (Mudo @('image', 'inspect', (Imagem))) 'Rode o instalador de novo.'
  Item 'app ligado' ([bool]$app) 'Rode: boongo ligar'
  if ($app) {
    Item 'app saudável' ((Saida @('inspect', $app, '--format', '{{.State.Health.Status}}')) -eq 'healthy') 'Espere um minuto e confira de novo.'
    Item "$(Endereco) responde" (Responde) 'Confira se outro programa usa essa porta.'
    Item 'só este computador alcança' ((Saida @('port', $app)) -match '127\.0\.0\.1:\d+$' -and (Saida @('port', $app)) -notmatch '0\.0\.0\.0|\[::\]') 'A porta foi aberta para a rede. Rode o instalador de novo.'
    Item 'cofres e cópias podem ser gravados' (Mudo @('exec', $app, '/servidor', 'pastas')) "Confira a pasta $($C.BOONGO_COPIAS)"
  }
  if (Mudo @('image', 'inspect', (Imagem-Claude))) {
    $claude = Saida @('ps', '-q', '--filter', "label=com.docker.compose.project=$($C.BOONGO_NOME)", '--filter', 'label=com.docker.compose.service=claude')
    Item 'leitura com o Claude ligada' ([bool]$claude) 'Rode: boongo claude'
  }
  if ($C.BOONGO_CELULAR) {
    $tunel = Saida @('ps', '-q', '--filter', "label=com.docker.compose.project=$($C.BOONGO_NOME)", '--filter', 'label=com.docker.compose.service=tunel')
    Item 'túnel do celular conectado' ($tunel -and (Saida @('inspect', $tunel, '--format', '{{.State.Health.Status}}')) -eq 'healthy') 'Confira a internet e rode: boongo ligar'
    Item "$($C.BOONGO_CELULAR) pede login" (Compor @('run', '--rm', '--no-deps', '-T', 'celular', 'conferir')) 'Se o aviso acima falar em login, rode: boongo celular desligar'
  }
  if ($falhas) { Sair "$falhas item(ns) com problema." }
  Write-Host "`nTudo certo."
}
function Atualizar {
  Exigir-Docker
  $repo = (Get-Content (Join-Path (Codigo) 'instalar\repositorio.txt') -Raw).Trim()
  $url = if ($env:BOONGO_ORIGEM) { "$env:BOONGO_ORIGEM/instalar.ps1" } else { "https://github.com/$repo/releases/latest/download/instalar.ps1" }
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  try { $r = (Invoke-WebRequest -UseBasicParsing $url).Content } catch { Sair 'Não consegui ver se há versão nova. Confira a internet. Nada foi mudado.' }
  $texto = if ($r -is [byte[]]) { [Text.Encoding]::UTF8.GetString($r) } else { $r }
  if ($texto -notmatch "versao = '([0-9A-Za-z.+-]+)'") { Sair 'A resposta não parece o instalador do BoongoMoney. Nada foi mudado.' }
  if ($Matches[1] -eq $C.BOONGO_VERSAO) { Write-Host "Você já está na versão mais nova, $($C.BOONGO_VERSAO)."; return }
  $env:BOONGO_PASTA = $Pasta; $env:BOONGO_SEM_NAVEGADOR = '1'
  Invoke-Expression $texto
}
function Claude {
  Exigir-Docker
  $modo = $Opcao
  if ($modo -eq 'sair') {
    $null = Compor @('rm', '--stop', '--force', 'claude')
    $null = Mudo @('volume', 'rm', "$($C.BOONGO_NOME)_login")
    foreach ($v in Get-ChildItem (Join-Path $Pasta 'versoes') -Directory) { $null = Mudo @('image', 'rm', (Imagem-Claude $v.Name)) }
    Write-Host 'Leitura com o Claude desligada. O login ou a chave foi apagado deste computador.'
    return
  }
  if ($modo -notin @('chave', 'entrar')) {
    Write-Host "A leitura com o Claude usa a sua própria conta. O texto da fatura, mascarado, vai para a Anthropic quando você pede.`n"
    Write-Host "  1  Chave de API (console.anthropic.com), cobrada por uso`n  2  Entrar na sua conta pelo navegador"
    if ($SemPerguntas) { Sair 'Diga qual: boongo claude chave, ou boongo claude entrar' 2 }
    $modo = @{ '1' = 'chave'; '2' = 'entrar' }[(Read-Host 'Qual?')]
    if (-not $modo) { Sair 'Nada foi mudado.' }
  }
  if (-not (Montar-Claude)) { Sair 'Não consegui preparar a leitura com o Claude. Confira a internet e rode de novo.' }
  if ($modo -eq 'chave') {
    if ($SemPerguntas) { $k = [Console]::In.ReadLine() }
    else { $k = [Net.NetworkCredential]::new('', (Read-Host 'Cole a chave (ela não aparece na tela)' -AsSecureString)).Password }
    if ($k -notmatch '^\s*sk-ant-\S+\s*$') { $null = Claude-Sem-Conta; Sair 'Isso não parece uma chave da Anthropic, que começa com "sk-ant-". Nada foi guardado.' }
    # Pela entrada do comando: assim a chave não aparece na lista de programas nem no histórico.
    $p = @(Partes-Compor) + @('run', '--rm', '--no-deps', '-T', '--entrypoint', 'sh', 'claude', '-c', 'umask 077; cat > /claude/chave')
    $k.Trim() | & docker @p | Out-Host
    $certo = $LASTEXITCODE -eq 0
  } else {
    $certo = (Compor @('run', '--rm', '--no-deps', '--entrypoint', 'rm', 'claude', '-f', '/claude/chave')) -and (Conversar @('--entrypoint', 'claude', 'claude', 'auth', 'login')) -eq 0
  }
  if (-not $certo) { $null = Claude-Sem-Conta; Sair 'A conta não foi ligada. Rode de novo: boongo claude' }
  if (-not (Subir)) { Sair 'A conta foi guardada, mas a leitura não ligou. Rode: boongo conferir' }
  Write-Host "`nLeitura com o Claude ligada. Ela aparece no app quando uma fatura não for reconhecida. Para desligar: boongo claude sair"
}
# Conversa com a Cloudflare em um contêiner à parte (instalar/celular.mjs). O token, quando é preciso, a pessoa digita lá.
function Ferramenta-Celular([string[]]$a) {
  if (-not $SemPerguntas) { return Conversar (@('celular') + $a) }
  $p = @(Partes-Compor) + @('run', '--rm', '--no-deps', '-T', 'celular') + $a
  [Console]::In.ReadToEnd() | & docker @p | Out-Host
  return $LASTEXITCODE
}
function Fechar-Celular {
  $null = Compor @('--profile', 'celular', 'rm', '--stop', '--force', 'tunel')
  $C.BOONGO_CELULAR = ''; Gravar-Config $C
}
function Celular {
  Exigir-Docker
  switch ($Opcao) {
    'conferir' { if (-not (Compor @('run', '--rm', '--no-deps', '-T', 'celular', 'conferir'))) { exit 1 }; return }
    'desligar' { Fechar-Celular; $null = Subir; Write-Host 'Acesso pelo celular desligado. O endereço continua protegido na sua Cloudflare, sem levar a lugar nenhum. Para ligar de novo: boongo celular'; return }
    'remover' {
      Fechar-Celular
      if ((Ferramenta-Celular @('remover')) -ne 0) { Sair 'O túnel está fechado, mas nem tudo foi apagado da Cloudflare. Rode de novo: boongo celular remover' }
      $null = Mudo @('volume', 'rm', "$($C.BOONGO_NOME)_tunel"); $null = Subir
      return
    }
  }
  $a = @('ligar') + @($Opcao, $Email | Where-Object { $_ })
  $saiu = Ferramenta-Celular $a
  if ($saiu -eq 3) { Fechar-Celular; $null = Subir; Sair 'O túnel está fechado.' }
  if ($saiu -ne 0) { Sair 'Nada mudou neste computador.' }
  $p = @(Partes-Compor) + @('run', '--rm', '--no-deps', '-T', 'celular', 'endereco')
  $C.BOONGO_CELULAR = (& docker @p 2> $null | Out-String).Trim(); Gravar-Config $C
  if (-not (Subir)) { Sair 'O app não ligou com o endereço novo. Rode: boongo conferir' }
  # Com o túnel no ar, confere outra vez de fora. Sem o login certo, fecha na hora.
  $p = @(Partes-Compor) + @('run', '--rm', '--no-deps', '-T', 'celular', 'conferir')
  & docker @p | Out-Host
  if ($LASTEXITCODE -eq 3) { Fechar-Celular; $null = Subir; Sair 'O endereço não mostrou o login esperado, e o túnel foi fechado.' }
  if ($semTunel) { Sair 'Está tudo criado, mas o túnel ainda não conectou. Se a internet estiver boa, a rede pode bloquear a porta 7844. Confira com: boongo conferir' }
  Write-Host "`nPronto. No celular, abra https://$($C.BOONGO_CELULAR), entre com o código que chega no e-mail e depois com a senha do cofre." -ForegroundColor Green
  Write-Host 'Se não abrir no Wi-Fi de casa, use a rede do celular ou espere meia hora: o roteador demora a conhecer um endereço novo.'
}
function Claude-Sem-Conta { if (-not (Mudo @('volume', 'inspect', "$($C.BOONGO_NOME)_login"))) { Mudo @('image', 'rm', (Imagem-Claude)) } }
function Pasta-De-Salvar([string]$base) {
  if (-not $base) { $base = $env:BOONGO_SALVAR }
  # A pessoa pode ter mudado a pasta Downloads de lugar.
  if (-not $base) { try { $base = (New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path } catch { $base = '' } }
  if (-not $base) { $base = Join-Path $HOME 'Downloads' }
  return [IO.Path]::Combine($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($base), "BoongoMoney - cofres $(Get-Date -Format 'yyyy-MM-dd HH\hmm')")
}
# Um arquivo por cofre, com a versão mais nova. Devolve 0 se salvou, 4 se não há cofre e 1 se falhou.
function Salvar-Em([string]$destino) {
  $null = New-Item -ItemType Directory -Force $destino -ErrorAction SilentlyContinue
  if (-not (Test-Path -LiteralPath $destino -PathType Container)) { return 1 }
  $p = @(Partes-Compor) + @('run', '--rm', '--no-deps', '-T', '-v', "${destino}:/salvar", 'app', 'salvar', (Get-Date -Format 'zzz').Replace(':', ''))
  & docker @p *> $null
  $r = $LASTEXITCODE
  # Confere do lado de fora: o arquivo precisa estar no computador, e não só no Docker.
  $salvos = @(Get-ChildItem -LiteralPath $destino -Filter *.bgm | Where-Object Length -gt 0)
  if ($r -eq 0 -and $salvos) {
    Write-Host "`nSalvo e conferido em:`n  $destino" -ForegroundColor Green
    foreach ($f in $salvos) { Write-Host "    $($f.Name)" }
    Write-Host "Guarde também fora deste computador. Para abrir, instale o BoongoMoney, use ""Abrir um arquivo .bgm"" e digite a senha ou as 12 palavras.`n"
    return 0
  }
  if (-not (Get-ChildItem -LiteralPath $destino -Force)) { Remove-Item -LiteralPath $destino }
  if ($r -eq 4) { return 4 }
  return 1
}
function Salvar {
  Exigir-Docker
  switch (Salvar-Em (Pasta-De-Salvar $Opcao)) {
    0 { }
    4 { Sair 'Ainda não há cofre neste computador.' }
    default { Sair 'Não deu para salvar todos os cofres. Confira o espaço e a permissão da pasta, ou escolha outra: boongo salvar <pasta>' }
  }
}
function Desinstalar {
  Exigir-Docker
  Write-Host "Isto tira o BoongoMoney deste computador. As cópias ficam em $($C.BOONGO_COPIAS).`n"
  if (Mudo @('volume', 'inspect', "$($C.BOONGO_NOME)_tunel")) { Write-Host "O endereço do celular continua na sua Cloudflare. Para apagar de lá, pare aqui e rode antes: boongo celular remover`n" }
  $apagar = $false
  if ($Opcao -ne 'sim') {
    if ($SemPerguntas) { Sair 'Para salvar os cofres antes: boongo salvar. Para confirmar a remoção: boongo desinstalar sim' 2 }
    $salvo = 'Você não salvou os cofres agora. '
    $onde = Pasta-De-Salvar ''
    Write-Host 'ANTES DE REMOVER, SALVE OS SEUS COFRES. O arquivo salvo traz os dados de volta em qualquer computador, com a senha ou as 12 palavras.' -ForegroundColor Yellow
    if ($C.BOONGO_CELULAR) { Write-Host 'O que o celular ainda não enviou não entra: abra o app nele e espere sincronizar antes de responder.' }
    if ((Read-Host "Salvar agora em ${onde}? (S/n)") -notlike 'n*') {
      switch (Salvar-Em $onde) {
        0 { $salvo = '' }
        4 { $salvo = ''; Write-Host "`nNão há cofre guardado neste computador.`n" }
        default { Sair 'Não deu para salvar todos os cofres, e nada foi removido. Tente outra pasta: boongo salvar <pasta>. Para remover sem salvar, rode de novo e responda n.' }
      }
    }
    if ((Read-Host 'Remover o BoongoMoney agora? (s/N)') -notlike 's*') { Sair 'Nada foi removido.' }
    $apagar = (Read-Host "$($salvo)Para apagar também os cofres guardados no Docker, digite ""apagar"". Para manter, só Enter") -ceq 'apagar'
  }
  $partes = @('--profile', '*', 'down', '--remove-orphans'); if ($apagar) { $partes += '--volumes' }
  if (-not (Compor $partes)) { Sair 'O Docker não conseguiu desligar o app. Nada foi apagado.' }
  foreach ($v in Get-ChildItem (Join-Path $Pasta 'versoes') -Directory) { $null = Mudo @('image', 'rm', (Imagem $v.Name)); $null = Mudo @('image', 'rm', (Imagem-Claude $v.Name)) }
  foreach ($x in 'versoes', 'comandos.ps1', '.env') { Remove-Item (Join-Path $Pasta $x) -Recurse -Force -ErrorAction SilentlyContinue }
  # boongo.cmd ainda está rodando, e o Windows reclama se ele some antes de terminar. Sai logo depois, a não ser que a pessoa já tenha reinstalado.
  $p = $Pasta.Replace("'", "''")
  Start-Process powershell.exe -WindowStyle Hidden -WorkingDirectory $env:SystemRoot -ArgumentList '-NoProfile', '-Command', "Start-Sleep 2; if (-not (Test-Path -LiteralPath '$p\comandos.ps1')) { Remove-Item -LiteralPath '$p\boongo.cmd'; if (-not (Get-ChildItem -LiteralPath '$p' -Force)) { Remove-Item -LiteralPath '$p' } }"
  if ($apagar) { Write-Host "BoongoMoney e cofres removidos. As cópias continuam em $($C.BOONGO_COPIAS)." }
  else { Write-Host "BoongoMoney removido. Se instalar de novo, os cofres voltam. As cópias estão em $($C.BOONGO_COPIAS)." }
}
function Ajuda {
  Write-Host @"
BoongoMoney
  boongo ligar          liga em $(Endereco) (também liga junto com o Docker)
  boongo desligar       desliga; os dados ficam
  boongo conferir       diz se está tudo certo
  boongo atualizar      monta a versão nova; se ela não ligar, volta para a atual
  boongo claude         opcional: lê faturas desconhecidas com a sua conta do Claude ("claude sair" desliga)
  boongo celular        opcional: abre também no celular, pela sua conta Cloudflare ("celular desligar" fecha, "celular remover" apaga)
  boongo salvar         salva um arquivo de cada cofre em Downloads, ou em outra pasta: boongo salvar <pasta>
  boongo desinstalar    oferece salvar os cofres e tira o app; eles só são apagados se você pedir
Porta e pasta das cópias ficam em $Config
"@
}

if ($instalando) { if ($Pedido -eq 'instalar') { Instalar; exit 0 }; Sair "Use os comandos em $Pasta" }
$C = Ler-Config
if (-not $C.BOONGO_VERSAO) { Sair 'O BoongoMoney não está instalado nesta pasta.' }
switch ($Pedido) {
  'ligar' { Ligar }
  'desligar' { Exigir-Docker; if (-not (Compor @('--profile', '*', 'down'))) { Sair 'O Docker não conseguiu desligar o app.' }; Write-Host 'Desligado. Os dados ficam guardados.' }
  'conferir' { Conferir }
  'atualizar' { $global:LASTEXITCODE = 0; Atualizar; exit $LASTEXITCODE }
  'claude' { Claude }
  'celular' { Celular }
  'salvar' { Salvar }
  'desinstalar' { Desinstalar }
  'ajuda' { Ajuda }
  default { Ajuda; exit 2 }
}
exit 0
