//! Pedidos completos ao servidor, com cofres inventados e pastas descartáveis.
use axum::{
    body::Body,
    http::{Request, StatusCode},
    Router,
};
use cofre::{Segredo, Sessao};
use http_body_util::BodyExt;
use nucleo::versoes::Versao;
use servidor::{guarda::Guarda, rotas, site::Site, Servidor};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tower::ServiceExt;

const MS: i64 = 1_798_082_000_000; // 24/12/2026, 00h13 em Brasília; em UTC já são 3h.

struct Pasta(PathBuf);
impl Drop for Pasta {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn montar() -> (Router, Pasta) {
    let p = Pasta(std::env::temp_dir().join(format!("boongo-{}", cofre::novo_id().unwrap())));
    let site = p.0.join("site");
    fs::create_dir_all(site.join("leitores")).unwrap();
    fs::create_dir(p.0.join("copias")).unwrap();
    fs::write(site.join("index.html"), "<script>1</script><script src=x></script>").unwrap();
    fs::write(site.join("app.js"), "original").unwrap();
    fs::write(site.join("app.js.br"), "compactado").unwrap();
    fs::write(site.join("leitores/x.mjs"), "leitor").unwrap();
    (ligar(&p.0), p)
}

fn ligar(p: &Path) -> Router {
    rotas(Servidor {
        guarda: Guarda::nova(p.join("dados"), Some(p.join("copias"))).unwrap(),
        site: Site::ler(&p.join("site")).unwrap(),
        canal: p.join("claude.sock"),
        whatsapp: false,
        enderecos: vec!["localhost:4180".into(), "dinheiro.exemplo.com".into()],
    })
}

struct R {
    status: u16,
    corpo: Vec<u8>,
    cab: axum::http::HeaderMap,
}
impl R {
    fn json(&self) -> serde_json::Value {
        serde_json::from_slice(&self.corpo).unwrap()
    }
}

async fn pedir_com(app: &Router, metodo: &str, uri: &str, corpo: &[u8], cab: &[(&str, &str)]) -> R {
    let mut r = Request::builder().method(metodo).uri(uri);
    for (n, v) in cab {
        r = r.header(*n, *v);
    }
    let r = app.clone().oneshot(r.body(Body::from(corpo.to_vec())).unwrap()).await.unwrap();
    R {
        status: r.status().as_u16(),
        cab: r.headers().clone(),
        corpo: r.into_body().collect().await.unwrap().to_bytes().to_vec(),
    }
}

async fn pedir(app: &Router, metodo: &str, uri: &str, corpo: &[u8]) -> R {
    pedir_com(app, metodo, uri, corpo, &[("host", "localhost:4180"), ("x-boongo", "1")]).await
}

/// A próxima versão da sessão, como o app a grava.
fn versao(s: &mut Sessao, ms: i64) -> (String, Vec<u8>) {
    s.marcar();
    let p = s.preparar("2026-12-24T03:13:20.000Z", "teste").unwrap();
    let r = (Versao::nova(p.seq(), ms).nome, p.bytes.clone());
    s.confirmar(p);
    r
}

fn segredo() -> String {
    format!("Aa!{}", cofre::novo_id().unwrap())
}

/// O que "boongo salvar" entrega: a versão mais nova de cada cofre, inteira.
#[test]
fn salva_a_versao_mais_nova_para_levar() {
    let (_, p) = montar();
    let (dados, fora) = (p.0.join("dados"), p.0.join("fora"));
    fs::create_dir(&fora).unwrap();
    let g = Guarda::nova(dados.clone(), None).unwrap();
    assert_eq!(g.salvar(&fora, -180).unwrap(), (vec![], vec![]));

    let id = cofre::novo_id().unwrap();
    let (mut s, _) = Sessao::criar("Pessoa: Exemplo/1", &segredo()).unwrap();
    let (v1, b1) = versao(&mut s, MS);
    let (v2, b2) = versao(&mut s, MS + 60_000);
    g.receber(&id, &v1, "", &b1, -180).unwrap();
    g.receber(&id, &v2, &v1, &b2, -180).unwrap();
    let (salvos, falhas) = g.salvar(&fora, -180).unwrap();
    assert_eq!((salvos.len(), falhas.len()), (1, 0));
    assert!(salvos[0].ends_with(&format!("({}) 2026-12-24 00h14.bgm", &id[..8])), "{salvos:?}");
    assert_eq!(fs::read(fora.join(&salvos[0])).unwrap(), b2);

    // Com a última estragada, vai a anterior; sem nenhuma inteira, avisa.
    fs::write(dados.join(&id).join(&v2), &b2[..b2.len() / 2]).unwrap();
    let (salvos, _) = g.salvar(&fora, -180).unwrap();
    assert_eq!(fs::read(fora.join(&salvos[0])).unwrap(), b1);
    fs::write(dados.join(&id).join(&v1), b"x").unwrap();
    assert_eq!(g.salvar(&fora, -180).unwrap(), (vec![], vec![id]));
}

fn arquivos(p: &Path) -> Vec<String> {
    let mut v: Vec<_> = fs::read_dir(p)
        .map(|l| l.map(|e| e.unwrap().file_name().into_string().unwrap()).collect())
        .unwrap_or_default();
    v.sort();
    v
}

#[tokio::test]
async fn guarda_versoes_e_recusa_gravacao_atrasada() {
    let (app, p) = montar();
    let (mut a, _) = Sessao::criar("Pessoa: Exemplo/1", &segredo()).unwrap();
    let id = cofre::novo_id().unwrap();
    let raiz = format!("/api/cofres/{id}");
    assert_eq!(pedir(&app, "GET", &raiz, b"").await.status, 404);

    let (v1, b1) = versao(&mut a, MS);
    assert_eq!(
        pedir(&app, "PUT", &format!("{raiz}/{v1}?base=nada"), &b1).await.status,
        404,
        "nunca esteve aqui"
    );
    assert_eq!(pedir(&app, "PUT", &format!("{raiz}/{v1}?base="), &b1).await.json()["copia"], true);
    // A resposta se perdeu e o aparelho repete.
    assert_eq!(pedir(&app, "PUT", &format!("{raiz}/{v1}?base="), &b1).await.status, 200);

    // Dois aparelhos partem da mesma versão.
    let (v2, b2) = versao(&mut a, MS + 60_000);
    let (v2b, b2b) = {
        let mut x = a.preparar("2026-12-24T03:20:00.000Z", "outro").unwrap();
        x.bytes = b2.clone();
        (Versao::nova(2, MS + 120_000).nome, x.bytes)
    };
    assert_eq!(pedir(&app, "PUT", &format!("{raiz}/{v2}?base={v1}"), &b2).await.status, 200);
    let r = pedir(&app, "PUT", &format!("{raiz}/{v2b}?base={v1}"), &b2b).await;
    assert_eq!((r.status, r.json()["versao"].as_str()), (409, Some(v2.as_str())));
    // Dizer que conhece a última não basta: a sequência precisa avançar.
    assert_eq!(pedir(&app, "PUT", &format!("{raiz}/{v2b}?base={v2}"), &b2b).await.status, 409);

    let l = pedir(&app, "GET", &raiz, b"").await.json();
    assert_eq!(l["versoes"], serde_json::json!([v2, v1]));
    assert_eq!(pedir(&app, "GET", &format!("{raiz}/{v1}"), b"").await.corpo, b1);
    let l = pedir(&app, "GET", "/api/cofres", b"").await.json();
    assert_eq!(l["cofres"], serde_json::json!([{ "id": id, "nome": "Pessoa: Exemplo/1", "versao": v2 }]));

    // As cópias de fora têm nome de gente e a data local.
    let pastas = arquivos(&p.0.join("copias"));
    assert_eq!(pastas, [format!("Pessoa Exemplo 1 ({})", &id[..8])]);
    let copias = arquivos(&p.0.join("copias").join(&pastas[0]));
    assert_eq!(copias, [format!("2026-12-24 00h13 - {v1}"), format!("2026-12-24 00h14 - {v2}")]);
    assert_eq!(fs::read(p.0.join("copias").join(&pastas[0]).join(&copias[1])).unwrap(), b2);

    // Religar não perde nada, e apagar deixa as cópias.
    let app = ligar(&p.0);
    assert_eq!(pedir(&app, "GET", &raiz, b"").await.status, 200);
    assert_eq!(pedir(&app, "DELETE", &raiz, b"").await.status, 204);
    assert_eq!(pedir(&app, "DELETE", &raiz, b"").await.status, 404);
    assert_eq!(pedir(&app, "GET", &raiz, b"").await.status, 404);
    assert!(arquivos(&p.0.join("dados")).is_empty());
    assert_eq!(arquivos(&p.0.join("copias").join(&pastas[0])).len(), 2);
}

#[tokio::test]
async fn gravacoes_ao_mesmo_tempo_so_uma_vence() {
    let (app, _p) = montar();
    let (mut a, _) = Sessao::criar("Pessoa", &segredo()).unwrap();
    let raiz = format!("/api/cofres/{}", cofre::novo_id().unwrap());
    let (v1, b1) = versao(&mut a, MS);
    pedir(&app, "PUT", &format!("{raiz}/{v1}?base="), &b1).await;
    let (_, b2) = versao(&mut a, MS);
    let tarefas: Vec<_> = (0..12)
        .map(|i| {
            let (app, b, uri) = (app.clone(), b2.clone(), format!("{raiz}/{}?base={v1}", Versao::nova(2, MS + i).nome));
            tokio::spawn(async move { pedir(&app, "PUT", &uri, &b).await.status })
        })
        .collect();
    let mut certas = 0;
    for t in tarefas {
        match t.await.unwrap() {
            200 => certas += 1,
            s => assert_eq!(s, 409),
        }
    }
    assert_eq!(certas, 1);
}

#[tokio::test]
async fn recusa_arquivo_danificado_e_nome_que_sai_da_pasta() {
    let (app, p) = montar();
    let (mut a, _) = Sessao::criar("Pessoa", &segredo()).unwrap();
    let id = cofre::novo_id().unwrap();
    let (v1, b1) = versao(&mut a, MS);
    let mut ruim = b1.clone();
    *ruim.last_mut().unwrap() ^= 1;
    let mut casos = vec![
        (format!("{id}/{v1}"), ruim),
        (format!("{id}/{v1}"), b"qualquer coisa".to_vec()),
        (format!("{id}/{}", Versao::nova(9, MS).nome), b1.clone()),
        (format!("{id}/1-{MS}.bgm"), b1.clone()),
        (format!("{id}/..%2f..%2fx.bgm"), b1.clone()),
        (format!("{}/{v1}", id.to_uppercase()), b1.clone()),
    ];
    casos.push((format!("..%2f{id}/{v1}"), b1));
    for (alvo, corpo) in casos {
        assert_eq!(
            pedir(&app, "PUT", &format!("/api/cofres/{alvo}?base="), &corpo).await.status,
            400,
            "{alvo}"
        );
    }
    assert!(arquivos(&p.0.join("dados")).is_empty());
    for uri in ["/../dados", "/%2e%2e/dados", "/leitores", "/app.js.br", "/nada"] {
        assert_eq!(pedir(&app, "GET", uri, b"").await.status, 404, "{uri}");
    }
}

#[tokio::test]
async fn senha_nova_vale_para_o_servidor_e_para_as_copias() {
    let (app, p) = montar();
    let (antiga, nova) = (segredo(), segredo());
    let (mut a, _) = Sessao::criar("Pessoa", &antiga).unwrap();
    let id = cofre::novo_id().unwrap();
    let raiz = format!("/api/cofres/{id}");
    let (v1, b1) = versao(&mut a, MS);
    pedir(&app, "PUT", &format!("{raiz}/{v1}?base="), &b1).await;
    a.trocar_senha(&antiga, &nova).unwrap();
    let b = a.reenvelopar(&b1).unwrap().unwrap();
    assert_eq!(pedir(&app, "PUT", &format!("{raiz}/{v1}/protecao"), &b).await.status, 204);

    let copia = p.0.join("copias").join(format!("Pessoa ({})", &id[..8]));
    let nome = arquivos(&copia).remove(0);
    for b in [
        pedir(&app, "GET", &format!("{raiz}/{v1}"), b"").await.corpo,
        fs::read(copia.join(nome)).unwrap(),
    ] {
        assert!(Sessao::abrir(&b, Segredo::Senha(&antiga)).is_err());
        assert!(Sessao::abrir(&b, Segredo::Senha(&nova)).is_ok());
    }
    // Outra versão não entra por este caminho, nem uma que não existe.
    let (v2, b2) = versao(&mut a, MS + 1);
    assert_eq!(pedir(&app, "PUT", &format!("{raiz}/{v1}/protecao"), &b2).await.status, 400);
    assert_eq!(pedir(&app, "PUT", &format!("{raiz}/{v2}/protecao"), &b2).await.status, 404);
}

#[tokio::test]
async fn pasta_de_copias_fora_do_ar_e_perda_dos_dados() {
    let (app, p) = montar();
    let (mut a, _) = Sessao::criar("Pessoa", &segredo()).unwrap();
    let id = cofre::novo_id().unwrap();
    let raiz = format!("/api/cofres/{id}");
    let copias = p.0.join("copias");
    fs::remove_dir(&copias).unwrap();
    fs::write(&copias, "ocupado").unwrap();
    let (v1, b1) = versao(&mut a, MS);
    let r = pedir(&app, "PUT", &format!("{raiz}/{v1}?base="), &b1).await;
    assert_eq!((r.status, &r.json()["copia"]), (200, &false.into()), "guarda mesmo assim e avisa");
    fs::remove_file(&copias).unwrap();
    fs::create_dir(&copias).unwrap();
    assert_eq!(
        pedir(&app, "GET", &raiz, b"").await.json()["copia"],
        true,
        "põe em dia quando a pasta volta"
    );

    // O Docker perdeu os dados e o aparelho manda de novo: a cópia antiga continua.
    fs::remove_dir_all(p.0.join("dados")).unwrap();
    let app = ligar(&p.0);
    let (v2, b2) = versao(&mut a, MS + 1);
    assert_eq!(pedir(&app, "PUT", &format!("{raiz}/{v2}?base="), &b2).await.status, 200);
    assert_eq!(arquivos(&copias.join(format!("Pessoa ({})", &id[..8]))).len(), 2);
}

#[tokio::test]
async fn outros_sites_nao_alcancam_os_cofres() {
    let (app, _p) = montar();
    let casos: [(&[(&str, &str)], StatusCode); 6] = [
        (&[("host", "localhost:4180"), ("x-boongo", "1")], StatusCode::OK),
        (
            &[("host", "localhost:4180"), ("x-boongo", "1"), ("origin", "https://dinheiro.exemplo.com")],
            StatusCode::OK,
        ),
        (&[("host", "localhost:4180")], StatusCode::FORBIDDEN),
        (
            &[("host", "localhost:4180"), ("x-boongo", "1"), ("origin", "https://outro.exemplo.com")],
            StatusCode::FORBIDDEN,
        ),
        (
            &[("host", "localhost:4180"), ("x-boongo", "1"), ("origin", "null")],
            StatusCode::FORBIDDEN,
        ),
        (&[("host", "outro.exemplo.com:4180"), ("x-boongo", "1")], StatusCode::FORBIDDEN),
    ];
    for (cab, esperado) in casos {
        assert_eq!(pedir_com(&app, "GET", "/api/cofres", b"", cab).await.status, esperado, "{cab:?}");
    }
    assert_eq!(pedir_com(&app, "GET", "/", b"", &[("host", "outro.exemplo.com")]).await.status, 403);
    let r = pedir_com(
        &app,
        "OPTIONS",
        "/api/cofres",
        b"",
        &[("host", "localhost:4180"), ("origin", "https://outro.exemplo.com")],
    )
    .await;
    assert!(r.status == 403 && !r.cab.contains_key("access-control-allow-origin"));
}

#[tokio::test]
async fn pelo_tunel_so_com_https_e_o_login_volta_ao_app() {
    let (app, _p) = montar();
    let de_fora = |proto| [("host", "dinheiro.exemplo.com"), ("x-boongo", "1"), ("x-forwarded-proto", proto)];
    let r = pedir_com(&app, "GET", "/api/cofres", b"", &de_fora("http")).await;
    assert_eq!((r.status, r.cab["location"].to_str().unwrap()), (308, "https://dinheiro.exemplo.com/"));
    let r = pedir_com(&app, "GET", "/api/cofres", b"", &de_fora("https")).await;
    assert!(r.status == 200 && r.cab.contains_key("strict-transport-security"));
    // Neste computador não há HTTPS: a regra deixaria o endereço local sem abrir.
    assert!(!pedir(&app, "GET", "/", b"").await.cab.contains_key("strict-transport-security"));
    // Endereço desconhecido não ganha um desvio.
    let outro = [("host", "outro.exemplo.com"), ("x-forwarded-proto", "http")];
    assert_eq!(pedir_com(&app, "GET", "/", b"", &outro).await.status, 403);
    let r = pedir_com(&app, "GET", "/entrar", b"", &de_fora("https")).await;
    assert_eq!(
        (r.status, r.cab["location"].to_str().unwrap(), r.cab["cache-control"].to_str().unwrap()),
        (303, "/", "no-store")
    );
}

#[tokio::test]
async fn entrega_o_app_com_regras_de_seguranca() {
    let (app, _p) = montar();
    let r = pedir(&app, "GET", "/", b"").await;
    let regras = r.cab["content-security-policy"].to_str().unwrap();
    // Um trecho escrito na página é autorizado; o que vem de arquivo, não precisa.
    assert!(
        regras.contains("default-src 'none'") && regras.matches("sha256-").count() == 1,
        "{regras}"
    );
    assert_eq!(r.cab["x-content-type-options"], "nosniff");
    let br = [("host", "localhost:4180"), ("accept-encoding", "gzip, br")];
    let r = pedir_com(&app, "GET", "/app.js", b"", &br).await;
    assert_eq!(
        (r.corpo.as_slice(), r.cab["content-encoding"].to_str().unwrap()),
        (&b"compactado"[..], "br")
    );
    let r = pedir(&app, "GET", "/app.js", b"").await;
    assert_eq!(r.corpo, b"original");
    let etag = r.cab["etag"].to_str().unwrap().to_string();
    let r = pedir_com(&app, "GET", "/app.js", b"", &[("host", "localhost:4180"), ("if-none-match", &etag)]).await;
    assert_eq!((r.status, r.corpo.len()), (304, 0));
    assert_eq!(
        pedir(&app, "GET", "/leitores/x.mjs", b"").await.cab["content-type"],
        "text/javascript; charset=utf-8"
    );
    assert_eq!(pedir(&app, "POST", "/", b"").await.status, 405);
    assert_eq!(pedir_com(&app, "GET", "/saude", b"", &[("host", "127.0.0.1")]).await.corpo, b"ok");
}

#[tokio::test]
async fn claude_conversa_pelo_canal_e_diz_quando_nao_esta() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let (app, p) = montar();
    let (chave, canal) = (("x-boongo", "1"), p.0.join("claude.sock"));
    let host = ("host", "localhost:4180");
    let r = pedir_com(&app, "GET", "/api/claude", b"", &[host, chave]).await;
    assert_eq!((r.status, r.json()["situacao"].as_str()), (200, Some("desligado")));
    // Sobra do contêiner desligado.
    drop(tokio::net::UnixListener::bind(&canal).unwrap());
    assert_eq!(
        pedir_com(&app, "POST", "/api/claude", b"1| a", &[host, chave]).await.json()["situacao"],
        "desligado"
    );
    fs::remove_file(&canal).unwrap();

    let ouvinte = tokio::net::UnixListener::bind(&canal).unwrap();
    let outro = tokio::spawn(async move {
        let mut recebidos = vec![];
        for resposta in [
            r#"{"situacao":"pronto"}"#,
            r#"{"situacao":"lida","leitura":{"total":"1,00"}}"#,
            "isto não é JSON",
        ] {
            let (mut s, _) = ouvinte.accept().await.unwrap();
            let mut t = String::new();
            s.read_to_string(&mut t).await.unwrap();
            recebidos.push(t);
            s.write_all(resposta.as_bytes()).await.unwrap();
        }
        recebidos
    });
    assert_eq!(
        pedir_com(&app, "GET", "/api/claude", b"", &[host, chave]).await.json()["situacao"],
        "pronto"
    );
    let r = pedir_com(&app, "POST", "/api/claude", b"1| a", &[host, chave]).await;
    assert_eq!(r.json()["leitura"]["total"], "1,00");
    assert_eq!(
        pedir_com(&app, "POST", "/api/claude", b"1| b", &[host, chave]).await.json()["situacao"],
        "falhou"
    );
    assert_eq!(outro.await.unwrap(), ["", "1| a", "1| b"]);

    // Outro site, texto vazio e texto grande demais nem chegam ao Claude.
    assert_eq!(pedir_com(&app, "POST", "/api/claude", b"1| a", &[host]).await.status, 403);
    assert_eq!(pedir_com(&app, "POST", "/api/claude", b" ", &[host, chave]).await.status, 400);
    assert_eq!(
        pedir_com(&app, "POST", "/api/claude", &vec![b'a'; servidor::claude::LIMITE + 1], &[host, chave])
            .await
            .status,
        413
    );
}

#[tokio::test]
async fn caixa_de_entrada_guarda_sem_ler_e_nao_repete() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use sha2::{Digest, Sha256};
    let (app, p) = montar();
    let (mut s, _) = Sessao::criar("Pessoa Exemplo", &segredo()).unwrap();
    let id = cofre::novo_id().unwrap();
    let raiz = format!("/api/cofres/{id}");
    let caixa = format!("{raiz}/entrada");
    let chave = |n: u8| [&[4u8][..], &[n; 64]].concat();
    let envelope = |chave: &[u8], corpo: &[u8]| [b"BGE1", &Sha256::digest(chave)[..8], &[4; 65], corpo].concat();
    let (um, dois) = ("a".repeat(32), "b".repeat(32));
    let item = |n: &str| format!("{caixa}/{n}");

    // Sem cofre ou sem a pessoa ter ligado, nada entra.
    assert_eq!(pedir(&app, "PUT", &caixa, &chave(1)).await.status, 404);
    let (v1, b1) = versao(&mut s, MS);
    assert_eq!(pedir(&app, "PUT", &format!("{raiz}/{v1}?base="), &b1).await.status, 200);
    let fechado = envelope(&chave(1), &[7; 40]);
    assert_eq!(pedir(&app, "PUT", &item(&um), &fechado).await.status, 404);
    assert_eq!(
        pedir(&app, "GET", &caixa, b"").await.json(),
        serde_json::json!({ "chave": null, "itens": [] })
    );

    assert_eq!(pedir(&app, "PUT", &caixa, b"curta").await.status, 400);
    assert_eq!(pedir(&app, "PUT", &caixa, &chave(1)).await.status, 204);
    assert_eq!(pedir(&app, "GET", &caixa, b"").await.json()["chave"], STANDARD.encode(chave(1)));

    // Aberto, com nome estranho ou para outra chave: recusa.
    assert_eq!(pedir(&app, "PUT", &item(&um), b"{\"gasto\":{}}").await.status, 400);
    assert_eq!(
        pedir(&app, "PUT", &item(&um), &envelope(&chave(1), &[7; 16])).await.status,
        400,
        "sem conteudo"
    );
    for ruim in ["A".repeat(32), "abc".into(), "chave".into(), "..%2F..%2Fx".into()] {
        assert_eq!(pedir(&app, "PUT", &item(&ruim), &fechado).await.status, 400, "{ruim}");
    }
    assert_eq!(pedir(&app, "PUT", &item(&um), &envelope(&chave(2), &[7; 40])).await.status, 409);

    assert_eq!(pedir(&app, "PUT", &item(&um), &fechado).await.status, 201);
    assert_eq!(
        pedir(&app, "PUT", &item(&um), &envelope(&chave(1), &[8; 40])).await.status,
        200,
        "repetida"
    );
    assert_eq!(pedir(&app, "GET", &item(&um), b"").await.corpo, fechado);
    assert_eq!(pedir(&app, "PUT", &item(&dois), &fechado).await.status, 201);
    assert_eq!(pedir(&app, "GET", &caixa, b"").await.json()["itens"].as_array().unwrap().len(), 2);

    // Tratada: some da lista, mas a mesma mensagem não volta.
    assert_eq!(pedir(&app, "DELETE", &item(&um), b"").await.status, 204);
    assert_eq!(pedir(&app, "GET", &item(&um), b"").await.status, 404);
    assert_eq!(pedir(&app, "PUT", &item(&um), &fechado).await.status, 200);
    let l = pedir(&app, "GET", &caixa, b"").await.json();
    assert_eq!(
        (l["itens"].as_array().unwrap().len(), l["itens"][0]["id"].as_str()),
        (1, Some(dois.as_str()))
    );

    // A caixa não atrapalha as versões do cofre, e outros sites não chegam nela.
    assert_eq!(pedir(&app, "GET", &raiz, b"").await.json()["versoes"], serde_json::json!([v1]));
    assert_eq!(
        pedir_com(&app, "PUT", &item(&dois), &fechado, &[("host", "localhost:4180")]).await.status,
        403
    );
    let grande = envelope(&chave(1), &vec![1; 26 << 20]);
    assert_eq!(pedir(&app, "PUT", &item(&"c".repeat(32)), &grande).await.status, 413);

    // Continua depois de religar o servidor; desligar apaga tudo o que esperava.
    let app = ligar(&p.0);
    assert_eq!(pedir(&app, "GET", &caixa, b"").await.json()["itens"].as_array().unwrap().len(), 1);
    assert_eq!(pedir(&app, "DELETE", &caixa, b"").await.status, 204);
    assert_eq!(pedir(&app, "GET", &caixa, b"").await.json()["chave"], serde_json::Value::Null);
    assert_eq!(pedir(&app, "GET", &item(&dois), b"").await.status, 404);
    assert_eq!(pedir(&app, "GET", &format!("{raiz}/{v1}"), b"").await.corpo, b1);
}
