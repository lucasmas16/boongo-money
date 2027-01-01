# BoongoMoney

App de finanças pessoais que roda no seu computador. Ele mostra quanto sobra no mês, lê as faturas dos seus cartões e guarda tudo cifrado, com a sua senha. Não tem cadastro, anúncio nem servidor nosso.

![Fechamento do mês no computador: sobra prevista, contas, faturas e receitas](docs/imagens/computador.png)

▶️ **[Veja como usar, em vídeo](https://youtu.be/vANyTy_6iQI)** (7 minutos): do primeiro acesso ao planejamento do ano, passando por todas as páginas.

> **Versão beta.** Não houve auditoria de segurança independente. Guarde a senha, a frase de 12 palavras e as cópias antes de depender do app.

## O que ele faz

- **Fechamento do mês:** receitas, contas e faturas em uma página, com o que falta pagar e o que vai sobrar.
- **Cartões:** compras à vista, parceladas e assinaturas, mês a mês, com o limite livre.
- **Importação:** faturas em PDF, CSV e OFX, extratos e planilhas. Você confere tudo antes de gravar.
- **Planejamento:** orçamento por categoria, contas do ano, metas, reserva e investimentos.
- **Posso comprar?:** diz se a compra cabe, em qual cartão e em quantas vezes.
- **Celular:** o mesmo cofre no telefone, mesmo sem internet. É opcional.

![No celular: Posso comprar?, orçamento e patrimônio](docs/imagens/celular.png)

As imagens e o vídeo usam dados inventados.

## Instalar

Você precisa de:

- **Docker** ligado: [Windows](https://docs.docker.com/desktop/setup/install/windows-install/), [Mac](https://docs.docker.com/desktop/setup/install/mac-install/) ou [Linux](https://docs.docker.com/engine/install/);
- cerca de 10 GB livres durante a instalação;
- uma versão atual do Chrome ou do Firefox.

**Windows**, no PowerShell:

```powershell
irm https://github.com/lucasmas16/boongo-money/releases/latest/download/instalar.ps1 | iex
```

**Mac e Linux**, no terminal:

```sh
curl -fsSL https://github.com/lucasmas16/boongo-money/releases/latest/download/instalar.sh | sh
```

O comando baixa o código desta página e monta o app no seu computador. A primeira vez leva de 5 a 20 minutos, ou mais em um computador modesto. No fim, ele abre <http://localhost:4180>.

### Com a ajuda de um agente de IA

Se você usa o Claude Code ou outro agente que roda comandos no seu computador, cole isto nele:

> Leia https://github.com/lucasmas16/boongo-money/releases/latest/download/INSTALAR-COM-AGENTE.md e instale o BoongoMoney neste computador. Pergunte antes de configurar o acesso pelo celular.

Nunca passe a ele a senha do cofre, a frase ou tokens. O [guia](INSTALAR-COM-AGENTE.md) diz o que só você deve digitar.

## Primeiro uso

O [vídeo](https://youtu.be/vANyTy_6iQI) mostra cada passo.

1. Abra <http://localhost:4180> e crie o cofre com uma senha.
2. Anote a **frase de 12 palavras** em papel ou em um gerenciador de senhas.
3. Siga os primeiros passos: renda, contas do mês e cartões.
4. Se quiser, importe a última fatura em **Menu > Importar**.

**Sem a senha e sem a frase, ninguém recupera o cofre.** Não existe "esqueci a senha" por e-mail, porque os dados não passam por nós.

## No dia a dia

Os comandos ficam na pasta `BoongoMoney`, dentro da sua pasta de usuário. No Windows, comece com `& "$HOME\BoongoMoney\boongo.cmd"`; no Mac e no Linux, com `~/BoongoMoney/boongo`. Por exemplo:

```powershell
& "$HOME\BoongoMoney\boongo.cmd" conferir
```

| Comando | O que faz |
|---|---|
| `ligar`, `desligar` | Liga e desliga. Os dados ficam. |
| `conferir` | Diz se está tudo certo e o que fazer se não estiver. |
| `atualizar` | Instala a versão nova. Se ela não ligar, a anterior volta. |
| `celular` | Abre o app também no celular. |
| `claude` | Liga a leitura de faturas com o Claude. |
| `salvar` | Salva um arquivo de cada cofre em Downloads, para você levar. `salvar <pasta>` usa outra pasta. |
| `desinstalar` | Oferece salvar os cofres e tira o app. Os do Docker só são apagados se você digitar "apagar", e as cópias sempre ficam. |

## Cópias

Cada versão salva vai também para `BoongoMoney-copias`, na sua pasta Documentos. Os arquivos são cifrados e abrem com a mesma senha. As mais antigas saem aos poucos: ficam as 10 últimas e uma por hora, dia e mês, por até um ano. Para voltar a um deles, use **Abrir um arquivo .bgm** no app.

Essas cópias ficam no mesmo computador. Para se proteger de um disco com defeito, leve a pasta de vez em quando para outro lugar. Se a sua pasta Documentos sincroniza com o OneDrive ou o iCloud, as cópias vão para lá, ainda cifradas.

## No celular

É opcional e exige um **domínio seu na Cloudflare**. O comando `celular` cria um túnel na sua conta, com login por código no e-mail. Nenhuma porta é aberta no seu roteador.

```powershell
& "$HOME\BoongoMoney\boongo.cmd" celular dinheiro.exemplo.com
```

- O computador precisa estar ligado para sincronizar. Sem ele, o celular continua funcionando e envia depois.
- No primeiro uso do Zero Trust, a Cloudflare pede uma forma de pagamento, mesmo no plano grátis.
- No iPhone, é preciso o iOS 26 ou mais novo.

O passo a passo está na [parte B do guia](INSTALAR-COM-AGENTE.md#parte-b-usar-no-celular-opcional), que também serve para fazer sem agente. `celular remover` desfaz tudo.

## Faturas

Nubank, Caixa, Inter, Mercado Pago e Itaú têm leitor próprio. Para os outros bancos, o app procura o total, o vencimento e os lançamentos, e só aceita se a soma bater com o total impresso. A leitura acontece no seu aparelho.

Se ele não entender um PDF, você pode pedir ajuda ao **Claude, com a sua própria conta**. Isso vem desligado. O app mostra o texto antes de enviar e esconde CPF, número do cartão, contato e endereço. Essa máscara procura formatos conhecidos, então confira o texto: algum dado pode escapar.

## Privacidade

- Os dados são cifrados no navegador. A senha, a frase e a chave nunca saem dele.
- O app não envia estatísticas de uso a ninguém.
- O arquivo do cofre mostra em claro o nome que você deu a ele, as datas e dados técnicos, como a versão do app. Nenhum valor.
- Ele fala com a internet para baixar o que instala e atualiza e, se você ligar, com a Cloudflare e a Anthropic.

O que o app protege, o que não protege e como avisar de uma falha estão em [SECURITY.md](SECURITY.md).

## Limites conhecidos

- A instalação foi testada em Windows 11 com processador x64 e em Linux com x64 e ARM. **Ainda não foi testada** em Mac nem em Windows com ARM.
- O app foi testado no Chrome, no Firefox e no Safari do iPhone. Os testes automáticos rodam só no Chrome. Falta o Safari do Mac.
- Um banco pode mudar o formato da fatura. O app avisa quando a soma não bate com o total.
- O saldo das contas é o que você informa ou importa. O app não se conecta ao banco.
- Se dois aparelhos mudarem o cofre ao mesmo tempo, você escolhe qual versão vale. Ele não junta as duas.
- As contas que o app faz ajudam a planejar, mas não são recomendação financeira.

## Se algo der errado

Rode `conferir` primeiro: cada linha com `FALHA` diz o que fazer. Os casos mais comuns estão em [Problemas comuns](INSTALAR-COM-AGENTE.md#problemas-comuns). Ao abrir uma issue, **não envie** faturas, cofres, tokens nem capturas com dados reais.

## Para quem programa

[Como compilar, testar e contribuir](docs/DESENVOLVIMENTO.md).

## Licença

[MIT](LICENSE). As bibliotecas usadas mantêm as [próprias licenças](LICENCAS-DE-TERCEIROS.txt). O projeto não tem vínculo com os bancos, a Cloudflare, o Docker nem a Anthropic.
