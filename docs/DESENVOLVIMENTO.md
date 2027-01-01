# Desenvolvimento

O repositório tem dois aplicativos que leem o mesmo arquivo de cofre, `.bgm`:

- **App novo**, em `rust/`: é o que o instalador monta. Rust com Dioxus no navegador, e um servidor pequeno no Docker. Veja [como compilar e como cada parte funciona](../rust/README.md) e [o instalador](../instalar/README.md).
- **Aplicativo anterior**, em `src/`, `electron/` e `android/`: React 19, TypeScript, Vite, Zustand, SQLite WASM, Drizzle, libsodium, Electron e Capacitor. Continua no código, mas não tem instalador publicado. Os testes do app novo comparam os resultados com os dele.

## App novo

Requer Docker, Chrome e Node.js 24.x. O Rust roda dentro do Docker.

```sh
npm ci
npm run novo:construir
npm run novo:abrir       # http://localhost:4180
npm run novo:testar
```

Se você já usa o BoongoMoney neste computador, `novo:abrir` liga no mesmo nome, na mesma porta e nos mesmos cofres. Para experimentar o instalador sem tocar neles, veja [Experimentar sem publicar](../instalar/README.md#experimentar-sem-publicar).

## Aplicativo anterior

```sh
npm ci
npm run dev
```

Para desktop: `npm run desktop`. Empacotamento: `npm run dist:win` no Windows e `npm run dist:mac` no macOS.

Android exige JDK e Android SDK compatíveis com o projeto Gradle: rode `npm run build`, `npx cap sync android` e `npx cap open android`. O SDK fica só em `android/local.properties`, que o Git ignora.

A dependência SheetJS é fixada em `vendor/`; veja [a procedência e a integridade](../vendor/README.md).

## Verificar

`npm run check` roda tudo antes de um commit: `lint`, `build`, `test` e `check:privacy`. O GitHub repete essas etapas e os testes em Rust a cada envio. `npm run novo:testar` só roda no computador, porque precisa do Docker e do Chrome.

Os testes usam um banco em memória e documentos inventados. `window.__bgm.selfTest()`, no modo de desenvolvimento do aplicativo anterior, deve ser usado só em um perfil descartável.

O instalador tem [um teste próprio](../instalar/README.md#testar), que o GitHub roda quando a montagem muda.

Ao mudar as dependências de `rust/` ou de `instalar/leitores/`, rode `node tools/licencas.mjs` para refazer [LICENCAS-DE-TERCEIROS.txt](../LICENCAS-DE-TERCEIROS.txt).

## Gerar uma versão

1. Mude `version` em `rust/Cargo.toml` e envie para `main`.
2. Ensaie: em **Actions > Versão > Run workflow**, o GitHub repete todos os testes, monta o app do zero em Linux x64 e ARM e deixa os arquivos na página da execução.
3. Crie e envie a etiqueta, igual à versão: `git tag v0.3.0` e `git push origin v0.3.0`. O GitHub repete tudo e cria um **rascunho**, que ninguém de fora vê.
4. Leia o rascunho, escreva o que mudou e publique como versão normal. Não marque "pre-release": os links de instalação usam a versão mais nova e ignoram as marcadas assim.

Só vão para a página o pacote do código, os instaladores, o guia do agente e as somas. Nenhuma imagem do Docker é publicada.

## Organização

- `rust/`: app novo; `instalar/`: instalador e comandos do dia a dia.
- `drizzle/`: migrações do banco, usadas pelos dois aplicativos.
- `src/`: aplicativo anterior; veja o [mapa do código](ARQUITETURA.md).
- `electron/`, `android/` e `build/`: desktop, celular e ícones do aplicativo anterior.
- `tools/`: testes e conferências.
- `experimentos/`: testes de tecnologia que não fazem parte do aplicativo; veja o [comparativo de telas](comparativo-telas/README.md) e a [prova do cofre](prova-cofre/README.md).

Decisões: [organização inicial](decisions/0001-organizacao.md) e [telas em Dioxus](decisions/0002-telas-em-dioxus.md). Para contribuir, leia [CONTRIBUTING.md](../CONTRIBUTING.md) e [a privacidade no desenvolvimento](PRIVACIDADE.md).
