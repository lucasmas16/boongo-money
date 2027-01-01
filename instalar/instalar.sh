#!/bin/sh
# BoongoMoney: baixa o código desta versão, confere a soma e monta tudo neste computador. O resto fica em comandos.sh.
set -eu
principal() {
  versao='__VERSAO__' soma='__SOMA__'
  origem=${BOONGO_ORIGEM:-https://github.com/__REPO__/releases/download/v$versao}
  pasta=${BOONGO_PASTA:-$HOME/BoongoMoney}
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  echo "Baixando o BoongoMoney $versao..."
  if command -v curl >/dev/null 2>&1; then curl -fsSL "$origem/boongomoney-$versao.tar.gz" -o "$tmp/pacote.tar.gz"
  else wget -q "$origem/boongomoney-$versao.tar.gz" -O "$tmp/pacote.tar.gz"; fi
  if command -v sha256sum >/dev/null 2>&1; then achada=$(sha256sum "$tmp/pacote.tar.gz"); else achada=$(shasum -a 256 "$tmp/pacote.tar.gz"); fi
  if [ "${achada%% *}" != "$soma" ]; then
    echo 'O arquivo baixado chegou diferente do publicado. Nada foi instalado. Tente de novo.' >&2
    exit 1
  fi
  mkdir "$tmp/novo"
  tar -xzf "$tmp/pacote.tar.gz" -C "$tmp/novo"
  destino="$pasta/versoes/$versao"
  mkdir -p "$pasta/versoes"
  rm -rf "$destino"
  cp -R "$tmp/novo" "$destino"
  rm -rf "$tmp"
  trap - EXIT
  # Com "curl | sh", a entrada é o próprio script; as perguntas precisam vir do teclado.
  if [ ! -t 0 ] && (: </dev/tty) 2>/dev/null; then exec sh "$destino/instalar/comandos.sh" instalar </dev/tty; fi
  exec sh "$destino/instalar/comandos.sh" instalar </dev/null
}
principal
