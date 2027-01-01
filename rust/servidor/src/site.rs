//! Arquivos do app, lidos uma vez ao ligar e servidos da memória.
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, fs, io, path::Path};

pub struct Arquivo {
    pub bytes: Vec<u8>,
    /// O mesmo conteúdo já compactado em Brotli.
    pub br: Option<Vec<u8>>,
    pub tipo: &'static str,
    pub etag: String,
}

pub struct Site {
    pub arquivos: HashMap<String, Arquivo>,
    /// O que a página pode carregar e executar: só o que vem deste servidor.
    pub regras: String,
}

fn tipo(nome: &str) -> &'static str {
    match nome.rsplit('.').next() {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("wasm") => "application/wasm",
        Some("json") => "application/json",
        Some("webmanifest") => "application/manifest+json",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        _ => "application/octet-stream",
    }
}

/// Autoriza cada trecho de código escrito na própria página pelo resumo do conteúdo.
fn trechos(html: &str) -> String {
    html.split("<script")
        .skip(1)
        .filter_map(|s| s.split_once('>')?.1.split_once("</script>").map(|x| x.0))
        .filter(|s| !s.trim().is_empty())
        .map(|s| format!(" 'sha256-{}'", B64.encode(Sha256::digest(s))))
        .collect()
}

fn juntar(pasta: &Path, prefixo: &str, r: &mut HashMap<String, Arquivo>) -> io::Result<()> {
    for e in fs::read_dir(pasta)? {
        let e = e?;
        let nome = format!("{prefixo}/{}", e.file_name().to_string_lossy());
        if e.file_type()?.is_dir() {
            juntar(&e.path(), &nome, r)?;
        } else if !nome.ends_with(".br") {
            let bytes = fs::read(e.path())?;
            let etag = Sha256::digest(&bytes)[..16].iter().map(|b| format!("{b:02x}")).collect::<String>();
            r.insert(
                nome.clone(),
                Arquivo {
                    br: fs::read(e.path().with_file_name(format!("{}.br", e.file_name().to_string_lossy()))).ok(),
                    tipo: tipo(&nome),
                    etag: format!("\"{etag}\""),
                    bytes,
                },
            );
        }
    }
    Ok(())
}

impl Site {
    pub fn ler(pasta: &Path) -> io::Result<Self> {
        let mut arquivos = HashMap::new();
        juntar(pasta, "", &mut arquivos)?;
        let inicio = arquivos
            .get("/index.html")
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "a pasta do app não tem index.html"))?;
        let regras = format!(
            "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'{}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; \
             connect-src 'self'; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            trechos(&String::from_utf8_lossy(&inicio.bytes))
        );
        Ok(Self { arquivos, regras })
    }
}
