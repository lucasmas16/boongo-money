# BoongoMoney: baixa o codigo desta versao, confere a soma e monta tudo neste computador.
# Sem acentos de proposito: o PowerShell 5.1 estraga os acentos do que vem da internet. O resto fica em comandos.ps1.
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $versao = '__VERSAO__'; $soma = '__SOMA__'
  $origem = if ($env:BOONGO_ORIGEM) { $env:BOONGO_ORIGEM } else { "https://github.com/__REPO__/releases/download/v$versao" }
  $pasta = if ($env:BOONGO_PASTA) { $env:BOONGO_PASTA } else { Join-Path $HOME 'BoongoMoney' }
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("boongo-" + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory $tmp | Out-Null
  try {
    Write-Host "Baixando o BoongoMoney $versao..."
    $pacote = Join-Path $tmp 'pacote.tar.gz'
    Invoke-WebRequest -UseBasicParsing "$origem/boongomoney-$versao.tar.gz" -OutFile $pacote
    if ((Get-FileHash $pacote -Algorithm SHA256).Hash -ne $soma) { throw 'O arquivo baixado chegou diferente do publicado. Nada foi instalado. Tente de novo.' }
    $novo = Join-Path $tmp 'novo'
    New-Item -ItemType Directory $novo | Out-Null
    & "$env:SystemRoot\System32\tar.exe" -xzf $pacote -C $novo
    if ($LASTEXITCODE) { throw 'Falhou ao abrir o pacote. Nada foi instalado.' }
    $destino = Join-Path $pasta "versoes\$versao"
    if (Test-Path $destino) { Remove-Item $destino -Recurse -Force }
    New-Item -ItemType Directory (Split-Path $destino) -Force | Out-Null
    # Copiar, e nao mover: a pasta temporaria pode estar em outro disco.
    Copy-Item $novo $destino -Recurse
  } finally { Remove-Item $tmp -Recurse -Force }
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $destino 'instalar\comandos.ps1') instalar
}
