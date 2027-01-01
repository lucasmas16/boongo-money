# Prova do cofre e do gráfico em Rust (Dioxus)

Teste de 23/12/2026, feito antes de refazer as telas. Pergunta: uma tela em Dioxus consegue abrir um cofre `.bgm` do aplicativo atual, mostrar um gráfico com os dados e gravar um arquivo que o aplicativo atual ainda abra? Sim. Código em [`experimentos/cofre-dioxus`](../../experimentos/cofre-dioxus). Nada disso está ligado ao aplicativo.

O cofre de teste é inventado e foi criado pelo código do aplicativo atual: 3.037 lançamentos, 2 cartões, 310 KB.

## O que foi conferido

- O Rust abre o cofre com a senha e com a frase de recuperação, e recusa senha errada, arquivo alterado e arquivo cortado.
- Cartões, contas e receita de 12 meses saem iguais aos do aplicativo atual, e as colunas do gráfico são proporcionais aos valores.
- O aplicativo atual abre a cópia gravada pelo Rust, inclusive a gravada dentro do navegador, com a senha e com a frase. O arquivo novo aponta para o anterior, como nos backups de hoje.
- No tamanho 375×812, as 9 verificações da tela passaram.

| Medida (mediana) | Dioxus | Código do app atual |
| --- | --- | --- |
| Abrir o cofre no computador | 156 ms | 179 ms |
| Abrir o cofre com processador 4 vezes mais lento | 0,79 s | 0,79 s |
| Baixado na primeira abertura (gzip) | 650 KB | 791 KB |

O tempo de abrir vai da senha enviada aos valores calculados. O download não é uma comparação direta: a versão em Dioxus tem só esta tela e vai crescer. Com rede e processador lentos simulados, a primeira visita levou 3,8 s até a tela aparecer.

## Capturas

![Senha incorreta](1-senha-incorreta.png)
![Gráfico do mês atual](2-grafico.png)
![Outro mês escolhido](3-outro-mes.png)
![Valores em tabela](4-tabela.png)

## O que esta prova não responde

- Não houve teste em celular real nem no Safari.
- O cofre foi escolhido como arquivo. Guardar as versões no navegador (OPFS), criar cofre e aplicar migrações do banco ainda não existem em Rust.
- A leitura de PDF em Rust só foi testada fora do navegador.
- Enquanto a senha é processada, a tela fica parada. No teste isso durou menos de 1 segundo.

## Repetir

Requer Docker, Chrome e as dependências do projeto instaladas (`npm ci`).

```sh
cd experimentos/cofre-dioxus
sh construir.sh
node conferir-tela.mjs ../../docs/prova-cofre
```

As capturas novas precisam ser revisadas em `tools/privacy-reviewed.json`.

O SQLite no navegador depende do recurso `wasm-bindgen` do `rusqlite`; sem ele o projeto compila, mas a página não carrega.
