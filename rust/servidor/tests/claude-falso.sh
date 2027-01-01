#!/bin/sh
# Faz o papel do Claude Code nos testes: não usa a internet nem conta. Confere como foi chamado e devolve uma leitura pronta.
if [ "$1 $2" = "auth status" ]; then
  [ -e /claude/entrou ] && echo '{"loggedIn":true,"authMethod":"claude.ai"}' && exit 0
  echo '{"loggedIn":false,"authMethod":"none"}'; exit 1
fi
[ "$1 $2" = "auth login" ] && touch /claude/entrou && exit 0
[ "$1 $2" = "auth logout" ] && rm -f /claude/entrou && exit 0
texto=$(cat)
printf '%s' "$texto" > /claude/recebido.txt
printf '%s\n' "$@" > /claude/pedido.txt
env > /claude/ambiente.txt
[ -e /claude/sem-cota ] && echo '{"is_error":true,"subtype":"success","result":"You have hit your session limit"}' && exit 1
printf '{"is_error":false,"subtype":"success","result":"","structured_output":%s}' "$(cat /claude/resposta.json)"
