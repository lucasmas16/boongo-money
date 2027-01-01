# Arquitetura — BoongoMoney

## Contexto e decisão

Monólito local organizado por responsabilidades: apresentação, operações de dados, persistência e utilitários de domínio. React compõe a interface; Zustand guarda estado de sessão/tema; consultas e regras ficam em `src/data`; SQLite WASM executa no cliente. Drizzle descreve o esquema e as migrações.

Os importadores separam extração, reconhecimento do formato e conciliação, reduzindo o acoplamento entre o layout de um banco e os dados persistidos.

Electron hospeda os arquivos web em uma origem HTTP local fixa, importante para a continuidade do OPFS. O preload delimita a comunicação com o processo principal. Capacitor reutiliza a aplicação web no Android. Os formatos de cofre e as rotinas de recuperação permanecem isolados em `src/lib`.

## Fluxo principal

```text
UI → operações/consultas → SQLite WASM
Documento importado → extração → parser → conciliação → operações
Estado local → cofre BGM → OPFS / backup desktop
```

## Mapa do código

- `src/ui/`: telas, componentes e composição da interface.
- `src/data/`: repositórios, consultas e indicadores.
- `src/db/` e `drizzle/`: acesso SQLite, esquema e migrações.
- `src/lib/statements/`: extração, parsing e conciliação.
- `src/lib/bgm.ts`, `crypto.ts`, `opfs.ts`: cofre e persistência.
- `src/store/`: sessão e tema; `electron/`: integração desktop.
- `android/`: plataforma nativa; `build/`: scripts e ícones necessários.

## Estado e arquivos

Faturas, comprovantes, planilhas reais, extratos e cofres são privados. Os testes de extrato foram sanitizados com conta, pessoa e valores fictícios. Importar dados reais pode gravá-los no perfil local do navegador/Electron; não exportar esse perfil para Git.

## Fronteiras de manutenção

Mudanças de interface devem preservar os contratos da camada de dados e das integrações nativas. Novos formatos externos pertencem aos adaptadores; dados reais nunca pertencem às fixtures. Alterações estruturais futuras devem registrar contexto, alternativas, decisão e consequência em `docs/decisions/`.

## Evolução planejada

- Extrair testes de parsers para uma suíte automatizada com fixtures sintéticas.
- Separar gradualmente módulos por funcionalidade quando houver benefício, mantendo fronteiras de persistência e criptografia.
- Documentar compatibilidade de formatos com amostras fabricadas.

Não há proposta de microserviços: o tamanho atual e a execução local favorecem um único aplicativo com responsabilidades delimitadas.
