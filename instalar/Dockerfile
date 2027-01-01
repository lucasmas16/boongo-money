# Monta o BoongoMoney do zero no computador de quem instala, só com o código do pacote. Não precisa de Node nem de Rust fora do Docker.
# O contexto é a raiz do projeto. As imagens de base são as oficiais, fixadas por código, e servem para x64 e ARM.

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS node

FROM node AS leitores
WORKDIR /w/instalar/leitores
COPY vendor/xlsx-0.20.3.tgz /w/vendor/
COPY instalar/leitores/package.json instalar/leitores/package-lock.json ./
RUN npm ci --ignore-scripts --omit=optional --no-audit --no-fund

# Somas da página oficial: github.com/wasm-bindgen/wasm-bindgen/releases/tag/0.2.130. A versão é a mesma do Cargo.lock.
FROM scratch AS bindgen-amd64
ADD --checksum=sha256:9687f3bb551b9f66f37ed32a40d7913a00f7962db653054e56857bc306c3227f \
  https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.130/wasm-bindgen-0.2.130-x86_64-unknown-linux-musl.tar.gz /bindgen.tar.gz
FROM scratch AS bindgen-arm64
ADD --checksum=sha256:99ffc93ce80081b91632e2b539b782821a8f3439ab0fddc645287462b2f55d3d \
  https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.130/wasm-bindgen-0.2.130-aarch64-unknown-linux-musl.tar.gz /bindgen.tar.gz
FROM bindgen-${TARGETARCH} AS bindgen

FROM rust:1.94-slim-bookworm@sha256:cf9dd0ec73e75f827fe59123fff9dc65af1a1c8363c3c31ee8d7f8ad0b6a5fb2 AS rust
RUN apt-get update && apt-get install -y --no-install-recommends clang llvm && rm -rf /var/lib/apt/lists/*
RUN rustup target add wasm32-unknown-unknown
COPY --from=bindgen /bindgen.tar.gz /tmp/
RUN tar -xzf /tmp/bindgen.tar.gz -C /usr/local/bin --strip-components=1 --wildcards '*/wasm-bindgen'
COPY drizzle /w/drizzle
WORKDIR /w/rust
COPY rust/Cargo.toml rust/Cargo.lock ./
COPY rust/nucleo nucleo
COPY rust/cofre cofre
COPY rust/servidor servidor
COPY rust/tela tela
# Um de cada vez, e não ao mesmo tempo: pesa menos em computador com pouca memória.
RUN cargo build --profile servidor --locked -p servidor && mv target/servidor/servidor /servidor && rm -rf target
RUN cargo build --release --locked -p tela --target wasm32-unknown-unknown \
  && wasm-bindgen --target web --no-typescript --out-dir /site --out-name app target/wasm32-unknown-unknown/release/tela.wasm \
  && rm -rf target

FROM node AS paginas
WORKDIR /w
COPY rust/paginas.mjs ./
COPY rust/tela tela
COPY --from=rust /site site
COPY --from=leitores /w/instalar/leitores/node_modules node_modules
RUN node paginas.mjs site node_modules
# Os volumes nascem com o dono e a permissão destas pastas. No Linux, o app roda com o número da própria pessoa.
RUN mkdir -p /raiz && mkdir -m 0777 /raiz/dados /raiz/canal

# Só o servidor e as páginas. Sem terminal nem outros programas.
FROM gcr.io/distroless/cc-debian12:nonroot@sha256:9dac0a79194e45a7da0158a9c6da57b217585af0786db3845d1f0ec1a0dd182f
COPY --from=paginas --chown=65532:65532 /raiz/ /
COPY --from=rust /servidor /servidor
COPY --from=paginas /w/site /site
EXPOSE 8080
ENTRYPOINT ["/servidor"]
