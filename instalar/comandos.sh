#!/bin/sh
# Comandos do BoongoMoney no Mac e no Linux. O mesmo que comandos.ps1 faz no Windows: ao mudar um, mude o outro.
# Fica em BoongoMoney/boongo. Só usa o que todo sistema já tem (POSIX sh).
set -u
# Sem as propagandas do Docker no meio das mensagens.
export DOCKER_CLI_HINTS=false

aqui=$(CDPATH="" cd -- "$(dirname -- "$0")" && pwd)
if [ -d "$aqui/leitores" ]; then instalando=1 pasta=$(CDPATH="" cd -- "$aqui/../../.." && pwd); else instalando='' pasta=$aqui; fi
config="$pasta/.env"
nl='
'

sair() { printf '\n%s\n' "$1" >&2; exit "${2:-1}"; }
mudo() { docker "$@" >/dev/null 2>&1 </dev/null; }
saida() { docker "$@" 2>/dev/null </dev/null; }
perguntar() { printf '%s ' "$1" >&2; IFS= read -r resposta || resposta=''; }

# ---------- configuração: uma linha por item, "NOME=valor", sem aspas ----------
# Cada valor vira uma variável de ambiente, e assim vale o do arquivo, e não o que estiver no terminal.
ler_config() {
  [ -f "$config" ] || return 0
  while IFS= read -r l || [ -n "$l" ]; do
    case $l in BOONGO_*=*) ;; *) continue ;; esac
    nome=${l%%=*}
    case $nome in *[!A-Z_]*) continue ;; esac
    export "$nome=${l#*=}"
  done <"$config"
}
# Troca ou acrescenta uma linha, sem tocar no que a pessoa escreveu no arquivo.
gravar() {
  [ -f "$config" ] || echo '# Configuração do BoongoMoney deste computador. Depois de mudar, rode: boongo ligar' >"$config"
  { grep -v "^$1=" "$config"; printf '%s=%s\n' "$1" "$2"; } >"$config.novo"
  mv "$config.novo" "$config"
  export "$1=$2"
}
codigo() { printf '%s/versoes/%s' "$pasta" "$BOONGO_VERSAO"; }
imagem() { printf '%s:%s' "$BOONGO_NOME" "${1:-$BOONGO_VERSAO}"; }
imagem_claude() { printf '%s-claude:%s' "$BOONGO_NOME" "${1:-$BOONGO_VERSAO}"; }
endereco() { printf 'http://localhost:%s' "$BOONGO_PORTA"; }
compor() {
  if mudo image inspect "$(imagem_claude)"; then set -- --profile claude "$@"; fi
  docker compose -p "$BOONGO_NOME" -f "$(codigo)/rust/compose.yml" -f "$(codigo)/instalar/compose.yml" "$@"
}
# O app primeiro. O túnel vem depois e à parte: sem internet, o app liga do mesmo jeito.
subir() {
  sem_tunel=''
  { compor up --detach --wait --remove-orphans && responde; } || return 1
  if [ -n "${BOONGO_CELULAR:-}" ]; then
    compor --profile celular up --detach --wait --no-deps tunel || { sem_tunel=1; echo 'O app ligou, mas o celular ainda não alcança. Confira a internet; ele tenta de novo sozinho.' >&2; }
  fi
}
baixar() { if command -v curl >/dev/null 2>&1; then curl -fsSL --max-time 30 "$1"; else wget -q -T 30 -O - "$1"; fi; }
responde() { [ "$(baixar "$(endereco)/saude" 2>/dev/null)" = ok ]; }
do_projeto() { saida ps -q --filter "label=com.docker.compose.project=$BOONGO_NOME" --filter "label=com.docker.compose.service=$1"; }

# ---------- o que o computador precisa ter ----------
exigir_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    case $(uname -s) in
      Darwin) sair "Falta o Docker Desktop. Instale por https://docs.docker.com/desktop/setup/install/mac-install/, abra uma vez, leia e aceite os termos e rode de novo." 2 ;;
      *) sair "Falta o Docker. Instale por https://docs.docker.com/engine/install/ e rode de novo." 2 ;;
    esac
  fi
  if ! erro=$(docker info 2>&1 >/dev/null </dev/null); then
    case $erro in
      *'permission denied'*) sair "Este usuário não pode usar o Docker. Siga https://docs.docker.com/engine/install/linux-postinstall/, entre de novo na sua sessão e rode outra vez." 2 ;;
      *) sair 'O Docker está desligado. Ligue o Docker, espere ele terminar de abrir e rode de novo.' 2 ;;
    esac
  fi
  motor=$(saida version --format '{{.Server.Version}}')
  [ "${motor%%.*}" -ge 25 ] 2>/dev/null || sair "O Docker está na versão $motor, e é preciso a 25 ou mais nova." 2
  v=$(saida compose version --short); v=${v#v}; maior=${v%%.*}; resto=${v#*.}; menor=${resto%%.*}
  { [ "$maior" -gt 2 ] || { [ "$maior" -eq 2 ] && [ "$menor" -ge 24 ]; }; } 2>/dev/null || sair 'Falta o Docker Compose 2.24 ou mais novo (pacote docker-compose-plugin).' 2
  mudo buildx version || sair 'Falta o Docker Buildx (pacote docker-buildx-plugin).' 2
}
# Outra instalação com o mesmo nome perderia o lugar para esta.
exigir_nome_livre() {
  outros=$(saida ps -a --filter "label=com.docker.compose.project=$BOONGO_NOME" --format 'de {{.Label "com.docker.compose.project.config_files"}}' | grep -vF "$pasta/" | head -n 1)
  [ -z "$outros" ] || sair "Já existe um BoongoMoney neste computador, ligado por outra pasta:$nl  $(printf %s "${outros#de }" | cut -d, -f1)${nl}Nada foi mudado. Use aquele, ou desligue-o antes de instalar este."
}
exigir_porta_livre() {
  [ -z "$(do_projeto app)" ] || return 0
  # Qualquer resposta, mesmo de erro, mostra que há algo ali. 7 e 1 são "ninguém atendeu".
  if command -v curl >/dev/null 2>&1; then curl -s -o /dev/null --max-time 5 "$(endereco)/"; [ $? -eq 7 ] && return 0
  else wget -q -T 5 -O /dev/null "$(endereco)/" 2>&1 | grep -q . || return 0; fi
  if [ -f "$config" ]; then como="troque BOONGO_PORTA em $config"; else como='export BOONGO_PORTA=4181'; fi
  sair "O endereço localhost:$BOONGO_PORTA já está em uso por outro programa. Escolha outro número e rode de novo:$nl  $como"
}
avisar_recursos() {
  mem=$(saida info --format '{{.MemTotal}}')
  if [ "$((${mem:-0} / 1048576))" -lt 3500 ]; then echo "Aviso: o Docker só tem $((${mem:-0} / 1048576)) MB de memória. A montagem pode falhar; feche outros programas." >&2; fi
  livre=$(df -Pk "$pasta" | awk 'NR == 2 { print int($4 / 1048576) }')
  if [ "${livre:-99}" -lt 10 ]; then echo "Aviso: há $livre GB livres no disco, e a montagem usa cerca de 6 GB por alguns minutos." >&2; fi
}

# ---------- montagem ----------
montar() {
  if mudo image inspect "$(imagem)"; then return 0; fi
  avisar_recursos
  printf '\nMontando o BoongoMoney neste computador. Na primeira vez leva de 5 a 20 minutos; pode deixar rodando.\n\n'
  # Um montador só nosso, apagado no fim: libera o espaço sem mexer no que outros projetos guardaram no Docker.
  montador=${BOONGO_MONTADOR:-} nosso=''
  tinha_motor=''; if mudo image inspect moby/buildkit:buildx-stable-1; then tinha_motor=1; fi
  if [ -z "$montador" ]; then
    nosso=1 montador="$BOONGO_NOME-montagem"
    mudo buildx rm --force "$montador"
    trap 'limpar_montador; exit 130' INT TERM
    mudo buildx create --name "$montador" --driver docker-container || sair 'O Docker não conseguiu preparar a montagem.'
  fi
  docker buildx build --builder "$montador" --load --provenance=false -t "$(imagem)" -f "$(codigo)/instalar/Dockerfile" "$(codigo)" </dev/null
  certo=$?
  limpar_montador
  trap - INT TERM
  return $certo
}
limpar_montador() {
  [ -n "$nosso" ] || return 0
  mudo buildx rm --force "$montador"
  [ -n "$tinha_motor" ] || mudo image rm moby/buildkit:buildx-stable-1
}
montar_claude() {
  # O montador do próprio Docker, com o nome do contexto em uso, enxerga a imagem do app, que só existe neste computador.
  docker buildx build --builder "$(saida context show)" --provenance=false --build-arg ORIGEM=imagem --build-arg "APP=$(imagem)" --build-arg REGRAS=claude-regras-livre.json \
    --build-arg CONTA=qualquer -t "$(imagem_claude)" -f "$(codigo)/rust/Dockerfile.claude" "$(codigo)/rust" </dev/null
}

# ---------- escolhas da primeira instalação ----------
# No Linux, o app roda com o número da pessoa, para as cópias nascerem dela. No Docker Desktop, isso já é resolvido por ele.
usuario_padrao() {
  case "$(uname -s) $(saida info --format '{{.OperatingSystem}} {{.SecurityOptions}}')" in
    Darwin*|*'Docker Desktop'*) echo 65532:65532 ;;
    *rootless*) echo 0:0 ;;
    *) if [ "$(id -u)" -eq 0 ]; then echo 65532:65532; else echo "$(id -u):$(id -g)"; fi ;;
  esac
}
copias_padrao() {
  d=$(xdg-user-dir DOCUMENTS 2>/dev/null) || d=''
  if [ -z "$d" ] || [ ! -d "$d" ]; then d="$HOME/Documents"; fi
  [ -d "$d" ] || d=$HOME
  echo "${d%/}/BoongoMoney-copias"
}

# ---------- pedidos ----------
instalar() {
  ler_config
  nova=$(basename "$(dirname "$aqui")")
  antes=''
  if [ -f "$config" ]; then antes=$(sed -n 's/^BOONGO_VERSAO=//p' "$config"); fi
  [ "$antes" != "$nova" ] || antes=''
  exigir_docker
  export BOONGO_VERSAO="$nova" BOONGO_NOME="${BOONGO_NOME:-boongomoney}" BOONGO_PORTA="${BOONGO_PORTA:-4180}"
  export BOONGO_USUARIO="${BOONGO_USUARIO:-$(usuario_padrao)}" BOONGO_COPIAS="${BOONGO_COPIAS:-$(copias_padrao)}"
  exigir_nome_livre
  exigir_porta_livre
  montar || sair 'A montagem não terminou. Confira a internet, o espaço em disco e a memória, e rode de novo. O que já funcionava continua como estava.'
  if [ -n "$antes" ] && mudo image inspect "$(imagem_claude "$antes")" && ! mudo image inspect "$(imagem_claude)"; then
    montar_claude || echo 'A leitura com o Claude não foi atualizada. Depois, rode: boongo claude' >&2
  fi
  mkdir -p "$BOONGO_COPIAS" || sair "Não consegui criar a pasta $BOONGO_COPIAS."
  # Instalado pelo administrador do Linux, o app continua sendo um usuário comum.
  if [ "$(id -u)" -eq 0 ] && [ "$BOONGO_USUARIO" = 65532:65532 ] && [ "$(uname -s)" = Linux ]; then chown 65532:65532 "$BOONGO_COPIAS"; fi
  for k in BOONGO_NOME BOONGO_PORTA BOONGO_USUARIO BOONGO_COPIAS BOONGO_VERSAO; do eval "gravar $k \"\$$k\""; done
  if ! subir; then
    compor logs --tail 20 app
    [ -n "$antes" ] || sair 'O BoongoMoney foi montado, mas não ligou. As linhas acima dizem por quê.'
    printf '\nA versão %s não ligou. Voltando para a %s.\n' "$nova" "$antes" >&2
    gravar BOONGO_VERSAO "$antes"
    if subir; then sair "A versão $antes está no ar de novo, com os seus dados."; fi
    sair "A versão $antes também não ligou. Seus cofres continuam guardados no Docker e em $BOONGO_COPIAS."
  fi
  # Outro arquivo no lugar, e não por cima: o "boongo atualizar" que chamou este ainda está sendo lido.
  cp "$aqui/comandos.sh" "$pasta/boongo.novo" && chmod 755 "$pasta/boongo.novo" && mv "$pasta/boongo.novo" "$pasta/boongo"
  if [ -n "$antes" ]; then gravar BOONGO_ANTERIOR "$antes"; fi
  # Fica só a versão de agora e a anterior.
  for d in "$pasta"/versoes/*/; do
    v=$(basename "$d")
    if [ "$v" = "$nova" ] || [ "$v" = "${BOONGO_ANTERIOR:-}" ]; then continue; fi
    mudo image rm "$(imagem "$v")"; mudo image rm "$(imagem_claude "$v")"
    rm -rf "$d"
  done
  printf '\nPronto: BoongoMoney %s em %s\n' "$nova" "$(endereco)"
  printf 'Use sempre esse endereço, com "localhost".\nComandos: %s ajuda\nCópias dos cofres, cifradas: %s\n' "$pasta/boongo" "$BOONGO_COPIAS"
  echo 'Guarde a senha e as 12 palavras do cofre: sem elas, ninguém recupera os dados.'
  if [ -z "${BOONGO_SEM_NAVEGADOR:-}" ]; then
    case $(uname -s) in Darwin) open "$(endereco)" ;; *) xdg-open "$(endereco)" ;; esac >/dev/null 2>&1 || true
  fi
}
ligar() {
  exigir_docker; exigir_nome_livre; exigir_porta_livre
  subir || sair 'Não ligou. Veja o que falta com: boongo conferir'
  printf '\nBoongoMoney no ar em %s\n' "$(endereco)"
}
item() { # nome, resultado (0 é certo), ajuda
  if [ "$2" -eq 0 ]; then echo "ok     $1"; else falhas=$((falhas + 1)); printf 'FALHA  %s\n       %s\n' "$1" "$3"; fi
}
conferir() {
  exigir_docker
  falhas=0
  app=$(do_projeto app)
  mudo image inspect "$(imagem)"; item "versão $BOONGO_VERSAO montada" $? 'Rode o instalador de novo.'
  [ -n "$app" ]; item 'app ligado' $? 'Rode: boongo ligar'
  if [ -n "$app" ]; then
    [ "$(saida inspect "$app" --format '{{.State.Health.Status}}')" = healthy ]; item 'app saudável' $? 'Espere um minuto e confira de novo.'
    responde; item "$(endereco) responde" $? 'Confira se outro programa usa essa porta.'
    portas=$(saida port "$app")
    printf '%s' "$portas" | grep -q '127\.0\.0\.1:[0-9]*$' && ! printf '%s' "$portas" | grep -q '0\.0\.0\.0\|\[::\]'
    item 'só este computador alcança' $? 'A porta foi aberta para a rede. Rode o instalador de novo.'
    mudo exec "$app" /servidor pastas; item 'cofres e cópias podem ser gravados' $? "Confira a pasta $BOONGO_COPIAS"
  fi
  if mudo image inspect "$(imagem_claude)"; then [ -n "$(do_projeto claude)" ]; item 'leitura com o Claude ligada' $? 'Rode: boongo claude'; fi
  if [ -n "${BOONGO_CELULAR:-}" ]; then
    [ "$(saida inspect "$(do_projeto tunel)" --format '{{.State.Health.Status}}')" = healthy ]; item 'túnel do celular conectado' $? 'Confira a internet e rode: boongo ligar'
    compor run --rm --no-deps -T celular conferir </dev/null; item "$BOONGO_CELULAR pede login" $? 'Se o aviso acima falar em login, rode: boongo celular desligar'
  fi
  [ "$falhas" -eq 0 ] || sair "$falhas item(ns) com problema."
  printf '\nTudo certo.\n'
}
atualizar() {
  exigir_docker
  repo=$(cat "$(codigo)/instalar/repositorio.txt")
  url=https://github.com/$repo/releases/latest/download/instalar.sh
  [ -z "${BOONGO_ORIGEM:-}" ] || url=$BOONGO_ORIGEM/instalar.sh
  texto=$(baixar "$url") || sair 'Não consegui ver se há versão nova. Confira a internet. Nada foi mudado.'
  nova=$(printf '%s\n' "$texto" | sed -n "s/.*versao='\([0-9A-Za-z.+-]*\)'.*/\1/p" | head -n 1)
  [ -n "$nova" ] || sair 'A resposta não parece o instalador do BoongoMoney. Nada foi mudado.'
  if [ "$nova" = "$BOONGO_VERSAO" ]; then echo "Você já está na versão mais nova, $nova."; return 0; fi
  export BOONGO_PASTA="$pasta" BOONGO_SEM_NAVEGADOR=1
  exec sh -c "$texto"
}
claude_sem_conta() { mudo volume inspect "${BOONGO_NOME}_login" || mudo image rm "$(imagem_claude)"; }
ler_chave() {
  if [ -t 0 ]; then
    printf 'Cole a chave (ela não aparece na tela): ' >&2
    trap 'stty echo; exit 130' INT TERM
    stty -echo; IFS= read -r chave; stty echo
    trap - INT TERM
    echo >&2
  else IFS= read -r chave || :; fi
}
claude() {
  exigir_docker
  modo=$1
  if [ "$modo" = sair ]; then
    compor rm --stop --force claude
    mudo volume rm "${BOONGO_NOME}_login"
    for d in "$pasta"/versoes/*/; do mudo image rm "$(imagem_claude "$(basename "$d")")"; done
    echo 'Leitura com o Claude desligada. O login ou a chave foi apagado deste computador.'
    return 0
  fi
  if [ "$modo" != chave ] && [ "$modo" != entrar ]; then
    printf 'A leitura com o Claude usa a sua própria conta. O texto da fatura, mascarado, vai para a Anthropic quando você pede.\n\n'
    printf '  1  Chave de API (console.anthropic.com), cobrada por uso\n  2  Entrar na sua conta pelo navegador\n'
    [ -t 0 ] || sair 'Diga qual: boongo claude chave, ou boongo claude entrar' 2
    perguntar 'Qual?'
    case $resposta in 1) modo=chave ;; 2) modo=entrar ;; *) sair 'Nada foi mudado.' ;; esac
  fi
  montar_claude || sair 'Não consegui preparar a leitura com o Claude. Confira a internet e rode de novo.'
  if [ "$modo" = chave ]; then
    ler_chave
    case $chave in sk-ant-?*) ;; *) claude_sem_conta; sair 'Isso não parece uma chave da Anthropic, que começa com "sk-ant-". Nada foi guardado.' ;; esac
    # Pela entrada do comando: assim a chave não aparece na lista de programas nem no histórico.
    printf '%s\n' "$chave" | compor run --rm --no-deps -T --entrypoint sh claude -c 'umask 077; cat > /claude/chave'
  else
    compor run --rm --no-deps --entrypoint rm claude -f /claude/chave && compor run --rm --no-deps --entrypoint claude claude auth login
  fi || { claude_sem_conta; sair 'A conta não foi ligada. Rode de novo: boongo claude'; }
  subir || sair 'A conta foi guardada, mas a leitura não ligou. Rode: boongo conferir'
  printf '\nLeitura com o Claude ligada. Ela aparece no app quando uma fatura não for reconhecida. Para desligar: boongo claude sair\n'
}
# Conversa com a Cloudflare em um contêiner à parte (instalar/celular.mjs). O token, quando é preciso, a pessoa digita lá.
ferramenta_celular() { if [ -t 0 ]; then compor run --rm --no-deps celular "$@"; else compor run --rm --no-deps -T celular "$@"; fi; }
fechar_celular() { compor --profile celular rm --stop --force tunel; gravar BOONGO_CELULAR ''; }
celular() {
  exigir_docker
  case $1 in
    conferir) compor run --rm --no-deps -T celular conferir </dev/null; return ;;
    desligar) fechar_celular; subir; echo 'Acesso pelo celular desligado. O endereço continua protegido na sua Cloudflare, sem levar a lugar nenhum. Para ligar de novo: boongo celular'; return 0 ;;
    remover)
      fechar_celular
      ferramenta_celular remover || sair 'O túnel está fechado, mas nem tudo foi apagado da Cloudflare. Rode de novo: boongo celular remover'
      mudo volume rm "${BOONGO_NOME}_tunel"; subir
      return 0 ;;
  esac
  ferramenta_celular ligar ${1:+"$1"} ${2:+"$2"} 
  case $? in 0) ;; 3) fechar_celular; subir; sair 'O túnel está fechado.' ;; *) sair 'Nada mudou neste computador.' ;; esac
  gravar BOONGO_CELULAR "$(compor run --rm --no-deps -T celular endereco </dev/null 2>/dev/null)"
  subir || sair 'O app não ligou com o endereço novo. Rode: boongo conferir'
  # Com o túnel no ar, confere outra vez de fora. Sem o login certo, fecha na hora.
  compor run --rm --no-deps -T celular conferir </dev/null
  if [ $? -eq 3 ]; then fechar_celular; subir; sair 'O endereço não mostrou o login esperado, e o túnel foi fechado.'; fi
  [ -z "$sem_tunel" ] || sair 'Está tudo criado, mas o túnel ainda não conectou. Se a internet estiver boa, a rede pode bloquear a porta 7844. Confira com: boongo conferir'
  printf '\nPronto. No celular, abra https://%s, entre com o código que chega no e-mail e depois com a senha do cofre.\n' "$BOONGO_CELULAR"
  echo 'Se não abrir no Wi-Fi de casa, use a rede do celular ou espere meia hora: o roteador demora a conhecer um endereço novo.'
}
pasta_de_downloads() {
  d=$(xdg-user-dir DOWNLOAD 2>/dev/null)
  if [ -z "$d" ] || [ "$d" = "$HOME" ] || [ "$d" = "$HOME/" ]; then d=$HOME/Downloads; fi
  printf '%s' "$d"
}
pasta_de_salvar() { printf '%s/BoongoMoney - cofres %s' "${1:-${BOONGO_SALVAR:-$(pasta_de_downloads)}}" "$(date '+%Y-%m-%d %Hh%M')"; }
# Um arquivo por cofre, com a versão mais nova. Devolve 0 se salvou, 4 se não há cofre e 1 se falhou.
salvar_em() {
  mkdir -p "$1" && destino=$(CDPATH="" cd -- "$1" && pwd) || return 1
  compor run --rm --no-deps -T -v "$destino:/salvar" app salvar "$(date +%z)" </dev/null >/dev/null 2>&1
  r=$?
  # Confere do lado de fora: o arquivo precisa estar no computador, e não só no Docker.
  if [ $r -eq 0 ]; then
    set -- "$destino"/*.bgm
    [ -s "$1" ] || return 1
    printf '\nSalvo e conferido em:\n  %s\n' "$destino"
    for f in "$@"; do printf '    %s\n' "${f##*/}"; done
    printf 'Guarde também fora deste computador. Para abrir, instale o BoongoMoney, use "Abrir um arquivo .bgm" e digite a senha ou as 12 palavras.\n\n'
    return 0
  fi
  rmdir "$destino" 2>/dev/null
  [ $r -eq 4 ] && return 4
  return 1
}
salvar() {
  exigir_docker
  salvar_em "$(pasta_de_salvar "$1")"
  case $? in 0) ;; 4) sair 'Ainda não há cofre neste computador.' ;; *) sair 'Não deu para salvar todos os cofres. Confira o espaço e a permissão da pasta, ou escolha outra: boongo salvar <pasta>' ;; esac
}
desinstalar() {
  exigir_docker
  printf 'Isto tira o BoongoMoney deste computador. As cópias ficam em %s.\n\n' "$BOONGO_COPIAS"
  if mudo volume inspect "${BOONGO_NOME}_tunel"; then printf 'O endereço do celular continua na sua Cloudflare. Para apagar de lá, pare aqui e rode antes: boongo celular remover\n\n'; fi
  volumes=''
  if [ "$1" != sim ]; then
    [ -t 0 ] || sair 'Para salvar os cofres antes: boongo salvar. Para confirmar a remoção: boongo desinstalar sim' 2
    salvo='Você não salvou os cofres agora. '
    onde=$(pasta_de_salvar '')
    echo 'ANTES DE REMOVER, SALVE OS SEUS COFRES. O arquivo salvo traz os dados de volta em qualquer computador, com a senha ou as 12 palavras.'
    [ -z "${BOONGO_CELULAR:-}" ] || echo 'O que o celular ainda não enviou não entra: abra o app nele e espere sincronizar antes de responder.'
    perguntar "Salvar agora em $onde? (S/n)"
    case $resposta in
      [nN]*) ;;
      *)
        salvar_em "$onde"
        case $? in
          0) salvo='' ;;
          4) salvo=''; printf '\nNão há cofre guardado neste computador.\n\n' ;;
          *) sair 'Não deu para salvar todos os cofres, e nada foi removido. Tente outra pasta: boongo salvar <pasta>. Para remover sem salvar, rode de novo e responda n.' ;;
        esac ;;
    esac
    perguntar 'Remover o BoongoMoney agora? (s/N)'
    case $resposta in [sS]*) ;; *) sair 'Nada foi removido.' ;; esac
    perguntar "${salvo}Para apagar também os cofres guardados no Docker, digite \"apagar\". Para manter, só Enter:"
    [ "$resposta" != apagar ] || volumes=--volumes
  fi
  # shellcheck disable=SC2086
  compor --profile '*' down --remove-orphans $volumes || sair 'O Docker não conseguiu desligar o app. Nada foi apagado.'
  for d in "$pasta"/versoes/*/; do v=$(basename "$d"); mudo image rm "$(imagem "$v")"; mudo image rm "$(imagem_claude "$v")"; done
  rm -rf "$pasta/versoes" "$pasta/boongo" "$config"
  rmdir "$pasta" 2>/dev/null
  if [ -n "$volumes" ]; then echo "BoongoMoney e cofres removidos. As cópias continuam em $BOONGO_COPIAS."
  else echo "BoongoMoney removido. Se instalar de novo, os cofres voltam. As cópias estão em $BOONGO_COPIAS."; fi
}
ajuda() {
  cat <<FIM
BoongoMoney
  boongo ligar          liga em $(endereco) (também liga junto com o Docker)
  boongo desligar       desliga; os dados ficam
  boongo conferir       diz se está tudo certo
  boongo atualizar      monta a versão nova; se ela não ligar, volta para a atual
  boongo claude         opcional: lê faturas desconhecidas com a sua conta do Claude ("claude sair" desliga)
  boongo celular        opcional: abre também no celular, pela sua conta Cloudflare ("celular desligar" fecha, "celular remover" apaga)
  boongo salvar         salva um arquivo de cada cofre em Downloads, ou em outra pasta: boongo salvar <pasta>
  boongo desinstalar    oferece salvar os cofres e tira o app; eles só são apagados se você pedir
Porta e pasta das cópias ficam em $config
FIM
}

principal() {
  pedido=${1:-ajuda} opcao=${2:-}
  if [ -n "$instalando" ]; then
    [ "$pedido" = instalar ] || sair "Use os comandos em $pasta"
    instalar
    exit 0
  fi
  ler_config
  [ -n "${BOONGO_VERSAO:-}" ] && [ -f "$config" ] || sair 'O BoongoMoney não está instalado nesta pasta.'
  case $pedido in
    ligar) ligar ;;
    desligar) exigir_docker; compor --profile '*' down || sair 'O Docker não conseguiu desligar o app.'; echo 'Desligado. Os dados ficam guardados.' ;;
    conferir) conferir ;;
    atualizar) atualizar ;;
    claude) claude "$opcao" ;;
    celular) celular "$opcao" "${3:-}" ;;
    salvar) salvar "$opcao" ;;
    desinstalar) desinstalar "$opcao" ;;
    ajuda) ajuda ;;
    *) ajuda; exit 2 ;;
  esac
}
principal "$@"
exit $?
