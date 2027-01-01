# Como contribuir

Leia [como compilar e testar](docs/DESENVOLVIMENTO.md) antes de alterar o projeto. Abra uma mudança pequena, descrevendo o problema e o comportamento esperado. Rode `npm run check` e, ao mexer em `rust/`, `npm run novo:testar`.

- Reproduza falhas com dados inventados e perfis descartáveis.
- Não anexe documentos de uso, tokens, sessões, cofres ou capturas pessoais.
- Atualize documentação quando mudar comandos, persistência ou arquitetura.
- Preserve os manifestos de dependências e seus lockfiles.
- Execute `node tools/check-privacy.cjs` e revise o diff.

Contribuições são aceitas sob a [licença MIT](LICENSE). Vulnerabilidades seguem o [SECURITY.md](SECURITY.md).
