# Segurança

## Avisar de uma falha

Use **Security > Report a vulnerability** neste repositório. A mensagem chega só a quem mantém o projeto. Não abra uma issue pública para isso.

Conte a versão, o sistema, os passos e o que alguém conseguiria fazer. Use um cofre inventado: nunca envie cofres, faturas, senhas, frases ou tokens seus. O projeto é mantido no tempo livre, sem prazo garantido de resposta.

Só a versão mais nova recebe correções.

## Sem auditoria

Nenhuma empresa ou especialista independente auditou este app. A criptografia usa algoritmos conhecidos, mas isso não prova que o conjunto não tem falhas.

## O que o app protege

- **Cofre:** cifrado no navegador com AES-256-GCM. A chave só abre com a senha ou com a frase, protegidas por Argon2id. O servidor e as cópias só têm o arquivo cifrado.
- **Rede:** só o próprio computador alcança a porta do app. Pedidos de outros sites são recusados.
- **Contêiner:** roda sem administrador, sem terminal e com o sistema de arquivos somente para leitura.
- **Celular:** a Cloudflare pede login antes de qualquer página. O túnel recusa pedidos sem esse login, mesmo que a proteção suma do painel.
- **Instalação:** as imagens de base e as bibliotecas do app têm versão fixa, e o instalador confere a soma do pacote.

## O que ele não protege

- **Senha e frase perdidas:** sem as duas, ninguém recupera o cofre.
- **Computador ou celular invadido:** um programa malicioso pode ver a senha ao ser digitada e os dados com o cofre aberto. Extensões do navegador também podem ler a página.
- **Senha fraca:** quem conseguir uma cópia do arquivo pode tentar senhas sem limite.
- **Cópias antigas:** trocar a senha não muda arquivos que já saíram do app. Eles continuam abrindo com a antiga.
- **Nome e datas do cofre:** ficam legíveis no arquivo, com dados técnicos como a versão do app.
- **Página do GitHub invadida:** o instalador e a soma vêm do mesmo lugar. A soma pega um arquivo corrompido, e não uma publicação trocada por alguém com acesso ao projeto.
- **Cloudflare, se você ligar o celular:** ela vê o endereço, o e-mail e o tráfego, e entrega as páginas do app. O cofre passa cifrado, mas é preciso confiar que ela não muda as páginas.
- **Anthropic, se você ligar o Claude:** ela recebe o texto da fatura que você mandar ler, mascarado mas legível.

## Se algo vazou

1. **Senha ou frase:** troque a senha e gere outra frase, as duas em **Menu > Cofre e senha**.
2. **Celular perdido:** na Cloudflare, em **Zero Trust > Team & Resources > Users**, revogue a sessão. Depois, troque a senha no computador.
3. **Token da Cloudflare:** apague em <https://dash.cloudflare.com/profile/api-tokens>.
4. **Chave de API do Claude:** apague no painel da Anthropic e rode `boongo claude sair`.
