# ADR 0002 — Telas novas em Rust com Dioxus

Status: adotada em 23/12/2026.

## Contexto

O servidor planejado e os leitores de fatura serão em Rust. Manter as telas em React exigiria as regras de negócio em duas linguagens. As telas também seriam muito alteradas pelas melhorias de uso, então a escolha precisava vir antes delas.

## Decisão

Construir as telas novas em Dioxus, compilado para WebAssembly, com cálculos, banco e cofre em Rust. O formato `.bgm` não muda. O aplicativo atual continua em uso e recebendo correções até a versão nova cobrir o que ele faz.

A decisão se apoia em dois testes com dados inventados: o [comparativo de telas](../comparativo-telas/README.md) e a [prova do cofre](../prova-cofre/README.md).

## Alternativas

- Manter React e usar Rust só no servidor: menos trabalho agora, com regras duplicadas.
- Electron ou Capacitor com partes em Rust: não resolve a duplicação e mantém três formas de distribuir.

## Consequências

- Todas as telas são refeitas, e as etapas 3 e 4 ficam maiores.
- Há menos componentes prontos; gráficos e calendário são feitos no projeto.
- Os dois aplicativos precisam ler o mesmo cofre. Toda mudança no banco exige teste de ida e volta entre eles.
- Falta validar leitura de PDF no navegador, celular real e Safari. Se a leitura de PDF não funcionar no navegador, ela fica no servidor.
