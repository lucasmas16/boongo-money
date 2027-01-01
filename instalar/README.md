# Instalador

Monta o BoongoMoney do zero no computador de quem instala. A pessoa só precisa do Docker: nenhuma imagem pronta é publicada nem baixada, além das oficiais de base.

## O que a pessoa vê

Um comando baixa o pacote do código, confere a soma, monta a imagem, liga e abre `http://localhost:4180`. Rodar de novo com uma versão nova atualiza; se ela não ligar, a anterior volta.

| Comando | O que faz |
|---|---|
| `boongo ligar`, `boongo desligar` | Liga e desliga. Os dados ficam. |
| `boongo conferir` | Diz se está tudo certo. Sai com 0 só se estiver. |
| `boongo atualizar` | Monta a versão nova, se houver. |
| `boongo claude` | Opcional: liga a leitura de faturas com a conta da própria pessoa, por chave de API ou login. `claude sair` apaga. |
| `boongo celular <endereço>` | Opcional: abre o app no celular pela conta Cloudflare da própria pessoa. `celular conferir`, `desligar` e `remover` fazem o resto. |
| `boongo salvar [pasta]` | Salva a versão mais nova de cada cofre em uma pasta nova dentro de Downloads, ou da pasta informada. |
| `boongo desinstalar` | Oferece salvar os cofres e tira o app. Se salvar falhar, nada é removido. Mantém os cofres do Docker, a menos que a pessoa digite "apagar", e sempre mantém as cópias. `desinstalar sim` não pergunta, não salva e mantém tudo. |

Tudo fica em `~/BoongoMoney`: `boongo`, `.env` (porta, pasta das cópias e versão) e `versoes/`, com a atual e a anterior. Os cofres ficam no volume `boongomoney_dados` do Docker.

Para mudar algo na primeira instalação, defina antes `BOONGO_PASTA`, `BOONGO_PORTA` ou `BOONGO_COPIAS`. `BOONGO_SALVAR` troca a pasta Downloads em `salvar` e `desinstalar`.

## Arquivos

- `instalar.ps1` e `instalar.sh`: só baixam, conferem e abrem o pacote.
- `comandos.ps1` e `comandos.sh`: todo o resto. Os dois fazem o mesmo; ao mudar um, mude o outro.
- `celular.mjs`: conversa com a Cloudflare. Roda em um contêiner que abre, faz e sai. `celular.test.mjs` o testa com uma Cloudflare de mentira e entra em `npm test`.
- `Dockerfile`: a montagem. `Dockerfile.dockerignore` lista o que pode entrar nela.
- `compose.yml`: o que muda de `rust/compose.yml`.
- `leitores/`: as poucas dependências de JavaScript que a montagem usa.
- `empacotar.mjs`: gera o que vai para a página da versão.
- `testar.mjs`: instala, usa, atualiza, volta de uma versão quebrada e desinstala de verdade, com um cofre inventado.

## O acesso pelo celular

`boongo celular dinheiro.exemplo.com` faz, nesta ordem:

1. Pede um token da Cloudflare, usa e esquece. O link que ele mostra já traz as permissões.
2. Para se o endereço ou um aplicativo no Access já existir. Nada da pessoa é trocado.
3. Cria o login por código no e-mail, se faltar, e a proteção, que libera só o e-mail informado.
4. Cria o túnel e o endereço, com o túnel ainda desligado.
5. Abre o endereço de fora e compara a equipe e o código do aplicativo. Só então liga, e confere outra vez. Sem o login certo, fecha.

Se falhar no meio, desfaz só o que criou. Cada código criado fica anotado no volume `boongomoney_tunel`, e é por ele que `remover` sabe o que apagar. O volume também guarda a credencial, que só serve para este túnel. O túnel recusa sozinho qualquer pedido sem o login, mesmo que a proteção suma do painel.

O endereço precisa estar um nível abaixo do domínio, porque o certificado grátis da Cloudflare só cobre esse.

## Gerar o pacote

```sh
node instalar/empacotar.mjs dono/boongo-money   # sai em release/instalador
```

## Testar

```sh
node instalar/testar.mjs            # monta do zero
node instalar/testar.mjs <imagem>   # aproveita uma imagem pronta e testa só os comandos
```

Usa nome, porta e pastas próprios e apaga tudo no fim. O GitHub roda o primeiro em Linux x64 e ARM quando a montagem muda (`.github/workflows/instalador.yml`). No Windows, rode no computador: as máquinas do GitHub não têm Docker com Linux.

## Experimentar sem publicar

Sirva a pasta gerada em um endereço local e use outro nome, porta e pastas, para não tocar em um BoongoMoney já instalado:

```powershell
$env:BOONGO_ORIGEM = 'http://localhost:4199'
$env:BOONGO_NOME = 'boongo-teste'; $env:BOONGO_PORTA = '4190'
$env:BOONGO_PASTA = "$env:TEMP\boongo-teste"; $env:BOONGO_COPIAS = "$env:TEMP\boongo-teste-copias"
irm http://localhost:4199/instalar.ps1 | iex
```

`BOONGO_VERSAO_TESTE` muda a versão em `empacotar.mjs`. `BOONGO_MONTADOR` aproveita um montador do Docker já criado, para não recompilar tudo a cada teste.

O instalador recusa um nome que já esteja em uso por outra pasta.
