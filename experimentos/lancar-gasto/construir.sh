#!/bin/sh
# Compila as duas versões em test-output/. Rust roda dentro do Docker; nada é instalado no computador.
set -eu
cd "$(dirname "$0")"
npx --prefix ../.. vite build react
export MSYS_NO_PATHCONV=1
aqui=$(pwd -W 2>/dev/null || pwd)
docker run --rm -v "$aqui:/w" -v bm-cargo-tools:/ferramentas -v bm-cargo-reg:/usr/local/cargo/registry \
  -v bm-alvo:/alvo -e CARGO_TARGET_DIR=/alvo -w /w rust:1.94-bookworm bash -euc '
  export PATH=/ferramentas/bin:$PATH
  wasm-bindgen --version 2>/dev/null | grep -q 0.2.130 || cargo install wasm-bindgen-cli --version 0.2.130 --locked --root /ferramentas
  rustup target add wasm32-unknown-unknown
  time cargo build --release -p lancar-gasto --target wasm32-unknown-unknown
  mkdir -p test-output/dioxus
  wasm-bindgen --target web --no-typescript --out-dir test-output/dioxus --out-name app /alvo/wasm32-unknown-unknown/release/lancar-gasto.wasm
  cp dioxus/index.html comum/estilo.css test-output/dioxus/
  cargo test -q -p nucleo
'
# Redução do WebAssembly, com a versão atual do otimizador.
npx --yes --package=binaryen@latest wasm-opt -Oz --enable-bulk-memory --enable-reference-types --enable-mutable-globals --enable-sign-ext --enable-nontrapping-float-to-int --enable-multivalue --strip-debug --strip-producers test-output/dioxus/app_bg.wasm -o test-output/dioxus/app_bg.wasm
ls -l test-output/dioxus
