# Instalar o BoongoMoney com um agente de IA

Este guia é para o agente que vai instalar o BoongoMoney no computador de uma pessoa. Siga na ordem. Cada passo diz o que rodar, o que esperar e o que fazer se falhar.

O BoongoMoney é um app de finanças que roda no Docker do próprio computador. O instalador baixa o código, confere a soma do pacote e monta o app ali. Os dados ficam em um **cofre**: um arquivo cifrado que só abre com a senha da pessoa ou com a frase de 12 palavras que o app mostra ao criá-lo.

## Regras

- **Nunca peça nem aceite no chat** a senha do cofre, a frase de 12 palavras, o token da Cloudflare, uma chave de API ou códigos que chegam por e-mail. A pessoa digita direto no app, no terminal dela ou no painel. Se ela colar um desses no chat, avise que precisa ser trocado.
- Nunca abra portas no roteador, troque `127.0.0.1` por `0.0.0.0` nem desligue a proteção do Access.
- Nunca rode `docker compose down -v`, nem apague volumes do Docker ou a pasta das cópias.
- Se o instalador disser que já existe um BoongoMoney, pare e conte à pessoa. Não desligue nem remova o outro.
- Pergunte antes de instalar programas, aceitar termos, trocar a porta ou ligar as partes B e C.
- Explique cada passo em palavras simples. Quem usa não precisa saber o que é Docker, volume ou `.env`.
- A parte A está pronta quando `boongo conferir` sair com código 0. O cofre é com a pessoa, na hora em que ela quiser.

## Parte A: instalar

### 1. Conferir o Docker e o espaço

```sh
docker info
docker compose version
docker buildx version
```

É preciso o Docker 25, o Compose 2.24 e o Buildx, ou versões mais novas. O Docker Desktop atual já traz os três. Confira também se há 10 GB livres no disco: a montagem usa cerca de 6 GB por alguns minutos e depois devolve quase tudo.

| O que aconteceu | O que fazer |
|---|---|
| Tudo respondeu | Siga. |
| O comando `docker` não existe | Explique que falta o Docker e pergunte se pode instalar. Windows: `winget install --exact --id Docker.DockerDesktop`. Mac: <https://docs.docker.com/desktop/setup/install/mac-install/>. Linux: <https://docs.docker.com/engine/install/>. No Docker Desktop, a pessoa abre o programa e decide sobre os termos. |
| Não conecta, no Windows ou no Mac | Peça para abrir o Docker Desktop e esperar ele ligar. |
| Não conecta, no Linux | O serviço pode estar parado: `sudo systemctl start docker`, com o sim da pessoa. |
| `permission denied`, no Linux | O usuário não pode usar o Docker. Mostre <https://docs.docker.com/engine/install/linux-postinstall/>. Isso dá a ele poder de administrador, então pergunte antes. Depois, é preciso entrar de novo na sessão. |
| Falta o Compose ou o Buildx, no Linux | Instalar `docker-compose-plugin` e `docker-buildx-plugin`, com o sim da pessoa. |

Se o `docker info` mostrar um aviso de segurança, conte à pessoa, mas não mude a configuração.

### 2. Rodar o instalador

Avise que a primeira vez leva de 5 a 20 minutos, ou mais em computador modesto, e que o navegador abre sozinho no fim. Rode com limite de tempo de pelo menos 60 minutos, ou em segundo plano, e não interrompa.

Windows, no PowerShell:

```powershell
irm https://github.com/lucasmas16/boongo-money/releases/latest/download/instalar.ps1 | iex
```

Mac e Linux:

```sh
curl -fsSL https://github.com/lucasmas16/boongo-money/releases/latest/download/instalar.sh | sh
```

Se quiser, baixe e leia o arquivo antes de executar. A montagem mostra centenas de linhas em inglês, e isso é normal. Só o final importa: `Pronto: BoongoMoney <versão> em http://localhost:4180`. Se falhar, a última mensagem em português diz o motivo. Rodar de novo é seguro.

### 3. Conferir

| Sistema | Comando |
|---|---|
| Windows | `& "$HOME\BoongoMoney\boongo.cmd" conferir` |
| Mac e Linux | `~/BoongoMoney/boongo conferir` |

Todas as linhas devem começar com `ok`. Uma linha `FALHA` diz o que fazer.

Neste guia, `boongo` é uma abreviação desse caminho. O comando curto **não existe** no computador: ao passar um comando para a pessoa, escreva sempre o caminho completo do sistema dela.

### 4. A pessoa cria o cofre

Peça que ela:

1. Abra `http://localhost:4180` no navegador deste computador. Com `127.0.0.1`, o app recusa de propósito, e a página aparece vazia.
2. Crie o cofre, com uma senha que não use em outro lugar.
3. Anote as 12 palavras em papel ou em um gerenciador de senhas. **Sem a senha e sem as palavras, ninguém recupera os dados.**

Não faça isso por ela e não leia a tela nessa hora. Se ela preferir fazer depois, tudo bem: deixe estas instruções na mensagem final.

## Parte B: usar no celular (opcional)

Conte o que é preciso **antes** de perguntar se a pessoa quer:

- **Um domínio próprio**, como `exemplo.com`, já ativo na conta dela na Cloudflare. Domínios são pagos por ano. Sem um, esta parte não funciona, e o app continua normal no computador.
- **Uma forma de pagamento na Cloudflare**, pedida no primeiro uso do Zero Trust. O plano usado é o grátis.
- **O computador ligado** para sincronizar. Sem ele, o celular continua funcionando e envia depois.

O celular chega ao computador por um túnel da Cloudflare, na conta dela, com login por código no e-mail. Se ela quiser, combine:

- O endereço, com um só nome antes do domínio. Por exemplo: `dinheiro.exemplo.com`.
- O e-mail que vai poder entrar.

### 1. Ativar o Zero Trust

Só se ela nunca usou. Em <https://one.dash.cloudflare.com>, ela escolhe um nome de equipe e o plano Free.

### 2. Rodar o comando no terminal dela

Não rode no seu, porque ele pede um token. Um token é uma senha temporária que deixa o comando mexer na Cloudflare por ela. Passe a linha pronta, já com o endereço escolhido:

Windows, no PowerShell (menu Iniciar, digitar "PowerShell"):

```powershell
& "$HOME\BoongoMoney\boongo.cmd" celular dinheiro.exemplo.com
```

Mac e Linux, no Terminal:

```sh
~/BoongoMoney/boongo celular dinheiro.exemplo.com
```

### 3. Criar o token

O comando mostra um link. Ela abre, confere a página da Cloudflare e cria o token:

1. **Permissões:** já vêm marcadas. São cinco, e **Edit** marcado sem **Read** está certo.

   | Onde | Permissão | Nível |
   |---|---|---|
   | Account Policy, em "Cloudflare One / Zero Trust" | Access: Apps and Policies | Edit |
   | | Access: Organizations, Identity Providers, and Groups | Edit |
   | | Cloudflare Tunnel | Edit |
   | Zone Policy, em "DNS & Zones" | Zone | Read |
   | | DNS | Edit |

2. **Onde vale:** no Zone Policy, só o domínio dela. "All accounts" diz em que contas o token vale, e não o que ele pode fazer.
3. **Validade:** início hoje ou vazio, e fim amanhã. Com o início amanhã, o token é recusado até lá.
4. **Copiar e colar:** só o valor em **Your API Token**, sem o comando de teste logo abaixo. No terminal, ele não aparece ao ser colado, e isso é normal. Ele não fica guardado.

O comando cria a proteção antes do endereço, confere de fora se o login aparece e só então liga. Se a criação falhar no meio, ele tenta desfazer o que criou e avisa se sobrar algo.

### 4. Apagar o token

Quando o comando terminar, ela apaga o token em <https://dash.cloudflare.com/profile/api-tokens>.

### 5. Conferir

Rode `boongo conferir` e espere `ok` em "túnel do celular conectado" e em "pede login". Depois, no celular, a pessoa:

1. Abre o endereço e entra com o código que chega no e-mail.
2. Entra com a senha do cofre.
3. Instala como aplicativo. No iPhone, pelo Safari: **Compartilhar > Adicionar à Tela de Início**. No Android, pelo Chrome: menu **⋮ > Instalar app** ou **Adicionar à tela inicial**. O iPhone precisa do iOS 26 ou mais novo.

### Desfazer

| Comando | O que faz |
|---|---|
| `boongo celular desligar` | Fecha o acesso. O endereço continua criado, sem levar a lugar nenhum. Para ligar de novo: `boongo celular`. |
| `boongo celular remover` | Apaga o endereço, o túnel e a proteção da Cloudflare. Pede um token novo, criado do mesmo jeito. Se avisar que sobrou algo, rodar de novo. |

## Parte C: ler faturas com o Claude (opcional)

O app já lê sozinho as faturas de vários bancos, sem enviar nada. Esta parte só serve para as que ele não reconhece. Conte isto à pessoa e pergunte se ela quer:

- **O que é enviado:** o texto da fatura, para a Anthropic, só quando ela tocar em "Ler com o Claude". O app mostra antes exatamente o que vai.
- **O que é escondido:** CPF e CNPJ, número do cartão, e-mail, telefone, endereço e o nome do cofre. Lojas, datas e valores vão. A máscara procura formatos conhecidos, então algum dado pode escapar.
- **A conta é dela**, e há duas formas: uma chave de API, cobrada por uso, ou entrar na conta do Claude pelo navegador.

Ela roda no terminal dela, porque o comando pede a chave ou o login:

| Sistema | Comando |
|---|---|
| Windows | `& "$HOME\BoongoMoney\boongo.cmd" claude` |
| Mac e Linux | `~/BoongoMoney/boongo claude` |

Depois, `boongo conferir` ganha a linha "leitura com o Claude ligada". Para desligar e apagar a chave ou o login: `boongo claude sair`.

## Problemas comuns

| O que aparece | O que fazer |
|---|---|
| A montagem não terminou | Conferir internet, 10 GB livres e memória do Docker (4 GB ou mais). Rodar o instalador de novo. |
| `localhost:4180` já está em uso | Pare e conte à pessoa. Se ela concordar em usar outro número, veja [Trocar a porta](#trocar-a-porta). |
| A página não abre depois de reiniciar o computador | O app volta junto com o Docker. Abrir o Docker Desktop, ou ligar nele a opção de iniciar com o computador. No Linux: `sudo systemctl enable --now docker`. |
| O endereço do celular não abre no Wi-Fi de casa | Usar a rede do celular ou esperar meia hora. O roteador demora a conhecer um endereço novo. |
| O túnel não conecta | A rede pode bloquear a porta de saída 7844. Testar em outra rede. |
| A Cloudflare recusou o token | A mensagem diz o motivo, e dá para colar de novo ali mesmo. O mais comum é a data de início estar no futuro: corrigir em **Edit**, no painel, e colar o mesmo token. |
| O código não chega no e-mail | Conferir o e-mail informado e o spam. A Cloudflare diz que enviou mesmo quando o e-mail não está liberado. |
| O celular não sincroniza | O computador pode estar desligado. O app continua funcionando no celular e envia depois. |

### Trocar a porta

Antes de instalar, defina o número e rode o instalador **na mesma janela**.

Windows:

```powershell
$env:BOONGO_PORTA = '4181'
irm https://github.com/lucasmas16/boongo-money/releases/latest/download/instalar.ps1 | iex
```

Mac e Linux:

```sh
export BOONGO_PORTA=4181
curl -fsSL https://github.com/lucasmas16/boongo-money/releases/latest/download/instalar.sh | sh
```

Depois de instalado, troque `BOONGO_PORTA` no arquivo `.env` da pasta `BoongoMoney` e rode `boongo ligar`. No Mac e no Linux, esse arquivo fica oculto. O endereço passa a ser `http://localhost:4181`, e o navegador trata isso como outro lugar: o cofre aparece de novo a partir do servidor, com a mesma senha.

## No fim, conte à pessoa

Use os comandos completos do sistema dela.

- **O endereço:** `http://localhost:4180` e, se ligou, o do celular. O app volta sozinho quando o Docker liga.
- **O que falta:** criar o cofre, se ela ainda não criou, e guardar as 12 palavras.
- **As cópias:** cada versão salva do cofre vai, cifrada, para a pasta `BoongoMoney-copias`, dentro de Documentos. Ela fica vazia até o cofre existir. Como está no mesmo computador, não protege de defeito ou roubo: vale levar a pasta para outro lugar de vez em quando. Para voltar a uma cópia, usar **Abrir um arquivo .bgm** no app.
- **Como atualizar:** `boongo atualizar`.
- **Como salvar os cofres:** `boongo salvar` põe um arquivo de cada cofre em Downloads. Serve para levar os dados para outro computador: lá, usar **Abrir um arquivo .bgm** e a senha ou as 12 palavras.
- **Como remover:** `boongo celular remover`, se ligou o celular, e depois `boongo desinstalar`, no terminal dela. Ele oferece salvar os cofres, pergunta se quer remover e, por último, se quer apagar também os cofres do Docker. **Digitar "apagar" apaga esses cofres.** Para manter, é só apertar Enter. Os arquivos salvos e as cópias sempre ficam.
- **O aviso:** não houve auditoria de segurança independente.

Não desinstale por conta própria. Se a pessoa pedir para você remover, rode antes `boongo salvar`, espere sair com código 0 e diga onde ficaram os arquivos. Só então rode `boongo desinstalar sim`, que não pergunta nada e mantém os cofres do Docker e as cópias. A mensagem "Ainda não há cofre" quer dizer que não há o que salvar. Apagar os cofres do Docker é só com ela, no terminal dela.
