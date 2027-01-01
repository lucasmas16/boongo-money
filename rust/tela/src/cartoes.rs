//! Um cartão por vez: a fatura do mês, o limite e as outras faturas.
use crate::{
    app::{mes_atual, usar_app},
    cofre_tela::Aba,
    lancamentos::{detalhe as sobre_o_gasto, sobre, Linha},
    lancar::Folha,
    pecas::*,
};
use cofre::{
    cartao::{com_gastos, detalhe},
    lancamentos::{categorias, Cartao, Gasto},
};
use dioxus::prelude::*;
use nucleo::{
    dinheiro::formatar,
    mes::{curta, extenso},
};
use std::collections::HashMap;

#[component]
pub fn PaginaCartoes(ir: EventHandler<Aba>) -> Element {
    let mut app = usar_app();
    let mes = (app.mes)();
    let escolhido = (app.cartao)();
    let dados = app.consultar(|c| {
        let lista = com_gastos(c)?;
        // Sem escolha, ou se o cartão foi apagado, vale o primeiro.
        let k = lista.iter().find(|k| k.id == escolhido).or(lista.first()).cloned();
        let d = k.as_ref().map(|k| detalhe(c, k, &mes, &mes_atual())).transpose()?;
        Ok((lista, k.zip(d), categorias(c)?))
    });
    let (lista, aberto, nomes) = match dados {
        Ok(d) => d,
        Err(e) => return rsx! { p { class: "erro caixa", role: "alert", "Não foi possível ler os cartões: {e}" } },
    };
    let cadastrar =
        rsx! { button { class: "opcao", onclick: move |_| app.folha.set(Some(Folha::Cartao(Cartao::default(), false))), "Cadastrar cartão" } };
    let Some((k, d)) = aberto else {
        return rsx! {
            h2 { class: "so-leitor", "Cartões" }
            section { class: "cartao", h2 { "Nenhum cartão ainda" } p { class: "nota", "Cadastre um cartão ou importe uma fatura para ver os gastos dele mês a mês." } }
            {cadastrar}
        };
    };
    let nomes: HashMap<_, _> = nomes.into_iter().collect();
    let opcoes = lista
        .iter()
        .map(|k| {
            (
                k.id.clone(),
                if k.arquivado {
                    format!("{} (arquivado)", k.nome)
                } else {
                    k.nome.clone()
                },
            )
        })
        .collect::<Vec<_>>();
    let f = &d.fatura;
    let (parcelados, a_vista): (Vec<_>, Vec<_>) = d.gastos.iter().cloned().partition(|g| g.parcela.is_some());
    let diferenca = d.do_banco.map(|b| b - f.total).filter(|v| *v != 0);
    let situacao = if f.paga {
        "Paga"
    } else if d.do_banco.is_some() {
        "Conferida com o banco"
    } else {
        "Em aberto"
    };
    let limite = k.limite.zip(d.livre);
    let sobre = sobre(&k);
    let editar = k.clone();
    rsx! {
        h2 { class: "so-leitor", "Cartões" }
        PassadorDoMes {}
        div { class: "escolha-cartao", Opcoes { rotulo: "Cartão", valor: Some(k.id.clone()), opcoes, ao_mudar: move |id| app.cartao.set(id) } }
        div { class: "colunas",
            div {
                section { class: "cartao fatura",
                    h2 { class: "suave", "{k.nome}: fatura de {extenso(&mes)}" }
                    p { class: "total", {formatar(f.total)} }
                    if !sobre.is_empty() { small { "{sobre}" } }
                    dl { class: "detalhe",
                        dt { "Situação" } dd { "{situacao}" }
                        if let Some(v) = &f.vencimento { dt { "Vencimento" } dd { {curta(v)} } }
                        if let Some(b) = d.do_banco { dt { "Total no arquivo do banco" } dd { {formatar(b)} } }
                        dt { "Próximas faturas, já lançado" } dd { {formatar(d.depois)} }
                        if let Some((total, livre)) = limite {
                            dt { "Limite" } dd { {formatar(total)} }
                            dt { "Limite livre" } dd { {formatar(livre)} }
                        }
                    }
                    if let Some((total, livre)) = limite.filter(|l| l.0 > 0) {
                        span { class: if livre < 0 { "medidor passou solto" } else { "medidor solto" }, "aria-hidden": "true", i { style: "width: {((total - livre) * 100 / total).clamp(0, 100)}%" } }
                    }
                    if let Some(v) = diferenca {
                        p { class: "nota alerta", if v > 0 { "Faltam {formatar(v)} nos gastos para chegar ao total do banco." } else { "Os gastos passam {formatar(-v)} do total do banco." } }
                    }
                    button { class: "opcao", onclick: move |_| ir.call(Aba::Importar), "Importar fatura" }
                    button { class: "opcao", onclick: move |_| app.folha.set(Some(Folha::Cartao(editar.clone(), false))), "Editar ou remover cartão" }
                }
                if !d.meses.is_empty() {
                    section { class: "cartao fatura",
                        h3 { "Mês a mês" }
                        ul { class: "lista meses",
                            for (m, total) in d.meses.clone() {
                                li { key: "{m}", button { "aria-pressed": m == mes, onclick: { let m = m.clone(); move |_| app.mes.set(m.clone()) }, span { class: "nome", {extenso(&m)} } span { class: "valor", {formatar(total)} } } }
                            }
                        }
                    }
                }
            } div {
                if d.gastos.is_empty() { section { class: "cartao", p { class: "nota", "Nenhum gasto nesta fatura." } } }
                Grupo { titulo: "À vista e assinaturas", gastos: a_vista, nomes: Def(nomes.clone()) }
                Grupo { titulo: "Parcelados", gastos: parcelados, nomes: Def(nomes) }
            }
        }
        {cadastrar}
    }
}

#[component]
fn Grupo(titulo: &'static str, gastos: Vec<Gasto>, nomes: Def<HashMap<String, String>>) -> Element {
    let mut app = usar_app();
    if gastos.is_empty() {
        return rsx! {};
    }
    let total: i64 = gastos.iter().map(|g| g.valor).sum();
    rsx! {
        section { class: "cartao fatura",
            header { h3 { "{titulo}" } strong { {formatar(total)} } }
            ul { class: "lista",
                for g in gastos {
                    Linha { key: "{g.id}", nome: g.onde.clone(), detalhe: sobre_o_gasto(&g, &nomes.0), valor: g.valor, ao_abrir: move |_| app.folha.set(Some(Folha::Gasto(g.clone()))) }
                }
            }
        }
    }
}
