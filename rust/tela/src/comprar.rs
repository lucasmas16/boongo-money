//! "Posso comprar?": a resposta sai enquanto a pessoa digita.
use crate::{
    app::{dia, mes_atual, usar_app},
    lancar::Folha,
    pecas::*,
};
use cofre::{metas::Meta, simular::*};
use dioxus::prelude::*;
use nucleo::{
    dinheiro::{formatar, parcelas},
    mes::{abreviado, curta, extenso, no_dia, nome},
};

/// Sobra abaixo desta parte da receita é apertada.
const FOLGA: i64 = 10;
/// Até quantas vezes o app sugere parcelar.
const SUGESTAO: u32 = 24;

#[component]
pub fn PaginaComprar() -> Element {
    let app = usar_app();
    let dados = use_memo(move || {
        app.consultar(|c| Ok((projecao(c, &mes_atual())?, opcoes(c, &dia(0))?)))
            .map_err(|e| e.to_string())
    });
    let valor = use_signal(|| 0i64);
    let mut vezes = use_signal(|| 1u32);
    let mut escolhido = use_signal(|| None::<String>);
    let lidos = dados.read();
    let (p, cartoes) = match &*lidos {
        Ok(d) => d,
        Err(e) => return rsx! { p { class: "erro caixa", role: "alert", "Não foi possível montar a página: {e}" } },
    };
    let mut cartoes = cartoes.clone();
    ordenar(&mut cartoes, valor());
    let cartao = cartoes
        .iter()
        .find(|o| Some(&o.cartao) == escolhido.read().as_ref())
        .or(cartoes.first())
        .cloned();
    let pede = valor() > 0;
    rsx! {
        h2 { class: "so-leitor", "Posso comprar?" }
        div { class: "colunas",
            div {
                section { class: "cartao",
                    CampoValor { valor, foco: true, rotulo: "Quanto custa?" }
                    Lista { id: "vezes", rotulo: "Em quantas vezes?", valor: vezes().to_string(),
                        opcoes: (1..=MAIOR_PARCELAMENTO).map(|n| (n.to_string(), if n == 1 { "À vista".into() } else { format!("{n}x") })).collect::<Vec<_>>(),
                        ao_mudar: move |v: String| vezes.set(v.parse().unwrap_or(1)) }
                }
                if pede && p.tem_receita() { Resposta { projecao: p.clone(), cartao: cartao.clone(), valor: valor(), vezes: vezes(), ao_parcelar: move |n| vezes.set(n) } }
                if pede && !p.tem_receita() {
                    section { class: "cartao", h2 { "Falta saber quanto você recebe" } p { class: "nota", "Lance sua receita em “+ Lançar” para o app responder se a compra cabe no mês." } }
                }
            }
            div {
                if pede && !cartoes.is_empty() {
                    section { class: "cartao fatura",
                        h3 { "Em qual cartão?" }
                        ul { class: "lista",
                            for (i, o) in cartoes.iter().cloned().enumerate() {
                                LinhaCartao { key: "{o.cartao}", melhor: i == 0 && o.cabe(valor()) != Some(false), marcado: cartao.as_ref() == Some(&o), valor: valor(), opcao: o,
                                    ao_escolher: move |id| escolhido.set(Some(id)) }
                            }
                        }
                    }
                }
                if pede && p.tem_receita() { Juntar { projecao: p.clone(), valor: valor() } }
                if !pede { section { class: "cartao", p { class: "nota", "Digite o valor. O app soma a compra ao que já está comprometido e mostra o mês mais apertado, o melhor cartão e em quanto tempo dá para juntar." } } }
            }
        }
    }
}

#[component]
fn Resposta(projecao: Projecao, cartao: Option<Opcao>, valor: i64, vezes: u32, ao_parcelar: EventHandler<u32>) -> Element {
    let fatura = cartao.as_ref().map_or_else(mes_atual, |o| o.fatura.clone());
    let Some((m, sobra)) = projecao.pior(&fatura, valor, vezes) else {
        return rsx! {};
    };
    let cabe = sobra >= 0;
    let aperta = cabe && sobra * 100 < m.receita_prevista * FOLGA;
    let ja_faltava = -m.sobra();
    let (primeira, demais) = parcelas(valor, vezes);
    let menos = (!cabe)
        .then(|| projecao.vezes_que_cabem(&fatura, valor, SUGESTAO))
        .flatten()
        .filter(|n| *n > vezes);
    let titulo = if !cabe {
        "Não cabe"
    } else if aperta {
        "Cabe, mas aperta"
    } else {
        "Cabe"
    };
    let quando = extenso(&m.mes);
    let texto = if !cabe && ja_faltava > 0 {
        format!(
            "Em {quando} já faltariam {} sem a compra. Com ela, {}.",
            formatar(ja_faltava),
            formatar(-sobra)
        )
    } else if !cabe {
        format!("Em {quando} faltariam {}.", formatar(-sobra))
    } else if vezes > 1 {
        format!("No mês mais apertado, {quando}, ainda sobram {}.", formatar(sobra))
    } else {
        format!("Em {quando} ainda sobram {}.", formatar(sobra))
    };
    let meses = projecao.com_compra(&fatura, valor, vezes);
    rsx! {
        section { class: "cartao", role: "status",
            p { class: if cabe { "total" } else { "total negativo" }, "{titulo}" }
            p { class: if aperta { "nota alerta" } else { "nota" }, "{texto}" }
            if vezes > 1 {
                p { class: "nota", if primeira == demais { "{vezes}x de {formatar(demais)}." } else { "{vezes}x: a 1ª de {formatar(primeira)} e as outras de {formatar(demais)}." } }
            }
            if let Some(n) = menos {
                button { class: "opcao", onclick: move |_| ao_parcelar.call(n), "Em {n}x de {formatar(parcelas(valor, n).1)}, cabe" }
            }
            details {
                summary { "Ver mês a mês" }
                table {
                    thead { tr { th { scope: "col", "Mês" } th { scope: "col", "Sobra hoje" } th { scope: "col", "Com a compra" } } }
                    tbody { for (m, com) in meses { tr { key: "{m.mes}", th { scope: "row", {abreviado(&m.mes)} } td { {formatar(m.sobra())} } td { {formatar(com)} } } } }
                }
            }
            p { class: "nota",
                "Conta só o que já está lançado. Mercado e outras compras do dia a dia ainda vão entrar."
                if projecao.estimada { " Nos meses sem receita, o app usou a média." }
            }
        }
    }
}

#[component]
fn LinhaCartao(opcao: Opcao, valor: i64, melhor: bool, marcado: bool, ao_escolher: EventHandler<String>) -> Element {
    let o = opcao;
    let limite = match (o.livre, o.cabe(valor)) {
        (Some(l), Some(false)) => format!("Não cabe no limite: {} livres", formatar(l.max(0))),
        (Some(l), _) => format!("{} livres no limite", formatar(l)),
        _ => "Limite não informado".into(),
    };
    let paga = match o.dias {
        Some(d) => format!("cai na fatura de {} e você paga em {d} dias", nome(&o.fatura)),
        None => format!("cai na fatura de {}", nome(&o.fatura)),
    };
    let id = o.cartao.clone();
    rsx! {
        li {
            button { "aria-pressed": marcado, onclick: move |_| ao_escolher.call(id.clone()),
                span { class: "nome", "{o.nome}" } span { class: "valor", if melhor { "Melhor opção" } }
                small { class: if o.cabe(valor) == Some(false) { "passou" }, "{limite}" }
                small { "Comprando hoje, {paga}." }
                if let Some(d) = &o.esperar { small { "A partir de {curta(d)}, só no mês seguinte." } }
            }
        }
    }
}

#[component]
fn Juntar(projecao: Projecao, valor: i64) -> Element {
    let mut app = usar_app();
    let atual = mes_atual();
    let achado = projecao.juntar(valor).map(|(a, b)| (a.to_string(), b.to_string()));
    let texto = match &achado {
        Some((_, fim)) if *fim == atual => "A sobra prevista deste mês já paga a compra.".to_string(),
        Some((inicio, fim)) if *inicio == atual => format!("Guardando a sobra prevista de cada mês, você junta o valor até {}.", extenso(fim)),
        Some((inicio, fim)) => format!(
            "Não há sobra agora. Começando em {}, você junta o valor até {}.",
            extenso(inicio),
            extenso(fim)
        ),
        None => "Com a sobra prevista, não dá para juntar esse valor em 4 anos.".into(),
    };
    let meta = Meta {
        alvo: valor,
        data: achado.map(|(_, fim)| no_dia(&fim, 31)),
        ..Default::default()
    };
    rsx! {
        section { class: "cartao",
            h2 { "E se juntar antes?" }
            p { class: "nota", "{texto}" }
            button { class: "opcao", onclick: move |_| app.folha.set(Some(Folha::Meta(meta.clone()))), "Criar uma meta" }
        }
    }
}
