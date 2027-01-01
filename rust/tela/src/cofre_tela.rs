//! Cofre aberto: navegação, visão do mês e as páginas de ajustes do cofre.
use crate::{
    app::{dia, mes_atual, usar_app, Ligacao},
    busca::Busca,
    cartoes::PaginaCartoes,
    comprar::PaginaComprar,
    conferir::{AvisoDaEntrada, PaginaConferir},
    fechamento::PaginaFechamento,
    grafico::Grafico,
    guarda,
    importar::PaginaImportar,
    lancamentos::Lancamentos,
    lancar::{Folha, Folhas},
    menu::{Aparencia, Lateral, Menu, PrimeirosPassos},
    metas::PaginaMetas,
    patrimonio::{PaginaExtrato, PaginaPatrimonio},
    pecas::*,
    planejamento::{PaginaFixos, PaginaOrcamento},
    seguranca::ApagarCofre,
    servidor::{self, FaixaDoServidor},
};
use cofre::passos::passos;
use dioxus::prelude::*;
use gloo_timers::future::TimeoutFuture;
use nucleo::versoes::{ordenar, Versao};
use std::rc::Rc;

#[derive(Clone, Copy, PartialEq)]
pub enum Aba {
    Inicio,
    Fechamento,
    Lancamentos,
    Busca,
    Menu,
    Orcamento,
    Fixos,
    Cofre,
    Copias,
    Aparencia,
    Comprar,
    Patrimonio,
    Extrato,
    Metas,
    Importar,
    Conferir,
    Cartoes,
}

impl Aba {
    /// Na ordem em que foram declaradas: o histórico do navegador guarda a posição.
    pub const TODAS: [Aba; 17] = [
        Aba::Inicio,
        Aba::Fechamento,
        Aba::Lancamentos,
        Aba::Busca,
        Aba::Menu,
        Aba::Orcamento,
        Aba::Fixos,
        Aba::Cofre,
        Aba::Copias,
        Aba::Aparencia,
        Aba::Comprar,
        Aba::Patrimonio,
        Aba::Extrato,
        Aba::Metas,
        Aba::Importar,
        Aba::Conferir,
        Aba::Cartoes,
    ];

    /// As que se abrem pelo Menu, sem aba própria no celular.
    fn do_menu(self) -> bool {
        !matches!(self, Aba::Inicio | Aba::Fechamento | Aba::Lancamentos | Aba::Busca | Aba::Menu)
    }
}

#[component]
pub fn Principal() -> Element {
    let mut app = usar_app();
    let aba = app.aba;
    let ir = move |a| app.ir(a);
    rsx! {
        main { class: "app",
            Topo {
                nav { class: "acoes",
                    button { class: "lupa", "aria-current": if aba() == Aba::Busca { "page" }, onclick: move |_| ir(Aba::Busca),
                        svg { view_box: "0 0 24 24", "aria-hidden": "true", circle { cx: "10.5", cy: "10.5", r: "6.5" } path { d: "m15.5 15.5 5 5" } }
                        span { class: "so-leitor", "Buscar" }
                    }
                    button { onclick: move |_| app.bloquear(), "Bloquear" }
                }
            }
            Lateral { atual: aba(), ir }
            div { class: "pagina",
                if let Some(f) = app.falha.read().clone() {
                    div { class: "caixa erro", role: "alert",
                        p { "{f} Suas mudanças ainda não foram salvas." }
                        button { onclick: move |_| async move { app.salvar().await; }, disabled: (app.salvando)(), "Tentar de novo" }
                    }
                }
                FaixaDaVersao {}
                FaixaDoServidor {}
                if let Some(a) = app.aviso.read().clone() {
                    div { class: "caixa", role: "status", p { "{a}" } button { onclick: move |_| app.aviso.set(None), "Entendi" } }
                }
                if !aba().do_menu() { AvisoDaEntrada { ir } }
                match aba() {
                    Aba::Inicio => rsx! { Inicio { ir } },
                    Aba::Fechamento => rsx! { PaginaFechamento { ir } },
                    Aba::Lancamentos => rsx! { Lancamentos {} },
                    Aba::Cartoes => rsx! { PaginaCartoes { ir } },
                    Aba::Menu => rsx! { Menu { ir } },
                    Aba::Orcamento => rsx! { PaginaOrcamento { ir } },
                    Aba::Fixos => rsx! { PaginaFixos {} },
                    Aba::Cofre => rsx! { Cofre {} },
                    Aba::Copias => rsx! { Copias {} },
                    Aba::Busca => rsx! { Busca {} },
                    Aba::Aparencia => rsx! { Aparencia {} },
                    Aba::Comprar => rsx! { PaginaComprar {} },
                    Aba::Patrimonio => rsx! { PaginaPatrimonio { ir } },
                    Aba::Extrato => rsx! { PaginaExtrato { ir } },
                    Aba::Metas => rsx! { PaginaMetas {} },
                    Aba::Importar => rsx! { PaginaImportar { ir } },
                    Aba::Conferir => rsx! { PaginaConferir { ir } },
                }
            }
            if let Some((n, texto)) = (app.volta)() { Desfazer { key: "{n}", n, texto } }
            button { class: "fab", onclick: move |_| app.folha.set(Some(Folha::Novo)), "+ Lançar" }
            nav { class: "abas", "aria-label": "Páginas",
                for (a, nome) in [(Aba::Inicio, "Início"), (Aba::Fechamento, "Fechamento"), (Aba::Lancamentos, "Lançamentos"), (Aba::Menu, "Menu")] {
                    button { "aria-current": if aba() == a { "page" } else if a == Aba::Menu && aba().do_menu() { "true" }, onclick: move |_| ir(a), "{nome}" }
                }
            }
            Folhas {}
        }
    }
}

/// Sem isto, quem deixa o cofre aberto continua na versão antiga sem saber.
#[component]
fn FaixaDaVersao() -> Element {
    let app = usar_app();
    let mut nova = use_signal(guarda::versao_nova);
    use_future(move || async move {
        loop {
            TimeoutFuture::new(3_000).await;
            let ha = guarda::versao_nova();
            if ha != *nova.peek() {
                nova.set(ha);
            }
        }
    });
    rsx! {
        if nova() {
            div { class: "caixa", role: "status",
                p { "Há uma versão nova do app. Ao atualizar, ele salva tudo e pede a senha de novo." }
                button { disabled: (app.salvando)(), onclick: move |_| app.atualizar_app(), "Atualizar" }
            }
        }
    }
}

#[component]
fn Desfazer(n: u32, texto: String) -> Element {
    let mut app = usar_app();
    use_future(move || async move {
        TimeoutFuture::new(10_000).await;
        if app.volta.peek().as_ref().is_some_and(|v| v.0 == n) {
            app.volta.set(None);
        }
    });
    rsx! {
        div { class: "aviso", role: "status", span { "{texto}" } button { onclick: move |_| app.desfazer(), "Desfazer" } }
    }
}

#[component]
fn Inicio(ir: EventHandler<Aba>) -> Element {
    let mut app = usar_app();
    app.revisao.read();
    let Some(a) = app.aberto() else { return rsx! {} };
    let meses = a.sessao.borrow().banco().meses(&mes_atual(), 12);
    let passos = app.consultar(passos).ok().flatten();
    let vazio = matches!(&meses, Ok(m) if m.iter().all(|m| m.cartoes + m.recorrentes + m.receita_prevista == 0));
    rsx! {
        if let Some(passos) = passos { PrimeirosPassos { passos, vazio } }
        match meses {
            Ok(_) if vazio => rsx! {
                if passos.is_none() { section { class: "cartao", h2 { "Comprometido por mês" } p { class: "nota", "Ainda não há gastos nem receitas neste cofre. Toque em “+ Lançar” para começar." } } }
            },
            Ok(meses) => rsx! { Grafico { meses, ver: move |m| { app.mes.set(m); ir.call(Aba::Fechamento) } } },
            Err(e) => rsx! { p { class: "erro caixa", role: "alert", "Não foi possível calcular os meses: {e}" } },
        }
    }
}

#[component]
fn Cofre() -> Element {
    let mut app = usar_app();
    let Some(a) = app.aberto() else { return rsx! {} };
    let mut nome = use_signal(|| a.sessao.borrow().nome().to_string());
    let mut erro_nome = use_signal(|| None::<String>);
    app.revisao.read();
    let salvo = a.sessao.borrow().nome().to_string();
    let igual = nome.read().trim() == salvo;
    rsx! {
        h2 { class: "so-leitor", "Cofre e senha" }
        div { class: "grade",
            form { class: "cartao", novalidate: true,
                onsubmit: move |ev| {
                    ev.prevent_default();
                    let r = app.alterar(|s| { s.renomear(&nome.peek())?; Ok(s.nome().to_string()) });
                    match r {
                        Ok(n) => { nome.set(n); erro_nome.set(None) }
                        Err(e) => erro_nome.set(Some(e.to_string())),
                    }
                },
                h2 { "Cofre de {salvo}" }
                Campo { id: "nome", rotulo: "Seu nome", valor: nome, completar: "name", erro: erro_nome() }
                button { class: "opcao", disabled: igual, "Mudar nome" }
            }
            section { class: "cartao",
                h2 { "Senha e frase" }
                p { class: "nota", "A senha abre o cofre no dia a dia. A frase de 12 palavras é para o caso de você esquecer a senha." }
                button { class: "opcao", onclick: move |_| app.folha.set(Some(Folha::Senha)), "Trocar senha" }
                button { class: "opcao", onclick: move |_| app.folha.set(Some(Folha::Frase)), "Gerar nova frase" }
            }
            section { class: "cartao", ApagarCofre { id: a.id.clone(), nome: salvo } }
        }
    }
}

#[component]
fn Copias() -> Element {
    let mut app = usar_app();
    let mut voltando = use_signal(|| false);
    let mut versoes = use_resource(move || async move {
        // Relê a lista quando uma gravação termina.
        if (app.salvando)() {
            return None;
        }
        let a = app.aberto()?;
        let mut v = guarda::versoes(&a.id).await.ok()?;
        // O servidor também tem as que outros aparelhos gravaram.
        if (app.ligacao)() != Ligacao::Sem {
            if let Ok((la, _)) = servidor::versoes(&a.id).await {
                v.extend(
                    la.iter()
                        .filter(|n| !v.iter().any(|x| x.nome == **n))
                        .filter_map(|n| Versao::ler(n))
                        .collect::<Vec<_>>(),
                );
                ordenar(&mut v);
            }
        }
        Some(v)
    });
    let mut lista = use_signal(Vec::<Versao>::new);
    use_effect(move || {
        if let Some(Some(v)) = versoes.read().clone() {
            lista.set(v);
        }
    });
    let atual = app.aberto().map_or(0, |a| {
        app.revisao.read();
        a.sessao.borrow().seq()
    });

    let baixar = move |_| async move {
        if !app.salvar().await {
            return;
        }
        let Some(a) = app.aberto() else { return };
        let r = match guarda::versoes(&a.id).await {
            Ok(v) if !v.is_empty() => guarda::ler_versao(&a.id, &v[0]).await,
            Ok(_) => Err(cofre::Erro::Falha("Nenhuma versão salva foi encontrada.".into())),
            Err(e) => Err(e),
        };
        match r {
            Ok(b) => guarda::baixar(&format!("boongomoney-{}.bgm", dia(0)), &b),
            Err(e) => app.aviso.set(Some(e.to_string())),
        }
    };
    let voltar_para = move |v: Versao| {
        spawn(async move {
            if voltando() || !app.salvar().await {
                return;
            }
            voltando.set(true);
            if let Some(a) = app.aberto() {
                let bytes = match guarda::ler_versao(&a.id, &v).await {
                    Err(_) if *app.ligacao.peek() != Ligacao::Sem => servidor::ler(&a.id, &v.nome).await,
                    r => r,
                };
                let r = match bytes {
                    Ok(b) => app.alterar(|s| s.voltar_para(&b)),
                    Err(e) => Err(e),
                };
                // "Restaurados" só depois de gravado; se a gravação falhar, a faixa de erro já avisa.
                let texto = match r {
                    Ok(()) if app.salvar().await => Some(format!(
                        "Dados de {} restaurados. A versão de antes continua na lista.",
                        guarda::data(v.ms as f64)
                    )),
                    Ok(()) => None,
                    Err(e) => Some(format!("Não foi possível voltar: {e}")),
                };
                app.aviso.set(texto);
                versoes.restart();
            }
            voltando.set(false);
        });
    };

    rsx! {
        h2 { class: "so-leitor", "Cópias e versões" }
        div { class: "grade",
            section { class: "cartao",
                h2 { "Cópia em arquivo" }
                p { class: "nota", "O arquivo sai cifrado e abre com a mesma senha, também no app atual." }
                button { class: "opcao", r#type: "button", onclick: baixar, "Baixar uma cópia" }
                EscolherArquivo { texto: "Restaurar de um arquivo", ao_ler: move |r| match r {
                    Ok((nome, bytes)) => app.folha.set(Some(Folha::Restaurar(nome, Rc::new(bytes)))),
                    Err(e) => app.aviso.set(Some(e)),
                } }
            }
            section { class: "cartao",
                h2 { "Versões guardadas" }
                p { class: "nota", if (app.ligacao)() == Ligacao::Sem { "O app salva sozinho e guarda versões anteriores neste aparelho." } else { "O app salva sozinho e guarda versões anteriores neste aparelho, no servidor e em uma pasta do computador." } }
                ul { class: "versoes",
                    for v in lista() {
                        li { key: "{v.nome}",
                            span { "{guarda::data(v.ms as f64)}" }
                            if v.seq == atual { small { "atual" } } else {
                                button { r#type: "button", disabled: voltando(), "aria-label": "Voltar para {guarda::data(v.ms as f64)}", onclick: move |_| voltar_para(v.clone()), "Voltar para esta" }
                            }
                        }
                    }
                }
            }
        }
    }
}
