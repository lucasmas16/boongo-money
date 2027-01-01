#!/bin/sh
# Gera o cofre inventado, testa o núcleo e compila a tela em test-output/. Rust roda dentro do Docker.
set -eu
cd "$(dirname "$0")"
mkdir -p test-output/dioxus
docker image inspect boongo-rust:local >/dev/null 2>&1 || docker build -t boongo-rust:local -f ../../rust/Dockerfile ../../rust
node app.mjs gerar test-output/teste.bgm test-output/esperado.json
npx --prefix ../.. vite build referencia &
export MSYS_NO_PATHCONV=1
aqui=$(cd .. && (pwd -W 2>/dev/null || pwd))
docker run --rm -v "$aqui:/w" -v bm-cargo-reg:/usr/local/cargo/registry -v bm-alvo:/alvo -e CARGO_TARGET_DIR=/alvo/cofre -w /w/cofre-dioxus boongo-rust:local bash -euc '
  cargo test -q --release -p cofre
  cargo build --release -p tela --target wasm32-unknown-unknown
  wasm-bindgen --target web --no-typescript --out-dir test-output/dioxus --out-name app /alvo/cofre/wasm32-unknown-unknown/release/tela.wasm
  cp tela/index.html tela/tela.css ../lancar-gasto/comum/estilo.css test-output/dioxus/
'
wait
npx --yes --package=binaryen@latest wasm-opt -O3 --enable-bulk-memory --enable-reference-types --enable-mutable-globals --enable-sign-ext --enable-nontrapping-float-to-int --enable-multivalue --strip-debug --strip-producers test-output/dioxus/app_bg.wasm -o test-output/dioxus/app_bg.wasm
node app.mjs conferir test-output/rust.bgm test-output/esperado.json
ls -l test-output/dioxus
