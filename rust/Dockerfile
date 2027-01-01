# Ferramentas para compilar o código em Rust (nativo e navegador) sem instalar nada no computador.
FROM rust:1.94-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends clang llvm && rm -rf /var/lib/apt/lists/*
RUN rustup target add wasm32-unknown-unknown
RUN cargo install wasm-bindgen-cli --version 0.2.130 --locked && rm -rf /usr/local/cargo/registry
RUN rustup component add rustfmt
