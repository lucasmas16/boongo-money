//! O que chegou pelo WhatsApp: buscar, abrir com a chave do cofre e mostrar para a pessoa aceitar ou não.
use crate::{
    app::{usar_app, Aberto, App, Ligacao},
    cofre_tela::Aba,
    guarda,
    lancar::Folha,
    servidor,
};
use cofre::{
    entrada::{self, Conteudo, Dados, Proposta, Recebido},
    Erro,
};
use dioxus::prelude::*;
use gloo_timers::future::TimeoutFuture;
use nucleo::{dinheiro::formatar, mes::curta};
use std::rc::Rc;

/// O item só sai do servidor depois disto, para "Desfazer" ainda encontrar o que devolver.
const ESPERA_APAGAR: i64 = 60;

#[derive(Clone, PartialEq)]
pub struct Chegou {
    id: String,
    /// Sem conteúdo, o texto diz por que não abriu.
    lido: Rc<Result<Recebido, String>>,
}

/// Um arquivo recebido, a caminho da importação.
#[derive(Clone, PartialEq)]
pub struct Trazido {
    pub item: String,
    pub nome: String,
    pub bytes: Rc<Vec<u8>>,
}

/// A vez de falar com a caixa de entrada: uma conversa por aparelho. Devolvida até se a tela sair no meio.
struct Vez(Signal<bool>);

impl Vez {
    async fn esperar(mut conferindo: Signal<bool>) -> Self {
        while *conferindo.peek() {
            TimeoutFuture::new(30).await;
        }
        conferindo.set(true);
        Self(conferindo)
    }
}

impl Drop for Vez {
    fn drop(&mut self) {
        self.0.set(false);
    }
}

/// Chamada quando o cofre deste aparelho e o do servidor estão iguais. Sem conexão, fica para a próxima.
pub fn buscar(mut app: App, a: Rc<Aberto>) {
    if *app.conferindo.peek() || a.sessao.borrow().pendente() {
        return;
    }
    let lidos = {
        let s = a.sessao.borrow();
        let c = s.banco().conexao();
        entrada::chaves(c).and_then(|k| Ok((k, entrada::tratados(c)?)))
    };
    let Ok((Some(chaves), tratados)) = lidos else {
        if !app.caixa.peek().is_empty() {
            app.caixa.set(vec![]);
        }
        return;
    };
    app.conferindo.set(true);
    let vez = Vez(app.conferindo);
    dioxus::core::spawn_forever(async move {
        let _vez = vez;
        let _ = trazer(app, &a, &chaves, &tratados).await;
    });
}

async fn trazer(mut app: App, a: &Rc<Aberto>, k: &entrada::Chaves, tratados: &[(String, i64)]) -> Result<(), Erro> {
    let (chave, ids) = servidor::entrada(&a.id).await?;
    if chave.as_ref() != Some(&k.publica) {
        servidor::ligar_entrada(&a.id, &k.publica).await?;
    }
    let mut itens: Vec<_> = app.caixa.peek().iter().filter(|i| ids.contains(&i.id)).cloned().collect();
    for id in ids {
        match tratados.iter().find(|t| t.0 == id) {
            Some((_, idade)) if *idade > ESPERA_APAGAR => {
                servidor::tratar_item(&a.id, &id).await?;
                itens.retain(|i| i.id != id);
            }
            _ if itens.iter().any(|i| i.id == id) => {}
            _ => {
                let Some(b) = servidor::ler_item(&a.id, &id).await? else { continue };
                let lido = match guarda::abrir_item(k, &a.id, &id, &b).await {
                    Some(b) => entrada::ler(&b).map_err(|e| e.to_string()),
                    None => Err("Este item foi fechado com outra chave e não abre mais. Mande de novo pelo WhatsApp.".into()),
                };
                itens.push(Chegou { id, lido: Rc::new(lido) });
            }
        }
    }
    // O cofre pode ter sido bloqueado no meio: o que foi aberto não fica na memória.
    if app.e_este(a) && *app.caixa.peek() != itens {
        app.caixa.set(itens);
    }
    Ok(())
}

/// O que ainda espera por uma decisão.
fn esperando(app: &App) -> Vec<Chegou> {
    let caixa = app.caixa.read().clone();
    if caixa.is_empty() {
        return caixa;
    }
    let feitos = app.consultar(entrada::tratados).unwrap_or_default();
    caixa.into_iter().filter(|i| !feitos.iter().any(|f| f.0 == i.id)).collect()
}

/// Nas páginas principais, avisa que há algo esperando.
#[component]
pub fn AvisoDaEntrada(ir: EventHandler<Aba>) -> Element {
    let n = esperando(&usar_app()).len();
    if n == 0 {
        return rsx! {};
    }
    rsx! {
        div { class: "caixa", role: "status",
            p { if n == 1 { "1 item do WhatsApp para conferir." } else { "{n} itens do WhatsApp para conferir." } }
            button { onclick: move |_| ir.call(Aba::Conferir), "Conferir" }
        }
    }
}

fn registrar(mut app: App, texto: String, f: impl FnOnce(&cofre::Conexao) -> Result<(), Erro>) {
    if let Err(e) = app.registrar(texto, f) {
        app.aviso.set(Some(e.to_string()));
    }
}

/// Aparece se o servidor tem uma ponte ou se este cofre já recebe, mesmo aberto sem conexão.
pub fn visivel(app: &App) -> bool {
    (app.whatsapp)() || recebe(app)
}

fn recebe(app: &App) -> bool {
    app.consultar(|c| Ok(entrada::chaves(c)?.is_some())).unwrap_or(false)
}

#[component]
pub fn PaginaConferir(ir: EventHandler<Aba>) -> Element {
    let app = usar_app();
    let ligada = recebe(&app);
    rsx! {
        h2 { class: "so-leitor", "WhatsApp" }
        if !ligada { Ligar {} } else {
            ParaConferir { ir }
            Desligar {}
        }
    }
}

#[component]
fn ParaConferir(ir: EventHandler<Aba>) -> Element {
    let app = usar_app();
    let itens = esperando(&app);
    let propostas = app
        .consultar(|c| {
            let propor = |i: &Chegou| match &*i.lido {
                Ok(Recebido {
                    dia,
                    conteudo: Conteudo::Gasto(d),
                    ..
                }) => entrada::propor(c, d, dia).map(Some),
                _ => Ok(None),
            };
            itens.iter().map(propor).collect::<Result<Vec<_>, _>>()
        })
        .unwrap_or_else(|_| vec![None; itens.len()]);
    let prontos: Vec<(String, Dados, String)> = itens
        .iter()
        .zip(&propostas)
        .filter(|(_, p)| p.as_ref().is_some_and(Proposta::pronta))
        .filter_map(|(i, _)| match &*i.lido {
            Ok(Recebido {
                dia,
                conteudo: Conteudo::Gasto(d),
                ..
            }) => Some((i.id.clone(), d.clone(), dia.clone())),
            _ => None,
        })
        .collect();
    let quantos = prontos.len();
    if itens.is_empty() {
        return rsx! {
            section { class: "cartao estreito",
                h2 { "Nada para conferir" }
                p { class: "nota", "O que você mandar pelo WhatsApp aparece aqui em até 15 segundos. Nada entra nos seus gastos sem você tocar em “Lançar”." }
            }
        };
    }
    rsx! {
        section { class: "cartao fatura decidir estreito",
            h3 { "Chegou pelo WhatsApp ({itens.len()})" }
            ul { class: "lista",
                for (i, p) in itens.into_iter().zip(propostas) { li { key: "{i.id}", Item { item: i, proposta: p, ir } } }
            }
            if quantos > 1 {
                button { class: "salvar", onclick: move |_| {
                    let prontos = prontos.clone();
                    registrar(app, format!("{quantos} gastos lançados"), move |c| entrada::aceitar_varios(c, &prontos).map(drop))
                    }, "Lançar os {quantos} prontos" }
            }
        }
    }
}

#[component]
fn Item(item: Chegou, proposta: Option<Proposta>, ir: EventHandler<Aba>) -> Element {
    let mut app = usar_app();
    let descartar = {
        let id = item.id.clone();
        move |_| {
            let id = id.clone();
            registrar(app, "Item descartado".into(), move |c| entrada::tratar(c, &id))
        }
    };
    let r = match &*item.lido {
        Ok(r) => r.clone(),
        Err(e) => {
            return rsx! {
                p { class: "nota alerta", "{e}" }
                div { class: "opcoes", role: "group", "aria-label": "Item que não abriu", button { onclick: descartar, "Descartar" } }
            }
        }
    };
    let dito = rsx! { if let Some(t) = &r.texto { p { class: "nota", "Você escreveu: “{t}”" } } };
    match (r.conteudo, proposta) {
        (Conteudo::Arquivo(nome, bytes), _) => {
            let trazido = Trazido {
                item: item.id.clone(),
                nome: nome.clone(),
                bytes,
            };
            rsx! {
                div { class: "linha", span { class: "nome", "{nome}" } small { "arquivo · {curta(&r.dia)}" } }
                {dito}
                div { class: "opcoes", role: "group", "aria-label": "{nome}",
                    button { class: "principal", onclick: move |_| { app.trazido.set(Some(trazido.clone())); ir.call(Aba::Importar) }, "Abrir e conferir" }
                    button { onclick: descartar, "Descartar" }
                }
            }
        }
        (Conteudo::Gasto(d), Some(p)) => {
            let data = d.data.as_deref().unwrap_or(&r.dia);
            let nome = if d.onde.is_empty() { "Gasto sem nome" } else { d.onde.as_str() };
            let lancar = {
                let (id, p) = (item.id.clone(), p.clone());
                move |_| {
                    let (id, p) = (id.clone(), p.clone());
                    registrar(app, "Gasto lançado".into(), move |c| entrada::aceitar(c, &id, &p))
                }
            };
            let editar = {
                let (id, p) = (item.id.clone(), p.clone());
                move |_| app.folha.set(Some(Folha::Recebido(id.clone(), Box::new(p.clone()))))
            };
            rsx! {
                div { class: "linha",
                    span { class: "nome", "{nome}" }
                    span { class: "valor", {formatar(d.valor)} }
                    small { {curta(data)} if !p.resumo.is_empty() { " · {p.resumo}" } }
                }
                {dito}
                if let Some(x) = &p.parecido { p { class: "nota alerta", "Pode ser repetido. Já está no app: {x}." } }
                if p.encerrada { p { class: "nota alerta", "Esta fatura já foi fechada ou paga. Confira se o gasto não entra na próxima." } }
                if let Some(f) = p.falta { p { class: "nota alerta", "{f}" } }
                div { class: "opcoes", role: "group", "aria-label": "{nome}",
                    if p.falta.is_none() {
                        button { class: if p.pronta() { "principal" }, onclick: lancar, if p.pronta() { "Lançar" } else { "Lançar mesmo assim" } }
                        button { onclick: editar, "Editar" }
                    } else {
                        button { class: "principal", onclick: editar, "Completar" }
                    }
                    button { onclick: descartar, "Descartar" }
                }
            }
        }
        _ => rsx! { p { class: "nota alerta", "Não foi possível conferir este item agora." } },
    }
}

#[component]
fn Ligar() -> Element {
    let app = usar_app();
    let mut ocupado = use_signal(|| false);
    let mut erro = use_signal(|| None::<String>);
    let ligar = move |_| async move {
        ocupado.set(true);
        erro.set(None);
        let r = async {
            app.exigir_servidor().await?;
            let k = guarda::criar_par().await?;
            app.alterar(|s| s.alterar(|c| entrada::ligar(c, &k)))?;
            // O servidor só recebe a chave pública depois que o cofre, com a outra, está salvo.
            app.salvar().await;
            app.sincronizar().await;
            Ok::<_, Erro>(())
        }
        .await;
        // Se deu certo, esta parte já saiu da tela.
        if let Err(e) = r {
            erro.set(Some(e.to_string()));
            ocupado.set(false);
        }
    };
    rsx! {
        section { class: "cartao estreito",
            h2 { "Receber pelo WhatsApp" }
            p { "Mande a foto de um comprovante, o PDF de uma fatura ou uma mensagem como “mercado 159,90 no crédito”. Chega aqui para você conferir." }
            ul { class: "avisos",
                li { "Nada entra nos seus gastos sem você tocar em “Lançar”." }
                li { "Cada item viaja cifrado e só abre com este cofre aberto." }
            }
            if (app.ligacao)() == Ligacao::Sem {
                p { class: "nota alerta", "Precisa do servidor do BoongoMoney, e este endereço não tem um." }
            } else {
                if let Some(e) = erro() { p { class: "erro", role: "alert", "{e}" } }
                button { class: "salvar", disabled: ocupado(), onclick: ligar, if ocupado() { "Ligando…" } else { "Receber neste cofre" } }
                p { class: "nota", "A conversa com o WhatsApp é ligada uma vez, no computador do servidor." }
            }
        }
    }
}

#[component]
fn Desligar() -> Element {
    let mut app = usar_app();
    let mut perguntando = use_signal(|| false);
    let mut ocupado = use_signal(|| false);
    let mut erro = use_signal(|| None::<String>);
    let desligar = move |_| async move {
        ocupado.set(true);
        let r = async {
            app.exigir_servidor().await?;
            let Some(a) = app.aberto() else { return Ok(()) };
            // Uma busca em andamento veria a chave sumir do servidor e a poria de volta.
            let _vez = Vez::esperar(app.conferindo).await;
            servidor::desligar_entrada(&a.id).await?;
            app.alterar(|s| s.alterar(entrada::desligar))?;
            app.caixa.set(vec![]);
            app.salvar().await;
            Ok::<_, Erro>(())
        }
        .await;
        if let Err(e) = r {
            erro.set(Some(e.to_string()));
            ocupado.set(false);
        }
    };
    rsx! {
        if !perguntando() {
            button { class: "discreto", onclick: move |_| perguntando.set(true), "Parar de receber pelo WhatsApp" }
        } else {
            section { class: "cartao estreito",
                h2 { "Parar de receber?" }
                p { "O que ainda espera por conferência é apagado. Os gastos já lançados continuam." }
                if let Some(e) = erro() { p { class: "erro", role: "alert", "{e}" } }
                div { class: "botoes",
                    button { class: "opcao perigo", disabled: ocupado(), onclick: desligar, "Parar de receber" }
                    button { class: "opcao", disabled: ocupado(), onclick: move |_| perguntando.set(false), "Continuar recebendo" }
                }
            }
        }
    }
}
