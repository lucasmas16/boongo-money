//! Conversa com o servidor, que guarda as versões cifradas e as passa para os outros aparelhos.
//! Sem servidor no endereço, o app funciona só com o que está no navegador.
use crate::{
    app::{usar_app, Ligacao},
    guarda::{self, Resumo},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use cofre::{bgm, Erro};
use dioxus::prelude::*;
use nucleo::{
    arquivo::{
        claude::{Citado, Resposta},
        Tipo,
    },
    dinheiro::formatar,
    sincronia::Passo,
    versoes::Versao,
};
use serde_json::Value;

/// Consultas são rápidas; com o servidor desligado, a pessoa não pode ficar esperando.
const ESPERA: f64 = 5_000.0;
const ESPERA_ARQUIVO: f64 = 60_000.0;
/// O Claude costuma levar alguns segundos, e o servidor desiste antes disto.
const ESPERA_CLAUDE: f64 = 180_000.0;

fn sem_conexao() -> Erro {
    Erro::Falha("Sem conexão com o servidor.".into())
}

pub fn fora(e: &Erro) -> bool {
    *e == sem_conexao()
}

fn entrada_vencida() -> Erro {
    Erro::Falha("Sua entrada pela internet venceu. Entre de novo para falar com o servidor.".into())
}

pub fn vencida(e: &Erro) -> bool {
    *e == entrada_vencida()
}

fn recusa(situacao: u16) -> Erro {
    match situacao {
        401 => entrada_vencida(),
        // Os 5xx acima de 501 vêm de quem está no caminho, quando o servidor está desligado.
        0 | 502..=599 => sem_conexao(),
        n => Erro::Falha(format!("O servidor não conseguiu atender ao pedido ({n}).")),
    }
}

fn textos(v: &Value) -> Vec<String> {
    v.as_array().into_iter().flatten().filter_map(|x| Some(x.as_str()?.to_string())).collect()
}

/// Os cofres que estão no servidor, se há um servidor neste endereço e se ele recebe pelo WhatsApp.
pub async fn cofres() -> (Ligacao, Vec<Resumo>, bool) {
    let (situacao, corpo) = guarda::pedir("GET", "cofres", None, ESPERA).await;
    let resposta: Option<Value> = serde_json::from_slice(&corpo).ok().filter(|v: &Value| v["app"] == "boongomoney");
    match resposta {
        Some(v) if situacao == 200 => {
            let l = v["cofres"].as_array().into_iter().flatten().filter_map(|c| {
                Some(Resumo {
                    id: c["id"].as_str()?.into(),
                    nome: c["nome"].as_str()?.into(),
                    salvo_ms: Versao::ler(c["versao"].as_str()?)?.ms as f64,
                })
            });
            (Ligacao::Certa { copia: true }, l.collect(), v["whatsapp"] == true)
        }
        // Outra coisa responde aqui: é só a página do app, sem servidor.
        _ if situacao == 401 => (Ligacao::Vencida, vec![], false),
        _ if matches!(situacao, 200 | 404) => (Ligacao::Sem, vec![], false),
        _ => (Ligacao::Fora, vec![], false),
    }
}

/// Junta os cofres do aparelho e do servidor, com a data da versão mais nova.
pub fn juntar(mut aqui: Vec<Resumo>, la: Vec<Resumo>) -> Vec<Resumo> {
    for c in la {
        match aqui.iter_mut().find(|a| a.id == c.id) {
            Some(a) if a.salvo_ms < c.salvo_ms => *a = c,
            Some(_) => {}
            None => aqui.push(c),
        }
    }
    guarda::por_ultimo(&mut aqui);
    aqui
}

/// Versões de um cofre no servidor e se a pasta de cópias está em dia. Vazia quando o cofre não está lá.
pub async fn versoes(id: &str) -> Result<(Vec<String>, bool), Erro> {
    match guarda::pedir("GET", &format!("cofres/{id}?fuso={}", guarda::fuso()), None, ESPERA).await {
        (200, b) => {
            let v: Value = serde_json::from_slice(&b).map_err(|_| recusa(200))?;
            Ok((textos(&v["versoes"]), v["copia"] != false))
        }
        (404, _) => Ok((vec![], true)),
        (s, _) => Err(recusa(s)),
    }
}

/// Uma versão inteira, já conferida.
pub async fn ler(id: &str, versao: &str) -> Result<Vec<u8>, Erro> {
    match guarda::pedir("GET", &format!("cofres/{id}/{versao}"), None, ESPERA_ARQUIVO).await {
        (200, b) => bgm::validar(&b).map(drop).map(|_| b),
        (s, _) => Err(recusa(s)),
    }
}

/// `Ok(None)`: o servidor já não tem a versão sobre a qual esta foi feita.
pub async fn enviar(id: &str, versao: &str, base: &str, bytes: &[u8]) -> Result<Option<bool>, Erro> {
    let caminho = format!("cofres/{id}/{versao}?base={base}&fuso={}", guarda::fuso());
    match guarda::pedir("PUT", &caminho, Some(bytes), ESPERA_ARQUIVO).await {
        (200, b) => Ok(Some(serde_json::from_slice::<Value>(&b).map_or(true, |v| v["copia"] != false))),
        (404 | 409, _) => Ok(None),
        (s, _) => Err(recusa(s)),
    }
}

/// Passa as versões do servidor, e as cópias dele, para a senha e a frase de agora.
pub async fn reproteger(id: &str, sessao: &std::cell::RefCell<cofre::Sessao>) -> Result<(), Erro> {
    for v in versoes(id).await?.0 {
        let Ok(b) = ler(id, &v).await else { continue };
        let nova = sessao.borrow().reenvelopar(&b);
        if let Ok(Some(b)) = nova {
            match guarda::pedir("PUT", &format!("cofres/{id}/{v}/protecao"), Some(&b), ESPERA_ARQUIVO)
                .await
                .0
            {
                204 | 404 => {}
                s => return Err(recusa(s)),
            }
        }
    }
    Ok(())
}

fn feito(situacao: u16) -> Result<(), Erro> {
    match situacao {
        200..=299 | 404 => Ok(()),
        s => Err(recusa(s)),
    }
}

/// A chave pública que o servidor entrega a quem envia e os itens que esperam por conferência.
pub async fn entrada(id: &str) -> Result<(Option<Vec<u8>>, Vec<String>), Erro> {
    let (s, b) = guarda::pedir("GET", &format!("cofres/{id}/entrada"), None, ESPERA).await;
    if s != 200 {
        return Err(recusa(s));
    }
    let v: Value = serde_json::from_slice(&b).map_err(|_| recusa(200))?;
    let itens = v["itens"].as_array().into_iter().flatten();
    Ok((
        v["chave"].as_str().and_then(|c| STANDARD.decode(c).ok()),
        itens.filter_map(|i| Some(i["id"].as_str()?.to_string())).collect(),
    ))
}

pub async fn ligar_entrada(id: &str, chave: &[u8]) -> Result<(), Erro> {
    feito(guarda::pedir("PUT", &format!("cofres/{id}/entrada"), Some(chave), ESPERA).await.0)
}

pub async fn desligar_entrada(id: &str) -> Result<(), Erro> {
    feito(guarda::pedir("DELETE", &format!("cofres/{id}/entrada"), None, ESPERA).await.0)
}

/// `None` se outro aparelho acabou de tratar o item.
pub async fn ler_item(id: &str, item: &str) -> Result<Option<Vec<u8>>, Erro> {
    match guarda::pedir("GET", &format!("cofres/{id}/entrada/{item}"), None, ESPERA_ARQUIVO).await {
        (200, b) => Ok(Some(b)),
        (404, _) => Ok(None),
        (s, _) => Err(recusa(s)),
    }
}

pub async fn tratar_item(id: &str, item: &str) -> Result<(), Erro> {
    feito(guarda::pedir("DELETE", &format!("cofres/{id}/entrada/{item}"), None, ESPERA).await.0)
}

async fn claude(metodo: &str, texto: Option<&str>, espera: f64) -> Value {
    let (s, b) = guarda::pedir(metodo, "claude", texto.map(str::as_bytes), espera).await;
    let v = (s == 200).then(|| serde_json::from_slice(&b).ok()).flatten();
    v.unwrap_or_default()
}

/// Há um Claude ligado a este servidor, com a conta de alguém.
pub async fn claude_pronto() -> bool {
    claude("GET", None, 25_000.0).await["situacao"] == "pronto"
}

/// O que o Claude disse de cada linha. Quem confere é `nucleo::arquivo::claude::montar`.
pub async fn ler_com_claude(linhas: &[String]) -> Result<Resposta, String> {
    let v = claude("POST", Some(&linhas.join("\n")), ESPERA_CLAUDE).await;
    let l = &v["leitura"];
    let texto = |v: &Value| v.as_str().map(String::from);
    let numero = |v: &Value| v.as_u64().unwrap_or(0) as usize;
    match v["situacao"].as_str() {
        Some("lida") => {}
        Some("sem-login") => return Err("O login do Claude neste servidor venceu. No computador, rode “npm run novo:claude -- entrar”.".into()),
        Some("sem-cota") => return Err("O limite de uso do plano do Claude acabou por enquanto. Tente mais tarde.".into()),
        Some("desligado") => return Err("O Claude não está ligado neste servidor.".into()),
        _ => return Err("O Claude não conseguiu ler esta fatura. Tente de novo.".into()),
    }
    let citado = |c: &Value| {
        Some(Citado {
            linha: numero(&c["linha"]),
            tipo: match c["tipo"].as_str()? {
                "compra" => Tipo::Compra,
                "encargo" => Tipo::Encargo,
                "estorno" => Tipo::Estorno,
                "pagamento" => Tipo::Pagamento,
                _ => return None,
            },
            data: texto(&c["data"]),
            descricao: texto(&c["descricao"])?,
            valor: texto(&c["valor"])?,
            parcela: texto(&c["parcela"]),
        })
    };
    let lancamentos: Option<Vec<_>> = l["lancamentos"].as_array().map(|x| x.iter().map(citado).collect()).unwrap_or_default();
    Ok(Resposta {
        vencimento: texto(&l["vencimento"]).unwrap_or_default(),
        total: texto(&l["total"]).unwrap_or_default(),
        total_linha: numero(&l["total_linha"]),
        anterior: texto(&l["anterior"]).map(|v| (v, numero(&l["anterior_linha"]))),
        lancamentos: lancamentos.ok_or("O Claude não conseguiu ler esta fatura. Tente de novo.")?,
    })
}

pub async fn apagar(id: &str) -> Result<(), Erro> {
    match guarda::pedir("DELETE", &format!("cofres/{id}"), None, ESPERA).await.0 {
        204 | 404 => Ok(()),
        0 | 502..=599 => Err(Erro::Falha("Sem conexão com o servidor. O cofre não foi apagado.".into())),
        s => Err(recusa(s)),
    }
}

pub fn decidir(aqui: &[Versao], id: &str, la: &[String]) -> Passo {
    let aqui: Vec<_> = aqui.iter().map(|v| v.nome.clone()).collect();
    nucleo::sincronia::decidir(&aqui, guarda::base(id).as_deref(), la)
}

/// Antes de pedir a chave: se só o servidor mudou, a versão dele já entra. Sem conexão, abre a deste aparelho.
pub async fn antes_de_abrir(id: &str) -> Result<(), Erro> {
    let aqui = guarda::versoes(id).await?;
    let la = match versoes(id).await {
        Ok((la, _)) => la,
        Err(_) if !aqui.is_empty() => return Ok(()),
        Err(e) if vencida(&e) => return Err(e),
        Err(_) => {
            return Err(Erro::Falha(
                "Sem conexão com o servidor, e este cofre ainda não foi aberto neste aparelho.".into(),
            ))
        }
    };
    let Passo::Trazer(v) = decidir(&aqui, id, &la) else {
        if aqui.is_empty() {
            return Err(Erro::Falha("Este cofre foi apagado em outro aparelho.".into()));
        }
        return Ok(());
    };
    match ler(id, &v).await {
        Ok(nova) => guarda::receber(id, &v, &nova).await,
        // A conexão caiu no meio: abre a deste aparelho.
        Err(_) if !aqui.is_empty() => Ok(()),
        Err(e) => Err(e),
    }
}

/// O que a pessoa precisa saber para escolher entre as duas versões.
#[derive(Clone, PartialEq)]
pub struct Escolha {
    pub versao: Versao,
    la: String,
    aqui: String,
    /// Onde está a diferença e o que é.
    diferencas: Vec<(&'static str, Vec<String>)>,
    /// A chave do cofre mudou no outro aparelho, então os dados daqui não podem ir por cima.
    so_a_de_la: bool,
}

/// Os primeiros da lista; os outros viram um número.
fn resumir(mut l: Vec<String>) -> Vec<String> {
    const CABEM: usize = 4;
    if l.len() > CABEM + 1 {
        let sobra = l.len() - CABEM;
        l.truncate(CABEM);
        l.push(format!("e mais {sobra}"));
    }
    l
}

pub fn escolha(versao: Versao, sessao: &cofre::Sessao, aqui_ms: f64, bytes: &[u8]) -> Escolha {
    let copia = sessao.ler_copia(bytes, None);
    let d = copia.as_ref().ok().and_then(|c| sessao.comparar(c).ok()).unwrap_or_default();
    let com_valor = |l: Vec<(String, i64)>| l.into_iter().map(|(n, v)| format!("{n}, {}", formatar(v))).collect();
    let mudaram = d
        .mudaram
        .into_iter()
        .map(|(n, a, l)| {
            if a == l {
                format!("{n}, {}", formatar(a))
            } else {
                format!("{n}: {} aqui, {} no servidor", formatar(a), formatar(l))
            }
        })
        .collect();
    let mut diferencas = vec![
        ("Só neste aparelho", resumir(com_valor(d.so_na_primeira))),
        ("Só no servidor", resumir(com_valor(d.so_na_segunda))),
        ("Diferentes nos dois", resumir(mudaram)),
    ];
    if d.outros {
        diferencas.push(("Também mudou", vec!["Cartões, faturas, contas, metas ou categorias".into()]));
    }
    diferencas.retain(|x| !x.1.is_empty());
    Escolha {
        la: guarda::data(versao.ms as f64),
        aqui: guarda::data(aqui_ms),
        so_a_de_la: copia.is_err(),
        diferencas,
        versao,
    }
}

/// O login da Cloudflare, na frente do servidor, venceu. O app continua com o que está neste aparelho.
#[component]
pub fn EntradaVencida() -> Element {
    let app = usar_app();
    rsx! {
        div { class: "caixa", role: "status",
            p { "Sua entrada pela internet venceu. O que você fizer fica neste aparelho e é enviado depois que você entrar." }
            // Só sai da página com tudo gravado.
            button { onclick: move |_| async move { if app.salvar().await { guarda::entrar_de_novo() } }, "Entrar de novo" }
        }
    }
}

/// Situação com o servidor, mostrada só quando a pessoa precisa saber.
#[component]
pub fn FaixaDoServidor() -> Element {
    let app = usar_app();
    let mut ocupado = use_signal(|| false);
    let ligacao = (app.ligacao)();
    match ligacao {
        Ligacao::Sem | Ligacao::Certa { copia: true } => rsx! {},
        Ligacao::Certa { copia: false } => rsx! {
            div { class: "caixa", role: "status", p { "O cofre está salvo no servidor, mas a cópia na pasta do computador falhou. O app tenta de novo sozinho." } }
        },
        Ligacao::Fora => rsx! {
            p { class: "ligacao", role: "status", "Sem conexão com o servidor. O que você fizer fica neste aparelho e é enviado depois." }
        },
        Ligacao::Vencida => rsx! { EntradaVencida {} },
        Ligacao::Recusou(e) => rsx! {
            div { class: "caixa erro", role: "alert", p { "{e} O que você fez está salvo neste aparelho, e o app tenta enviar de novo." } }
        },
        Ligacao::Conflito(c) => rsx! {
            section { class: "cartao conflito", role: "alert",
                h2 { "Este cofre mudou em dois aparelhos" }
                dl { class: "detalhe",
                    dt { "Salvo neste aparelho" } dd { "{c.aqui}" }
                    dt { "Salvo no servidor" } dd { "{c.la}" }
                }
                for (onde, l) in &c.diferencas {
                    h3 { "{onde}" }
                    ul { for (i, x) in l.iter().enumerate() { li { key: "{i}", "{x}" } } }
                }
                if c.so_a_de_la {
                    p { "A frase de recuperação também foi trocada no outro aparelho, por isso só dá para usar a versão do servidor. Se precisar do que está aqui, baixe antes uma cópia em “Cópias e versões”." }
                } else {
                    p { "Escolha qual vai valer. A outra continua em “Versões guardadas”." }
                }
                div { class: "botoes",
                    button { class: "opcao", disabled: ocupado(), onclick: { let c = c.clone(); move |_| { let c = c.clone(); async move { ocupado.set(true); app.usar_do_servidor(c).await; ocupado.set(false); } } }, "Usar a do servidor" }
                    if !c.so_a_de_la {
                        button { class: "opcao", disabled: ocupado(), onclick: { let c = c.clone(); move |_| { let c = c.clone(); async move { ocupado.set(true); app.usar_deste_aparelho(c).await; ocupado.set(false); } } }, "Usar a deste aparelho" }
                    }
                }
            }
        },
        Ligacao::Sumiu => rsx! {
            section { class: "cartao conflito", role: "alert",
                h2 { "Este cofre não está mais no servidor" }
                p { "Ele foi apagado em outro aparelho ou os dados do servidor se perderam. Aqui ele continua inteiro." }
                div { class: "botoes",
                    button { class: "opcao", disabled: ocupado(), onclick: move |_| async move { ocupado.set(true); app.devolver_ao_servidor().await; ocupado.set(false); }, "Guardar no servidor de novo" }
                }
                p { class: "nota", "Para tirar também deste aparelho, use “Apagar este cofre” em “Cofre e senha”." }
            }
        },
    }
}
