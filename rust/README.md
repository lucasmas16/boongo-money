# App novo em Rust

Notas técnicas do app novo, o que o [instalador](../instalar/README.md) monta. Para usar, comece pelo [README principal](../README.md). "Aplicativo atual", neste texto, é o anterior, em React e Electron, que fica em `../src`. A escolha está na [ADR 0002](../docs/decisions/0002-telas-em-dioxus.md).

## O que já funciona

- Criar, abrir, bloquear e escolher entre cofres, com senha ou frase de recuperação.
- Salvar sozinho cerca de 2 segundos após a última mudança e na hora em que a aba é escondida.
- Guardar versões anteriores e voltar para qualquer uma delas.
- Abrir um arquivo `.bgm` do aplicativo atual e baixar uma cópia que ele também abre.
- Gráfico do comprometido por mês.
- Lançar de qualquer página: no cartão (à vista, parcelado ou assinatura) ou por Pix, boleto e dinheiro.
- Editar tudo em um gasto do cartão, só naquele mês ou também nos seguintes, inclusive o número de parcelas.
- Lançamentos do mês em uma lista só, por data da compra, com o nome e a cor do cartão em cada um. Cada cartão começa com uma cor diferente, e dá para trocar no cadastro.
- Desfazer a última ação por 10 segundos.
- Cadastrar, editar e remover cartões. Remover pergunta se é para apagar o cartão com todos os gastos ou só arquivar.
- Página de cada cartão, mês a mês: fatura, limite, gastos à vista e parcelados. A fatura no Fechamento abre a página do cartão dela.
- Fechamento do mês: sobra, contas, faturas e receitas em uma página, com avisos que se resolvem com um botão.
- Busca em todos os meses por nome, descrição ou valor, com filtros de cartão, categoria e período.
- Menu em grupos e primeiros passos para um cofre novo.
- Tema claro e escuro, tela larga no computador e botão "voltar" do celular e do navegador.
- Trocar a senha, gerar outra frase, restaurar os dados de um arquivo e apagar o cofre.
- Contas e receitas, que se repetem ou não, com valor fixo ou a confirmar. As contas podem vencer todo mês ou uma vez por ano.
- Orçamento: limite por categoria, com quanto resta ou passou no mês.
- Contas fixas e assinaturas: quanto já está comprometido por mês e quanto separar para as contas do ano.
- Contas bancárias com saldo e extrato, investimentos e patrimônio.
- Metas ligadas aos investimentos e reserva de emergência.
- "Posso comprar?": se a compra cabe, em qual cartão, em quantas vezes e em quanto tempo dá para juntar.
- Importar faturas (OFX, CSV e PDF), extratos e a planilha, com conferência antes de gravar.
- Servidor no Docker: o mesmo cofre em mais de um navegador, com aviso de conflito e cópias em uma pasta do computador.
- Instalar como aplicativo e abrir sem internet.
- Acesso pelo celular por um túnel da Cloudflare, com login por e-mail na frente (opcional).
- Caixa de entrada cifrada para o que vier do WhatsApp, com conferência antes de lançar. A ponte que conversa com o WhatsApp não vem junto; sem ela, a página fica escondida.

As telas do aplicativo atual já têm equivalente aqui.

## Comandos

Requer Docker, Chrome e as dependências do projeto (`npm ci`). O Rust roda dentro do Docker; a primeira compilação monta a imagem e demora alguns minutos.

```sh
npm run novo:construir   # compila as páginas em rust/dist e o servidor em rust/bin
npm run novo:abrir       # liga no Docker e abre em http://localhost:4180
npm run novo:desligar    # desliga; os dados ficam
npm run novo:claude      # opcional: liga a leitura de faturas com o Claude (pede login)
npm run novo:celular -- dinheiro.exemplo.com   # opcional: liga o acesso pelo celular
npm run novo:enviar -- "Mercado Exemplo" 159,90 credito 1234   # põe um item na caixa de entrada
npm run novo:testar      # testes do núcleo, compilação e uso no Chrome
```

## Organização

- `nucleo/`: regras sem interface, como dinheiro, meses, senha e quais versões guardar.
- `cofre/`: arquivo `.bgm`, banco e sessão aberta. Usa as migrações de `../drizzle`, as mesmas do aplicativo atual.
- `tela/`: interface em Dioxus. `src/navegador.js` é a única parte em JavaScript e cuida de arquivos, trava entre abas e eventos.
- `servidor/`: entrega o app e guarda as versões cifradas. `compose.yml` e `Dockerfile.servidor` o colocam no Docker. `src/claude.rs` e `Dockerfile.claude` são a leitura com o Claude, em outro contêiner.
- `tela/sw.js` e `tela/app.webmanifest`: abrir sem internet e instalar. `construir.mjs` preenche a lista de arquivos e a versão.
- `entrada/`: envio de itens para a caixa de entrada e o [contrato](entrada/README.md) para a ponte do WhatsApp.
- `paginas.mjs`: termina as páginas compiladas. É usado por `construir.mjs` e pelo instalador.
- [`../instalar/`](../instalar/README.md): monta tudo do zero no computador de quem instala, sem Node nem Rust.
- `ligar-celular.mjs` e `celular.mjs`: preparam e conferem o túnel.
- `documentos.mjs`: faturas, extratos e planilhas inventados, no formato de cada banco, para os testes.
- `app-atual.mjs`: cria cofres inventados e confere arquivos com o código do aplicativo atual.

## Como os cofres são guardados

- Pasta própria no navegador, `boongomoney-novo`. O app novo não lê nem altera os cofres do aplicativo atual; a passagem é por arquivo.
- Um arquivo cifrado por versão. Depois de gravar, o app relê o arquivo e compara antes de considerar salvo.
- Ficam as 10 versões mais recentes e a última de cada hora (24), dia (30) e mês (12), no horário local.
- Um cofre só abre em uma aba por vez no mesmo navegador. Entre navegadores ou aparelhos, quem cuida é o servidor.
- Se a versão mais nova estiver danificada, o app abre a anterior e avisa.
- Se não conseguir salvar, o app avisa, não bloqueia e pede confirmação ao fechar a página.
- O cofre novo só é gravado depois que a pessoa confirma que guardou a frase.

## Como o servidor funciona

- **Só arquivo cifrado:** a senha, a frase e a chave nunca saem do navegador. O servidor lê só o cabeçalho em claro do `.bgm`: nome do perfil, datas e sequência.
- **Cada aparelho tem sua cópia:** o app grava nele e depois envia. Sem conexão, continua funcionando e envia quando o servidor volta.
- **Outro aparelho mudou:** o app confere a cada 15 segundos e ao voltar para a aba. Ele não troca os dados com uma janela aberta ou durante uma importação.
- **Conflito:** o servidor só aceita uma versão feita sobre a última. Se os dois lados mudaram, o app mostra o que há de diferente e pergunta qual vale. A outra fica em "Versões guardadas". Ele não junta as duas.
- **Senha e frase:** só mudam com o servidor ligado, porque as versões dele e as cópias também passam para o segredo novo. Se a frase mudou, os outros aparelhos pedem a senha de novo.
- **Apagar:** sai do servidor e do aparelho. Outro navegador que tinha o cofre avisa e pode devolvê-lo. As cópias da pasta ficam.
- **Cópias:** cada versão vai também para `Documentos/BoongoMoney-copias`, em arquivos `.bgm` com data e hora no nome. O descarte das antigas segue a mesma regra do aparelho. Se os dados do Docker se perderem, basta abrir um desses arquivos no app.
- **Sem servidor no endereço**, como em uma página estática, o app funciona só com o navegador.

Proteção:

- Só este computador alcança a porta. O celular entra pelo túnel, descrito em "Como o acesso pelo celular funciona".
- Pedidos de outros sites são recusados, e a página só executa o que vem do próprio servidor.
- O contêiner roda sem administrador, com o sistema de arquivos somente para leitura e sem terminal.

Para mudar a porta ou a pasta das cópias, crie `rust/.env` com `BOONGO_PORTA` ou `BOONGO_COPIAS`. `BOONGO_ENDERECOS` lista os endereços aceitos, separados por vírgula.

### Trazer o cofre do aplicativo atual

1. No aplicativo atual, toque em "Exportar .bgm".
2. No app novo, toque em "Abrir um arquivo .bgm" e use a mesma senha.

O arquivo vira um cofre novo aqui. Os dois aplicativos não se sincronizam: o que for lançado em um depois disso não aparece no outro.

## Como o acesso pelo celular funciona

O celular abre `https://` + o seu endereço. A Cloudflare pede o login por e-mail e só então passa o pedido ao túnel, que o leva ao servidor neste computador. Nenhuma porta é aberta no computador nem no roteador.

### Ligar

Quem usa o instalador roda `boongo celular`, que faz quase tudo sozinho ([como funciona](../instalar/README.md#o-acesso-pelo-celular)). Os passos abaixo são os do projeto, feitos à mão.

Requer um domínio já na Cloudflare. A proteção vem antes do endereço.

1. No painel da Cloudflare, abra **Zero Trust**. No primeiro uso, ele pede um nome de equipe, o plano (o **Free** serve) e uma forma de pagamento, que não é cobrada nesse plano.
2. Em **Integrations > Identity providers**, adicione **One-time PIN**. É o login por código enviado ao e-mail.
3. Em **Access controls > Applications**, crie um aplicativo **Self-hosted and private** com o endereço público escolhido, por exemplo `dinheiro.exemplo.com`, **sem caminho**.
4. Crie uma política **Allow** com a regra **Emails** e só o seu e-mail. Em **Session Duration**, escolha até um mês. Em **Cookie settings**, ligue **HttpOnly** e use **SameSite: Lax**.
5. Neste computador, rode `npm run novo:celular -- dinheiro.exemplo.com`.
6. No celular, abra o endereço, entre com o código do e-mail e depois com a senha do cofre. Para instalar, use o menu do navegador ou **Menu > Aparência**.

O comando cria um túnel só do BoongoMoney e o endereço, com o túnel ainda desligado. Ele abre o endereço como um estranho faria e só liga se a página de login aparecer. Se já houver algo nesse endereço, ele para sem trocar.

- **Endereço recém-criado que não abre no Wi-Fi de casa:** o roteador pode levar cerca de meia hora para conhecê-lo. Pela rede do celular, ele abre antes.
- `npm run novo:celular -- conferir`: diz se o login continua na frente.
- `npm run novo:celular -- desligar`: fecha o túnel. O endereço continua criado, mas não leva a lugar nenhum.
- **Celular perdido:** em **Team & Resources > Users**, revogue a sessão. Depois, troque a senha do cofre no computador.

### Proteção

- **Login na Cloudflare:** quem não está na política não recebe código, mesmo que a página diga que enviou.
- **O túnel confere de novo:** ele só passa pedidos com a prova de login assinada pela Cloudflare para este aplicativo. Se a proteção sumir do painel, ele recusa tudo.
- **Senha do cofre:** continua sendo pedida no aparelho e nunca sai dele. A Cloudflare vê o endereço, o e-mail e o tráfego, mas o cofre passa cifrado. **Exceção:** o texto de uma fatura enviada para "Ler com o Claude" passa por ela já mascarado, mas legível.
- **Contêiner próprio:** o túnel não abre porta nem enxerga os cofres ou a autorização da conta (`cert.pem`). A versão do programa é fixa; para atualizar, troque o código em `compose.yml`.
- **Só HTTPS:** pelo túnel, um pedido sem HTTPS é desviado.

### Sem internet e login vencido

- **Sem internet ou com o computador desligado:** o app instalado abre, lança e lê faturas com o que está no aparelho. Ele envia quando o servidor volta.
- **Login vencido:** o app avisa e mostra "Entrar de novo". Até lá, tudo fica salvo no aparelho.
- **Versão nova do app:** baixa em segundo plano e entra na tela da senha, com o campo vazio. Com o cofre aberto, o app avisa e só troca quando a pessoa toca em "Atualizar".
- **O que fica guardado:** só as páginas do app. Os dados continuam apenas nos arquivos cifrados.

## Como a senha e a frase funcionam

- **Trocar a senha:** pede a atual. As versões guardadas no aparelho também passam a pedir a nova.
- **Gerar nova frase:** troca também a chave do cofre e cifra de novo as versões guardadas. A frase antiga vale até a pessoa confirmar que guardou a nova.
- **Se algo vazou:** troque a senha e gere outra frase. Cópias baixadas antes continuam abrindo com os segredos antigos, mas não ajudam a abrir as novas.
- **Restaurar um arquivo:** os dados dele entram no lugar dos atuais, e o estado de antes fica nas versões guardadas. A senha, a frase e o nome do cofre não mudam.
- **Apagar o cofre:** pede para digitar "apagar". Também funciona sem a senha, em "Esqueci a senha".

## Como os lançamentos funcionam

- **Valor:** os dígitos entram da direita para a esquerda. Texto colado é lido como está escrito: "1.500" vira R$ 1.500,00.
- **Fatura sugerida:** usa a data, o fechamento e o vencimento. Quem fecha dia 25 e vence dia 5 recebe a compra do dia 20 na fatura do mês seguinte.
- **Parcelas:** a diferença de centavos fica na primeira. Dá para informar o valor de cada parcela e começar no meio da compra.
- **Editar as próximas:** só o que mudou passa para os outros meses.
- **Desfazer:** volta o banco inteiro ao estado de antes, e só vale se nada mudou depois.
- **Mesmos dados do aplicativo atual:** `cofre/tests/referencia.json` guarda o que ele grava em cada lançamento, e o teste em Rust compara linha por linha. Para refazer: `node rust/app-atual.mjs referencia rust/cofre/tests/referencia.json`.

## Como o Fechamento funciona

- **Mês único:** o mês escolhido vale para todas as páginas, até bloquear o cofre.
- **Olhar não grava:** contas e receitas que se repetem são calculadas na hora. Só viram linha no banco quando alguém mexe nelas.
- **Tirar só de um mês:** a conta fica gravada como paga por R$ 0,00. Assim ela não volta, nem no aplicativo atual.
- **Mudar daqui em diante:** os meses anteriores e o que já foi pago continuam com o valor antigo.
- **Reabrir fatura importada:** ela volta a "fechada" e mantém o total lido do arquivo do banco.
- **Avisos:** vencidas, a vencer em até 3 dias, valores a confirmar e o que ficou em aberto no mês anterior. O dia é o do relógio de quem usa.
- **Mesmos dados do aplicativo atual:** `cofre/tests/referencia-fechamento.json` guarda o que ele mostra em 5 meses depois de cada ação. O comando da seção anterior refaz todos os arquivos de referência.

## Como a busca funciona

- **Texto:** sem diferença de acento, maiúscula ou ordem das palavras. Um número, como "39,90", também procura pelo valor.
- **O que entra:** gastos no cartão, contas, Pix, boleto, dinheiro e receitas. O que se repete vai até 12 meses à frente, como no gráfico.
- **Resultado:** parcelas da mesma compra e meses da mesma conta ficam juntos. As somas separam o que é até este mês do que é dos próximos.
- **Período:** no cartão, vale o mês da fatura, e não o dia da compra. Assim a soma de um mês é igual à do Fechamento.
- **Privacidade:** o que foi buscado fica só na memória e some ao bloquear.

## Como o planejamento funciona

- **Conta do ano:** cai uma vez por ano, no mês do primeiro vencimento. O app divide o valor por 12 para dizer quanto separar por mês.
- **Orçamento:** soma faturas, contas, Pix, boleto e dinheiro do mês, inclusive o que ainda está previsto. Estorno desconta. O limite vale para todos os meses.
- **Assinatura:** vale pela cobrança deste mês ou pela próxima. Preço antigo não soma de novo, e a que acaba neste mês fica fora. O aplicativo atual erra nesses dois casos.
- **Mais 12 meses:** uma assinatura é lançada em 12 faturas. Quando faltam até 2 meses para acabar, o app oferece lançar mais 12.
- **Parecem assinaturas:** uma cobrança por mês no mesmo lugar, em 3 meses seguidos, com no máximo um reajuste. Só entra na conta quando a pessoa confirma.
- **Categoria do Pix e do dinheiro:** fica em `app_meta`, com a chave `categoria:<id>`. Uma coluna nova impediria o aplicativo atual de abrir o cofre.

## Como contas, metas e "Posso comprar?" funcionam

- **Saldo:** é informado pela pessoa ou pelo extrato, com a data. Lançar um gasto não muda o saldo.
- **Patrimônio:** contas mais investimentos, menos as compras no cartão ainda não pagas. Assinatura entra só até o mês que vem; o aplicativo atual conta os 12 meses como dívida.
- **Metas:** cada investimento pode ter uma parte, em %, em cada meta. A soma nas metas em andamento não passa de 100%. Concluir uma meta libera o investimento.
- **Reserva:** saldo das contas mais o que está investido fora de metas, dividido pelo gasto médio dos últimos 3 meses. O aplicativo atual usa os próximos 6 meses, que ainda não têm as compras do dia a dia.
- **Posso comprar?:** desconta cada parcela da sobra do mês dela e responde pelo mês mais apertado. O aplicativo atual compara a parcela com a sobra média. Só entra o que já está lançado.
- **Limite livre do cartão:** é o limite menos o que falta pagar. O aplicativo atual usa o último valor informado ou importado, que envelhece.
- **Conferência:** `cofre/tests/referencia-patrimonio.json` traz o resultado do aplicativo atual para o mesmo cenário, onde as contas são iguais.

## Como a importação funciona

- **Um botão só:** o app reconhece fatura, extrato ou planilha pelo conteúdo. PDF com senha pede a senha, que não é guardada.
- **Leitura no aparelho:** nada é enviado, a não ser que a pessoa peça a leitura com o Claude. O PDF e a planilha usam as bibliotecas do aplicativo atual (pdf.js e SheetJS), baixadas só no primeiro arquivo desses. A interpretação do texto é em Rust. O limite é de 25 MB e 250 páginas.
- **Bancos conhecidos:** Nubank, Caixa, Inter, Mercado Pago e Itaú têm leitor próprio, com os desenhos de fatura já testados no aplicativo atual. Se a fatura cita mais de um banco, vale o leitor cuja soma bate com o total.
- **Outros bancos:** `nucleo/src/arquivo/geral.rs` procura o que a Resolução BCB 96/2021 obriga toda fatura a trazer: total, vencimento e parcelas. O arquivo só entra se a soma dos lançamentos for igual ao total impresso, e a tela pede para conferir.
- **Leitura com o Claude (opcional):** aparece quando nenhum leitor entende o PDF ou quando a soma não bate com o total. Veja abaixo.
- **Cartão e mês:** o cartão vem do final ou do banco. O mês vem do vencimento, do nome do arquivo ou da última compra; neste último caso, o app pede para conferir.
- **Gasto já lançado:** o nome e a categoria da pessoa ficam; valor, data e parcela passam a ser os do banco. Diferença de mais de 5 dias ou de valor vira pergunta.
- **Só no app:** o que não veio na fatura pode ficar, passar para a próxima ou sair. O que fica gera um aviso no Fechamento. Para outro mês que não o próximo, edite o gasto; o aplicativo atual deixa escolher o mês na importação.
- **Parcelas futuras:** são lançadas nos próximos meses e conferidas quando a fatura de cada um chegar.
- **Extrato:** lançamento que já está na conta não repete. O saldo só muda se o do arquivo não for mais antigo.
- **Planilha:** acrescenta só o que falta, então uma versão atualizada pode ser importada de novo. O aplicativo atual duplica.
- **Mesmos arquivos:** o que foi importado em um aplicativo é reconhecido no outro.
- **Diferenças de leitura:** linhas idênticas no mesmo dia do extrato não se perdem, "PagSeguro" não é tratado como seguro, e a descrição de extrato em PDF sai sem os valores.
- **Conferência:** `cofre/tests/referencia-importacao.json` traz o que o aplicativo atual lê e grava com os mesmos documentos.

## Como a leitura com o Claude funciona

`npm run novo:claude` baixa o Claude Code oficial (cerca de 360 MB com a base Debian) para dentro do Docker e pede o login uma vez. O login vence de tempos em tempos; `npm run novo:claude -- entrar` renova. `node rust/ligar-claude.mjs sair` desfaz tudo.

- **Sem custo além do plano:** usa a assinatura do claude.ai e o limite de uso dela. Chave de API e conta do Console, que cobram à parte, são recusadas (`claude-regras.json`). Quem usa o instalador escolhe a própria conta, inclusive por chave (`claude-regras-livre.json`). O modelo é o Sonnet 5.6, com esforço baixo.
- **Só faturas do dono da conta:** os termos da Anthropic não deixam compartilhar a conta. Outra pessoa da casa precisa da conta dela.
- **O que sai do aparelho:** o texto do PDF, só depois do toque em "Ler com o Claude". CPF, número do cartão, contato, endereço e o nome do cofre são escondidos antes, e a tela mostra exatamente o que vai. A máscara procura formatos conhecidos, então algum dado pode escapar. Se ela cobrir o nome de uma loja, como "Rua do Pão", o app recupera o nome do texto original, sem enviá-lo.
- **O que volta:** um JSON com a linha, o valor, a data, a descrição e a parcela de cada lançamento. `nucleo/src/arquivo/claude.rs` confere tudo no texto original. Valor que não está na linha indicada, total ou vencimento que não está impresso ou soma diferente do total recusam a leitura inteira.
- **Contêiner separado:** não enxerga os cofres nem as cópias, não abre porta e fica em outra rede. Ele conversa com o servidor por um soquete em um volume que só os dois usam. O login fica em outro volume, que o servidor não enxerga.
- **Texto mal-intencionado na fatura:** o Claude roda sem ferramentas, então não há o que acionar, e o resultado passa pela conferência acima.
- **Registro:** o servidor e o leitor não gravam o texto da fatura; o registro só diz o tipo de falha.
- **Medido em 24/12/2026, com o Claude de verdade e faturas inventadas:** 9 de 9 lidas certo, em 2 a 5 segundos e cerca de 2.700 tokens cada. Uma de 150 compras levou 42 segundos. Falta conferir com faturas reais.
- **Testes:** usam um programa falso no lugar do Claude (`servidor/tests/claude-falso.sh`), sem internet e sem conta.

## Como a caixa de entrada funciona

O formato e as regras para quem envia estão em [entrada/README.md](entrada/README.md).

- **Aparecer:** a página só existe com `BOONGO_WHATSAPP=sim` em `rust/.env` ou em um cofre que já recebe.
- **Ligar:** Menu, WhatsApp, "Receber neste cofre". O app cria um par de chaves: a pública vai para o servidor e a privada fica dentro do cofre.
- **Receber:** o app busca os itens a cada 15 segundos e ao voltar para a aba, abre cada um no navegador e avisa nas páginas principais. Sem servidor à mão, a caixa só não aparece.
- **Lançar com um toque:** só quando o app tem certeza do lugar, da forma de pagamento e do cartão, que vem do final ou de um único cartão daquele banco. Senão, o botão é "Completar", com o resto preenchido.
- **Compra repetida:** a mesma mensagem nunca entra duas vezes. Outra mensagem com o mesmo valor e até 3 dias de diferença avisa e não entra no "Lançar os prontos".
- **Desfazer:** o lançamento e a marca de "tratado" são gravados juntos. O item só sai do servidor um minuto depois, com o cofre já salvo lá. A mensagem fica lembrada por 60 dias.
- **Arquivo:** abre na importação de sempre. O item sai da caixa junto com a importação.
- **Voltar no tempo:** restaurar uma versão ou um arquivo não muda a chave da caixa.
- **Parar de receber:** apaga a chave e o que ainda esperava.

## Como o visual funciona

- **Tema:** segue o aparelho, e dá para fixar claro ou escuro em Aparência. A escolha fica no navegador, fora do cofre, para valer também antes da senha.
- **Cores:** ficam todas no começo de `tela/estilo.css`, com o par claro e escuro lado a lado.
- **Contraste:** 4,5:1 nos textos (3:1 em letra grande) e 3:1 no contorno dos campos. `testar-tela.mjs` mede isso nos dois temas em cada tela que confere, junto com o tamanho mínimo da letra.
- **Tela larga:** a partir de 900 px, as páginas ficam em uma barra ao lado e o conteúdo usa duas colunas. Só o CSS muda; a ordem de leitura é a mesma.
- **Voltar:** cada página aberta entra no histórico, com a posição da rolagem. Com uma folha aberta, fecha só a folha. O endereço não muda, e bloquear limpa o caminho.

## Telas

Dados inventados, em 375×812 e, no computador, em 1280×800.

![Primeiro acesso, criação, abertura e falha ao salvar](../docs/app-novo/1-base-a.png)
![Recuperação, início, página do cofre e escolha de cofre](../docs/app-novo/1-base-b.png)
![Cadastro de cartão, lançamento, lista da fatura e edição](../docs/app-novo/2-lancar.png)
![Fechamento do mês, edição de conta, conta nova e lista de contas](../docs/app-novo/3-fechamento.png)
![Resultado da busca, compra aberta com as parcelas e filtros](../docs/app-novo/4-busca.png)
![Primeiros passos, menu, troca de senha e restauração de uma cópia](../docs/app-novo/5-ajustes.png)
![Conta do ano, contas fixas e assinaturas, limite de uma categoria e orçamento](../docs/app-novo/6-planejamento.png)
![Tema claro: início, fechamento e lançamento; e a página Aparência](../docs/app-novo/7-visual.png)
![Tela larga: fechamento no tema escuro e orçamento no claro](../docs/app-novo/7-visual-computador.png)
![Contas e investimentos, extrato, metas e nova meta](../docs/app-novo/8-dinheiro.png)
![Posso comprar? no computador](../docs/app-novo/8-comprar.png)
![Escolha do arquivo, conferência da fatura, decisões e extrato](../docs/app-novo/9-importar.png)
![Conferência da fatura no computador](../docs/app-novo/9-importar-computador.png)
![Pedido de leitura com o Claude, com o texto que será enviado, e conferência do resultado](../docs/app-novo/11-claude.png)
![Instalar como aplicativo e aviso de login vencido](../docs/app-novo/12-celular.png)
![Ligar o recebimento, itens do WhatsApp para conferir, completar um gasto e aviso de compra repetida](../docs/app-novo/13-whatsapp.png)
![Sem conexão, conflito, frase trocada em outro aparelho e cofre que saiu do servidor](../docs/app-novo/10-servidor.png)

## Limites conhecidos

- Os testes automáticos rodam só no Chrome do computador, simulando um celular. O Firefox e o Safari do iPhone foram testados à mão. Falta o Safari do Mac.
- O acesso pelo celular foi testado com a Cloudflare e um celular de verdade: o login aparece antes de tudo, e o app abre depois dele. Os casos de queda e de login vencido só foram testados com uma imitação da Cloudflare (`testar-tela.mjs`).
- A ponte que recebe as mensagens do WhatsApp não faz parte deste projeto. O contrato para fazer uma está em [entrada/README.md](entrada/README.md).
- No iPhone, requer uma versão do iOS que grave arquivos no navegador (26 ou mais nova). Nas anteriores, o app avisa que não consegue guardar o cofre.
- A Cloudflare encerra pedidos que passam de cerca de 2 minutos. Uma fatura muito longa lida com o Claude pode falhar pelo celular e funcionar no computador.
- Em celular e rede lentos simulados, a primeira visita leva cerca de 6,9 segundos. As seguintes abrem do próprio aparelho.
- A leitura das faturas foi testada só com documentos inventados. Um banco pode mudar o formato do PDF; o app avisa quando a soma não bate com o total.
- O formato do arquivo mostra em claro o nome do perfil e a data, como no aplicativo atual.
- No aplicativo atual, a página Despesas mostra a conta do ano em todos os meses, e os totais só contam a primeira vez dela. Editar essa conta por lá a transforma em mensal.
