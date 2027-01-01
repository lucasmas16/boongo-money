use servidor::{claude, guarda::Guarda, rotas, site::Site, Servidor};
use std::{
    env,
    error::Error,
    io::{Read, Write},
    net::TcpStream,
    path::PathBuf,
    time::Duration,
};

fn porta() -> u16 {
    env::var("BOONGO_PORTA").ok().and_then(|p| p.parse().ok()).unwrap_or(8080)
}

/// `servidor saude`: usado pelo Docker, porque a imagem não tem outros programas.
fn saude() -> Result<bool, Box<dyn Error>> {
    let mut c = TcpStream::connect(("127.0.0.1", porta()))?;
    c.set_read_timeout(Some(Duration::from_secs(3)))?;
    c.write_all(b"GET /saude HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n")?;
    let mut r = String::new();
    c.read_to_string(&mut r)?;
    Ok(r.starts_with("HTTP/1.1 200"))
}

/// `servidor pastas`: diz qual pasta não aceita gravação. Sem isto, a falta de permissão só apareceria ao salvar.
fn pastas_com_falha(pastas: [PathBuf; 2]) -> Vec<String> {
    let grava = |p: &PathBuf| {
        let teste = p.join(".boongo-teste");
        std::fs::write(&teste, b"ok").and_then(|()| std::fs::remove_file(&teste)).is_ok()
    };
    pastas.iter().filter(|p| !grava(p)).map(|p| p.display().to_string()).collect()
}

/// "-0300" em minutos.
fn fuso(texto: &str) -> i64 {
    let n: i64 = texto.parse().unwrap_or(0);
    n / 100 * 60 + n % 100
}

/// Termina os pedidos em andamento quando o Docker manda parar.
async fn parar() {
    #[cfg(unix)]
    if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
        tokio::select! { _ = s.recv() => {}, _ = tokio::signal::ctrl_c() => {} }
        return;
    }
    let _ = tokio::signal::ctrl_c().await;
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    if env::args().nth(1).as_deref() == Some("saude") {
        std::process::exit(if saude().unwrap_or(false) { 0 } else { 1 });
    }
    let pasta = |nome: &str, padrao: &str| PathBuf::from(env::var(nome).unwrap_or_else(|_| padrao.into()));
    let canal = pasta("BOONGO_CANAL", "/canal/claude.sock");
    if env::args().nth(1).as_deref() == Some("claude") {
        tokio::select! { r = claude::servir(&canal) => r?, _ = parar() => {} }
        return Ok(());
    }
    let (dados, copias) = (pasta("BOONGO_DADOS", "/dados"), pasta("BOONGO_COPIAS", "/copias"));
    if env::args().nth(1).as_deref() == Some("pastas") {
        let falhas = pastas_com_falha([dados, copias]);
        println!("{}", falhas.join("\n"));
        std::process::exit(if falhas.is_empty() { 0 } else { 1 });
    }
    // `servidor salvar -0300`: põe em /salvar um arquivo por cofre. Sai com 4 se não houver cofre.
    if env::args().nth(1).as_deref() == Some("salvar") {
        let hora = fuso(&env::args().nth(2).unwrap_or_default());
        let (salvos, falhas) = Guarda::nova(dados, None)?.salvar(&pasta("BOONGO_SALVAR", "/salvar"), hora)?;
        std::process::exit(match (salvos.len(), falhas.len()) {
            (0, 0) => 4,
            (_, 0) => 0,
            _ => 1,
        });
    }
    let s = Servidor {
        canal,
        whatsapp: env::var("BOONGO_WHATSAPP").is_ok_and(|v| v == "sim"),
        guarda: Guarda::nova(dados, Some(copias))?,
        site: Site::ler(&pasta("BOONGO_SITE", "/site"))?,
        enderecos: env::var("BOONGO_ENDERECOS")
            .unwrap_or_else(|_| "localhost:4180".into())
            .split(',')
            .map(|e| e.trim().to_string())
            .filter(|e| !e.is_empty())
            .collect(),
    };
    let ouvinte = tokio::net::TcpListener::bind(("0.0.0.0", porta())).await?;
    println!("BoongoMoney no ar em {}", s.enderecos.join(", "));
    axum::serve(ouvinte, rotas(s)).with_graceful_shutdown(parar()).await?;
    Ok(())
}
