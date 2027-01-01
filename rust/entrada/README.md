# Caixa de entrada: contrato para quem envia

Quem recebe as mensagens do WhatsApp (a "ponte") entrega aqui cada gasto ou arquivo. O item fica cifrado no servidor até a pessoa abrir o cofre, conferir e tocar em "Lançar". A ponte nunca lança nada sozinha.

A página do WhatsApp fica escondida no app até o servidor ligar com `BOONGO_WHATSAPP=sim`.

## Usar o módulo pronto

`enviar.mjs` só usa o que já vem no Node 22 ou mais novo.

```js
import { enviar } from './enviar.mjs'

await enviar({
  mensagem: idDaMensagemNoWhatsApp,
  texto: 'mercado 159,90 no crédito final 1234',
  gasto: { onde: 'Mercado Exemplo', valor: 15990, forma: 'credito', cartao_final: '1234', data: '2026-12-24' },
}) // "novo" ou "repetido"

await enviar({ mensagem: outroId, arquivo: { nome: 'fatura.pdf', bytes } })
```

`quemRecebe()` devolve os cofres com o recebimento ligado, sem enviar nada. Serve para conferir a ligação.

Para experimentar sem o WhatsApp:

```sh
npm run novo:enviar -- "Mercado Exemplo" 159,90 credito 1234
npm run novo:enviar -- caminho/da/fatura.pdf
```

| Opção | O que é |
|---|---|
| `mensagem` | Identificador da mensagem no WhatsApp. Obrigatório: é ele que impede a mesma mensagem de entrar duas vezes. O servidor só recebe um resumo dele. |
| `gasto` ou `arquivo` | Um dos dois. |
| `texto` | O que a pessoa escreveu, até 300 letras. Aparece na conferência. |
| `recebido` | Dia da mensagem, `AAAA-MM-DD`. Sem ele, vale hoje. |
| `cofre` | Só quando mais de um cofre do servidor recebe pelo WhatsApp. |
| `endereco` | Sem ele, `http://localhost:4180`. |

### Gasto

| Campo | Regra |
|---|---|
| `valor` | Total da compra em centavos, inteiro e maior que zero. Obrigatório. |
| `onde` | Nome do lugar. Vazio se não deu para saber: o app pede. |
| `forma` | `credito`, `debito`, `pix`, `boleto` ou `dinheiro`. Sem ela, o app pede. |
| `data` | `AAAA-MM-DD`. Sem ela, vale `recebido`. |
| `cartao_final` | Os 4 últimos números. É o jeito mais seguro de achar o cartão. |
| `banco` | Nome do banco, quando não há o final. |
| `parcelas` | Quantidade, para compra parcelada. |
| `categoria` | Nome de uma categoria do cofre. Sem ela, valem as regras do app. |
| `descricao` | Detalhe da compra, até 200 letras. |

Mande só o que está no comprovante ou na mensagem. Campo que ficou em dúvida deve ir vazio: o app mostra "Completar" em vez de "Lançar".

### Arquivo

Fatura, extrato ou planilha que o app importa: PDF, OFX, CSV ou XLSX, até 25 MB. Foto ou PDF de comprovante não entra aqui: a ponte lê e manda como `gasto`.

### Erros

`enviar` falha com um `codigo`:

| Código | O que responder |
|---|---|
| `fora` | O computador ou o BoongoMoney está desligado. Guarde a mensagem e tente de novo. |
| `desligado` | A pessoa ainda não ligou o recebimento no app. |
| `qual-cofre` | Mais de um cofre recebe. Informe `cofre`. |
| `invalido`, `grande` | O item não serve; o texto diz por quê. |
| `recusado` | O servidor não aceitou, por exemplo com a caixa cheia (200 itens). |

## O protocolo, para outra linguagem

Todo pedido leva o cabeçalho `x-boongo: 1` e parte do próprio computador do servidor.

| Pedido | Resposta |
|---|---|
| `GET /api/cofres` | Lista de cofres, com `id` e `nome`. |
| `GET /api/cofres/{cofre}/entrada` | `chave` pública em base64 (nula se desligado) e os `itens` que esperam. |
| `PUT /api/cofres/{cofre}/entrada/{item}` | 201 novo, 200 repetido, 409 a chave mudou (busque de novo), 404 desligado. |

`item` são os 32 primeiros caracteres do SHA-256, em hexadecimal, de `boongomoney <id da mensagem>`.

O corpo do `PUT`:

| Bytes | Conteúdo |
|---|---|
| 4 | `BGE1` |
| 8 | Começo do SHA-256 da chave pública do cofre |
| 65 | Chave pública descartável, P-256 sem compressão, nova a cada item |
| resto | AES-256-GCM, com o selo de 16 bytes no fim |

- Segredo: ECDH entre a chave descartável e a do cofre. HKDF-SHA-256 com sal `descartável ‖ cofre` e informação `boongomoney entrada 1`. Dos 44 bytes, 32 são a chave e 12, o nonce.
- Dado autenticado: `BGE1 <cofre> <item>`. Um item movido para outro lugar não abre.
- Conteúdo: tamanho do JSON (4 bytes, little-endian), JSON e, se houver, o arquivo.
- JSON: `{ "v": 1, "recebido", "texto"?, "gasto"? , "arquivo"? }`, em que `arquivo` é o nome.

## O que isto protege

- **O servidor não lê:** ele guarda a chave pública. A privada fica dentro do cofre cifrado e só existe na memória com o cofre aberto.
- **Nem quem enviou abre depois:** a chave descartável é jogada fora a cada item.
- **Quem controla o servidor** pode trocar a chave pública e abrir o que for enviado dali em diante, até o app pôr a certa de volta na próxima conferência. É a mesma confiança que já existe, porque o servidor também entrega o app.
- **O que não protege:** a cifra não diz quem enviou. Um programa com acesso a este computador poderia pôr um item falso na caixa; por isso nada entra sem conferência. A ponte também vê a mensagem em claro, e precisa apagar o que não usa mais.
