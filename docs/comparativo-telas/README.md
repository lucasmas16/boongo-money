# Comparativo de telas: React e Rust (Dioxus)

Teste de 23/12/2026 com a tela "Lançar gasto", feita nas duas tecnologias com a mesma folha de estilo, os mesmos passos e dados inventados. Código em [`experimentos/lancar-gasto`](../../experimentos/lancar-gasto). Nada disso está ligado ao aplicativo.

## Resultado

As duas passaram nas mesmas 14 verificações e ficaram visualmente iguais. React abre mais rápido na primeira visita; a digitação é imediata nas duas.

| Medida | React 19 | Dioxus 0.7 |
| --- | --- | --- |
| Verificações de uso | 14 de 14 | 14 de 14 |
| Primeira abertura, em celular e rede lentos simulados | 0,84 s | 1,24 s |
| Baixado na primeira abertura (gzip) | 62 KB | 149 KB |
| Processamento por tecla no campo de valor | 3,3 ms | 2,5 ms |
| Código da tela | 166 linhas | 251 linhas |
| Refazer o pacote final após mudar a tela | menos de 1 s | cerca de 3 s |

As linhas de Rust são mais curtas e incluem os tipos dos dados; a contagem não mede esforço sozinha.

As verificações cobrem: cursor no valor ao abrir, erros por campo, máscara do valor, letra digitada no valor, parcelas e mês da fatura, total, retorno do foco, desfazer, fechar com Esc, rótulos, rolagem lateral e erros no console.

## Capturas

React à esquerda, Dioxus à direita, em 375×812.

![Tela inicial nas duas versões](1-inicio.png)
![Formulário aberto nas duas versões](2-formulario.png)
![Erros ao salvar sem preencher](3-erros.png)
![Compra em três parcelas preenchida](4-preenchido.png)
![Gasto lançado com opção de desfazer](5-lancado.png)

## Leitura de fatura em Rust

Uma fatura Mercado Pago inventada, em PDF de duas páginas, foi lida pelo leitor atual e pelo portado para Rust. Vencimento, total, parcelas, cartões e pagamento saíram iguais. Os outros bancos não foram portados nem testados.

## O que este teste não responde

- Foi feito no Chrome do computador simulando um celular, com 4 vezes menos processador, 1,6 Mbit/s e 150 ms de atraso. Não houve teste em aparelho real nem no Safari.
- Gráficos, listas longas, importação de arquivos na tela e abertura do cofre `.bgm` não foram testados em Rust.
- O acesso ao foco do teclado no Dioxus depende do recurso `mounted`; sem ele, abrir no campo certo e fechar com Esc falham sem aviso.

## Repetir

Requer Docker, Chrome e as dependências do projeto instaladas (`npm ci`). O Rust roda dentro do Docker.

```sh
cd experimentos/lancar-gasto
sh construir.sh
node comparar.mjs
node montar-capturas.mjs ../../docs/comparativo-telas
```

O código do leitor de PDF está em `experimentos/lancar-gasto/leitor`. As capturas novas precisam ser revisadas em `tools/privacy-reviewed.json`.
