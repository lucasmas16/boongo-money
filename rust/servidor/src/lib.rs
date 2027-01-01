//! Servidor do BoongoMoney: entrega o app e guarda as versões cifradas de cada cofre.
//! Ele nunca recebe a senha, a frase nem a chave.
pub mod claude;
pub mod entrada;
pub mod guarda;
pub mod site;

use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Query, Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode, Uri},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, put},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use guarda::{Guarda, Recusa};
use serde::Deserialize;
use serde_json::json;
use site::Site;
use std::{path::PathBuf, sync::Arc};

const LIMITE: usize = 64 << 20;

pub struct Servidor {
    pub guarda: Guarda,
    pub site: Site,
    /// Endereços pelos quais o app é aberto, como "localhost:4180".
    pub enderecos: Vec<String>,
    /// Por onde se fala com o contêiner do Claude, se estiver ligado.
    pub canal: PathBuf,
    /// Mostra a página do WhatsApp. Ela só serve para quem tem uma ponte que entregue as mensagens.
    pub whatsapp: bool,
}

type Estado = State<Arc<Servidor>>;

impl IntoResponse for Recusa {
    fn into_response(self) -> Response {
        match self {
            Recusa::Invalido(m) => (StatusCode::BAD_REQUEST, m).into_response(),
            Recusa::NaoExiste => StatusCode::NOT_FOUND.into_response(),
            Recusa::Mudou(versao) => (StatusCode::CONFLICT, Json(json!({ "versao": versao }))).into_response(),
            Recusa::Falha(e) => {
                eprintln!("falha ao acessar os arquivos: {e}");
                StatusCode::INTERNAL_SERVER_ERROR.into_response()
            }
        }
    }
}

/// O disco pode demorar; fora da fila que atende os pedidos.
async fn no_disco<T: Send + 'static>(s: Arc<Servidor>, f: impl FnOnce(&Guarda) -> Result<T, Recusa> + Send + 'static) -> Result<T, Recusa> {
    tokio::task::spawn_blocking(move || f(&s.guarda))
        .await
        .unwrap_or_else(|_| Err(Recusa::Falha(std::io::Error::other("tarefa interrompida"))))
}

#[derive(Deserialize)]
struct Pedido {
    #[serde(default)]
    base: String,
    /// Minutos em relação ao horário universal; Brasília é -180.
    #[serde(default = "brasilia")]
    fuso: i64,
}

fn brasilia() -> i64 {
    -180
}

impl Pedido {
    fn fuso(&self) -> i64 {
        self.fuso.clamp(-14 * 60, 14 * 60)
    }
}

/// Diz se a pasta de cópias está em dia. Falhar nela não desfaz o que já está guardado.
fn copiar(g: &Guarda, id: &str, fuso: i64) -> bool {
    g.copiar(id, fuso).inspect_err(|e| eprintln!("falha na pasta de cópias: {e:?}")).is_ok()
}

async fn cofres(State(s): Estado) -> Result<Response, Recusa> {
    let whatsapp = s.whatsapp;
    let l = no_disco(s, |g| Ok(g.cofres()?)).await?;
    let l: Vec<_> = l.iter().map(|c| json!({ "id": c.id, "nome": c.nome, "versao": c.versao })).collect();
    Ok(Json(json!({ "app": "boongomoney", "cofres": l, "whatsapp": whatsapp })).into_response())
}

async fn versoes(State(s): Estado, Path(id): Path<String>, Query(p): Query<Pedido>) -> Result<Response, Recusa> {
    let (versoes, copia) = no_disco(s, move |g| Ok((g.versoes(&id)?, copiar(g, &id, p.fuso())))).await?;
    Ok(Json(json!({ "versoes": versoes, "copia": copia })).into_response())
}

async fn ler(State(s): Estado, Path((id, versao)): Path<(String, String)>) -> Result<Response, Recusa> {
    let b = no_disco(s, move |g| g.ler(&id, &versao)).await?;
    Ok(([(header::CONTENT_TYPE, "application/octet-stream")], b).into_response())
}

async fn receber(State(s): Estado, Path((id, versao)): Path<(String, String)>, Query(p): Query<Pedido>, corpo: Bytes) -> Result<Response, Recusa> {
    let copia = no_disco(s, move |g| {
        g.receber(&id, &versao, &p.base, &corpo, p.fuso())?;
        Ok(copiar(g, &id, p.fuso()))
    })
    .await?;
    Ok(Json(json!({ "copia": copia })).into_response())
}

async fn reproteger(State(s): Estado, Path((id, versao)): Path<(String, String)>, corpo: Bytes) -> Result<StatusCode, Recusa> {
    no_disco(s, move |g| g.reproteger(&id, &versao, &corpo)).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn apagar(State(s): Estado, Path(id): Path<String>) -> Result<StatusCode, Recusa> {
    no_disco(s, move |g| g.apagar(&id)).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn entrada_ver(State(s): Estado, Path(id): Path<String>) -> Result<Response, Recusa> {
    let (chave, itens) = no_disco(s, move |g| g.entrada(&id)).await?;
    let itens: Vec<_> = itens.iter().map(|i| json!({ "id": i.id, "ms": i.ms })).collect();
    Ok(Json(json!({ "chave": chave.map(|c| STANDARD.encode(c)), "itens": itens })).into_response())
}

async fn entrada_ligar(State(s): Estado, Path(id): Path<String>, corpo: Bytes) -> Result<StatusCode, Recusa> {
    no_disco(s, move |g| g.ligar_entrada(&id, &corpo)).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn entrada_desligar(State(s): Estado, Path(id): Path<String>) -> Result<StatusCode, Recusa> {
    no_disco(s, move |g| g.desligar_entrada(&id)).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn item_ler(State(s): Estado, Path((id, item)): Path<(String, String)>) -> Result<Response, Recusa> {
    let b = no_disco(s, move |g| g.ler_item(&id, &item)).await?;
    Ok(([(header::CONTENT_TYPE, "application/octet-stream")], b).into_response())
}

/// 201 quando o item é novo e 200 quando a mesma mensagem já tinha chegado.
async fn item_receber(State(s): Estado, Path((id, item)): Path<(String, String)>, corpo: Bytes) -> Result<StatusCode, Recusa> {
    let novo = no_disco(s, move |g| g.receber_item(&id, &item, &corpo)).await?;
    Ok(if novo { StatusCode::CREATED } else { StatusCode::OK })
}

async fn item_tratar(State(s): Estado, Path((id, item)): Path<(String, String)>) -> Result<StatusCode, Recusa> {
    no_disco(s, move |g| g.tratar_item(&id, &item)).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn claude_situacao(State(s): Estado) -> Json<claude::Resultado> {
    Json(claude::pedir(&s.canal, "").await)
}

/// O texto da fatura só passa por aqui: não é gravado nem vai para o registro.
async fn claude_ler(State(s): Estado, texto: String) -> Response {
    if texto.trim().is_empty() {
        return (StatusCode::BAD_REQUEST, "sem texto").into_response();
    }
    Json(claude::pedir(&s.canal, &texto).await).into_response()
}

async fn arquivo(State(s): Estado, metodo: Method, uri: Uri, cab: HeaderMap) -> Response {
    if metodo != Method::GET && metodo != Method::HEAD {
        return StatusCode::METHOD_NOT_ALLOWED.into_response();
    }
    let caminho = if uri.path() == "/" { "/index.html" } else { uri.path() };
    let Some(a) = s.site.arquivos.get(caminho) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let tem = |h, v: &str| cab.get(h).and_then(|x: &HeaderValue| x.to_str().ok()).is_some_and(|x| x.contains(v));
    let fixos = [
        (header::ETAG, a.etag.clone()),
        // Confere a cada abertura se há versão nova; se não houver, nada é baixado de novo.
        // "no-transform": a Cloudflare não pode incluir nada na página, porque as regras de segurança barrariam.
        (header::CACHE_CONTROL, "no-cache, no-transform".into()),
        (header::VARY, "accept-encoding".into()),
    ];
    if tem(header::IF_NONE_MATCH, &a.etag) {
        return (StatusCode::NOT_MODIFIED, fixos).into_response();
    }
    let tipo = [(header::CONTENT_TYPE, a.tipo)];
    match &a.br {
        Some(b) if tem(header::ACCEPT_ENCODING, "br") => (fixos, tipo, [(header::CONTENT_ENCODING, "br")], b.clone()).into_response(),
        _ => (fixos, tipo, a.bytes.clone()).into_response(),
    }
}

/// Barra pedidos feitos por outros sites abertos no mesmo navegador.
async fn porteiro(State(s): Estado, req: Request, next: Next) -> Response {
    let api = req.uri().path().starts_with("/api/");
    // Só o túnel manda este cabeçalho; neste computador não há HTTPS.
    let protocolo = req.headers().get("x-forwarded-proto").cloned();
    let endereco_seguro = req
        .headers()
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .map(|h| format!("https://{h}/"));
    let passa = {
        let texto = |h| req.headers().get(h).and_then(|v: &HeaderValue| v.to_str().ok());
        let conhecido = |h: &str| s.enderecos.iter().any(|e| e == h);
        // Um site pode apontar o próprio nome para este computador, mas não muda o endereço que o navegador informa.
        let endereco = req.uri().path() == "/saude" || texto(header::HOST).is_some_and(conhecido);
        let origem = texto(header::ORIGIN).is_none_or(|o| o.split_once("://").is_some_and(|x| conhecido(x.1)));
        // Outro site só consegue mandar este cabeçalho com uma autorização que o servidor nunca dá.
        endereco && (!api || origem && req.headers().contains_key("x-boongo"))
    };
    let mut r = if passa && protocolo.as_ref().is_some_and(|p| p == "http") {
        (StatusCode::PERMANENT_REDIRECT, [(header::LOCATION, endereco_seguro.unwrap_or_default())]).into_response()
    } else if passa {
        next.run(req).await
    } else {
        StatusCode::FORBIDDEN.into_response()
    };
    let h = r.headers_mut();
    if let Ok(v) = HeaderValue::from_str(&s.site.regras) {
        h.insert(header::CONTENT_SECURITY_POLICY, v);
    }
    for (nome, valor) in [
        ("x-content-type-options", "nosniff"),
        ("referrer-policy", "no-referrer"),
        ("cross-origin-opener-policy", "same-origin"),
        ("cross-origin-resource-policy", "same-origin"),
        ("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()"),
    ] {
        h.insert(nome, HeaderValue::from_static(valor));
    }
    if protocolo.is_some_and(|p| p == "https") {
        h.insert(header::STRICT_TRANSPORT_SECURITY, HeaderValue::from_static("max-age=31536000"));
    }
    if api {
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    r
}

pub fn rotas(s: Servidor) -> Router {
    let s = Arc::new(s);
    Router::new()
        .route("/saude", get(|| async { "ok" }))
        // O login da Cloudflare acontece antes de chegar aqui; depois dele, é só voltar ao app.
        .route(
            "/entrar",
            get(|| async { (StatusCode::SEE_OTHER, [(header::LOCATION, "/"), (header::CACHE_CONTROL, "no-store")]) }),
        )
        .route(
            "/api/claude",
            get(claude_situacao).post(claude_ler).layer(DefaultBodyLimit::max(claude::LIMITE)),
        )
        .route("/api/cofres", get(cofres))
        .route("/api/cofres/{id}", get(versoes).delete(apagar))
        .route("/api/cofres/{id}/{versao}", get(ler).put(receber))
        .route("/api/cofres/{id}/{versao}/protecao", put(reproteger))
        .route("/api/cofres/{id}/entrada", get(entrada_ver).put(entrada_ligar).delete(entrada_desligar))
        .route(
            "/api/cofres/{id}/entrada/{item}",
            get(item_ler)
                .put(item_receber)
                .delete(item_tratar)
                .layer(DefaultBodyLimit::max(entrada::LIMITE)),
        )
        .fallback(arquivo)
        .layer(DefaultBodyLimit::max(LIMITE))
        .layer(middleware::from_fn_with_state(s.clone(), porteiro))
        .with_state(s)
}
