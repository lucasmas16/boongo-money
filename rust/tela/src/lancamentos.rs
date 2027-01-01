//! Lançamentos do mês em uma lista só, por data. Tocar em um abre a edição; a separação por cartão fica em "Cartões".
use crate::{app::usar_app, lancar::Folha, pecas::*};
use cofre::lancamentos::{avulsos, cartoes, categorias, gastos, Cartao, Gasto};
use dioxus::prelude::*;
use nucleo::{
    dinheiro::formatar,
    mes::{com_ano, curta, distancia},
};
use std::collections::HashMap;

/// O ano só aparece na compra de um ano ou mais antes da fatura, quando dia e mês enganam.
fn data(g: &Gasto) -> Option<String> {
    let d = g.data.as_deref()?;
    let antiga = d.get(..7).is_some_and(|m| distancia(m, &g.fatura) >= 12);
    Some(if antiga { com_ano(d) } else { curta(d) })
}

pub fn detalhe(g: &Gasto, categorias: &HashMap<String, String>) -> String {
    partes(g, data(g).or(Some("sem data".into())), categorias)
}

fn partes(g: &Gasto, data: Option<String>, categorias: &HashMap<String, String>) -> String {
    let partes = [
        data,
        g.parcela.map(|(n, t)| format!("{n} de {t}")),
        g.recorrente.then(|| "todo mês".to_string()),
        g.categoria.as_ref().and_then(|c| categorias.get(c).cloned()),
        g.descricao.clone(),
    ];
    partes.into_iter().flatten().filter(|p| !p.is_empty()).collect::<Vec<_>>().join(" · ")
}

/// Data, parcela e repetição de um gasto.
pub fn sobre_a_data(g: &Gasto) -> String {
    partes(g, data(g), &HashMap::new())
}

pub fn sobre(k: &Cartao) -> String {
    let partes = [
        k.arquivado.then(|| "arquivado".to_string()),
        k.final_.as_ref().map(|f| format!("final {f}")),
        k.vencimento.map(|d| format!("vence dia {d}")),
    ];
    partes.into_iter().flatten().collect::<Vec<_>>().join(" · ")
}

#[derive(Clone, PartialEq)]
struct Item {
    id: String,
    onde: String,
    data: Option<String>,
    valor: i64,
    /// (nome, cor)
    cartao: Option<(String, String)>,
    detalhe: String,
    folha: Folha,
}

#[component]
pub fn Lancamentos() -> Element {
    let mut app = usar_app();
    let dados = app.consultar(|c| {
        let m = app.mes.read();
        Ok((cartoes(c, &m)?, gastos(c, &m)?, avulsos(c, &m)?, categorias(c)?))
    });
    let (cartoes, gastos, avulsos, nomes) = match dados {
        Ok(d) => d,
        Err(e) => return rsx! { p { class: "erro caixa", role: "alert", "Não foi possível ler os lançamentos: {e}" } },
    };
    let nomes: HashMap<_, _> = nomes.into_iter().collect();
    let cartoes: HashMap<_, _> = cartoes.into_iter().map(|k| (k.id, (k.nome, k.cor))).collect();
    let no_cartao = gastos.into_iter().map(|g| Item {
        id: g.id.clone(),
        onde: g.onde.clone(),
        data: g.data.clone(),
        valor: g.valor,
        cartao: cartoes.get(&g.cartao).cloned(),
        detalhe: detalhe(&g, &nomes),
        folha: Folha::Gasto(g),
    });
    let fora = avulsos.into_iter().map(|a| Item {
        id: a.id.clone(),
        onde: a.onde.clone(),
        data: a.data.clone(),
        valor: a.valor,
        cartao: None,
        detalhe: match (a.data.as_deref().map(curta), a.pago) {
            (Some(d), true) => format!("{d} · pago"),
            (Some(d), false) => format!("vence {d} · a pagar"),
            (None, true) => "sem data · pago".into(),
            (None, false) => "sem vencimento · a pagar".into(),
        },
        folha: Folha::Avulso(a),
    });
    let mut itens: Vec<_> = no_cartao.chain(fora).collect();
    // Sem data, vai para o fim.
    itens.sort_by(|a, b| (a.data.is_none(), &a.data, &a.onde).cmp(&(b.data.is_none(), &b.data, &b.onde)));
    let total: i64 = itens.iter().map(|i| i.valor).sum();
    let quantos = if itens.len() == 1 {
        "1 lançamento".to_string()
    } else {
        format!("{} lançamentos", itens.len())
    };

    rsx! {
        h2 { class: "so-leitor", "Lançamentos" }
        PassadorDoMes {}
        section { class: "cartao fatura unica",
            if itens.is_empty() {
                p { class: "nota", "Nenhum lançamento neste mês." }
            } else {
                header { div { h3 { "{quantos}" } small { "Por data da compra ou do vencimento" } } strong { {formatar(total)} } }
                ul { class: "lista",
                    for i in itens {
                        Linha { key: "{i.id}", nome: i.onde, detalhe: i.detalhe, valor: i.valor, etiqueta: i.cartao, ao_abrir: move |_| app.folha.set(Some(i.folha.clone())) }
                    }
                }
            }
        }
        button { class: "opcao", onclick: move |_| app.folha.set(Some(Folha::Cartao(Cartao::default(), false))), "Cadastrar cartão" }
    }
}

#[component]
pub fn Linha(nome: String, detalhe: String, valor: i64, #[props(default)] etiqueta: Option<(String, String)>, ao_abrir: EventHandler<()>) -> Element {
    rsx! {
        li { button { onclick: move |_| ao_abrir.call(()),
            span { class: "nome", "{nome}" }
            span { class: "valor", {formatar(valor)} }
            if !detalhe.is_empty() || etiqueta.is_some() {
                small { if let Some((e, cor)) = etiqueta { span { class: "etiqueta cor-{cor}", "{e}" } " " } "{detalhe}" }
            }
        } }
    }
}
