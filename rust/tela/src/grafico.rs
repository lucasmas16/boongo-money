//! Gráfico do que já está comprometido em cada mês.
use crate::app::usar_app;
use cofre::banco::Mes;
use dioxus::prelude::*;
use nucleo::{dinheiro::formatar, mes};

/// "dezembro" → "dez", e o ano de "2026-12".
fn nome_mes(m: &str) -> (&'static str, &str) {
    let nome = mes::nome(m);
    // Os três primeiros caracteres são sempre ASCII ("mar" vem antes do "ç").
    (&nome[..3], &m[..4])
}

/// Passo "redondo" do eixo, em centavos, para no máximo quatro divisões.
fn passo(max: i64) -> i64 {
    let mut base = 10_000;
    loop {
        for m in [1, 2, 5] {
            if base * m * 4 >= max {
                return base * m;
            }
        }
        base *= 10;
    }
}

fn rotulo_eixo(centavos: i64) -> String {
    let reais = centavos / 100;
    if reais >= 1000 && reais % 1000 == 0 {
        format!("{} mil", reais / 1000)
    } else if reais >= 1000 {
        format!("{},{} mil", reais / 1000, reais % 1000 / 100)
    } else {
        reais.to_string()
    }
}

#[component]
pub fn Grafico(meses: Vec<Mes>, ver: EventHandler<String>) -> Element {
    let app = usar_app();
    let mut sel = use_signal(|| meses.iter().position(|m| m.mes == *app.mes.peek()).unwrap_or(0));
    let (esq, larg, topo, base) = (36.0, 325.0, 14.0, 180.0);
    let maior = meses
        .iter()
        .map(|m| (m.cartoes + m.recorrentes).max(m.receita_prevista))
        .max()
        .unwrap_or(0)
        .max(1);
    let p = passo(maior);
    let teto = (maior + p - 1) / p * p;
    let y = move |v: i64| base - (base - topo) * v as f64 / teto as f64;
    let vao = (larg - esq) / meses.len() as f64;
    let receita = meses
        .iter()
        .enumerate()
        .map(|(i, m)| {
            let (a, b, h) = (esq + vao * i as f64, esq + vao * (i + 1) as f64, y(m.receita_prevista));
            format!("{}{a:.1} {h:.1}L{b:.1} {h:.1}", if i == 0 { "M" } else { "L" })
        })
        .collect::<String>();
    let tem_receita = meses.iter().any(|m| m.receita_prevista > 0);
    let atual = &meses[sel()];
    let sobra = atual.receita_prevista - atual.cartoes - atual.recorrentes;
    let ano = nome_mes(&atual.mes).1;
    let escolhido = atual.mes.clone();

    rsx! {
        section { class: "cartao comprometido",
            h2 { "Comprometido por mês" }
            div { class: "legenda",
                span { i { style: "background: var(--contas)" } "Contas do mês" }
                span { i { style: "background: var(--cartoes)" } "Cartões" }
                if tem_receita { span { i { class: "linha" } "Receita prevista" } }
            }
            div { class: "grafico",
                svg { view_box: "0 0 325 202", role: "img", "aria-label": "Gastos já comprometidos nos próximos 12 meses. Os valores estão na tabela abaixo.",
                    for v in (0..=teto / p).map(|i| i * p) {
                        line { x1: "{esq}", x2: "{larg}", y1: "{y(v):.1}", y2: "{y(v):.1}", stroke: "var(--borda)", stroke_width: "1", opacity: if v == 0 { "1" } else { ".45" } }
                        text { x: "{esq - 6.0}", y: "{y(v) + 4.0:.1}", text_anchor: "end", {rotulo_eixo(v)} }
                    }
                    for (i, m) in meses.iter().enumerate() {
                        Coluna { x: esq + vao * i as f64 + (vao - 14.0) / 2.0, base, contas: base - y(m.recorrentes), cartoes: base - y(m.cartoes) }
                        text { class: if i == sel() { "sel" }, x: "{esq + vao * (i as f64 + 0.5):.1}", y: "197", text_anchor: "middle", {nome_mes(&m.mes).0} }
                    }
                    if tem_receita { path { d: "{receita}", fill: "none", stroke: "var(--suave)", stroke_width: "1.5", stroke_dasharray: "6 4" } }
                }
                div { class: "toques",
                    for (i, m) in meses.iter().enumerate() {
                        button { key: "{m.mes}", "aria-pressed": i == sel(), "aria-label": "{mes::nome(&m.mes)} de {nome_mes(&m.mes).1}",
                            onclick: move |_| sel.set(i), onmouseenter: move |_| sel.set(i), onfocus: move |_| sel.set(i) }
                    }
                }
            }
            dl { class: "detalhe", "aria-live": "polite",
                h3 { {mes::nome(&atual.mes)} " de {ano}" }
                dt { "Contas do mês" } dd { {formatar(atual.recorrentes)} }
                dt { "Cartões" } dd { {formatar(atual.cartoes)} }
                dt { "Receita prevista" } dd { {formatar(atual.receita_prevista)} }
                dt { class: "sobra", if sobra < 0 { "Falta" } else { "Sobra" } }
                dd { class: "sobra", {formatar(sobra.abs())} }
            }
            button { class: "opcao", onclick: move |_| ver.call(escolhido.clone()), "Ver fechamento de {mes::nome(&atual.mes)}" }
            details {
                summary { "Ver em tabela" }
                table {
                    thead { tr { th { scope: "col", "Mês" } th { scope: "col", "Contas" } th { scope: "col", "Cartões" } th { scope: "col", "Receita" } } }
                    tbody {
                        for m in meses.iter() {
                            tr { "data-mes": "{m.mes}", "data-valores": "{m.recorrentes},{m.cartoes},{m.receita_prevista}",
                                th { scope: "row", {format!("{}/{}", nome_mes(&m.mes).0, &m.mes[2..4])} }
                                td { {formatar(m.recorrentes)} } td { {formatar(m.cartoes)} } td { {formatar(m.receita_prevista)} }
                            }
                        }
                    }
                }
            }
        }
    }
}

/// Coluna empilhada: topo arredondado, base reta e 2 px de respiro entre as partes.
#[component]
fn Coluna(x: f64, base: f64, contas: f64, cartoes: f64) -> Element {
    let topo_redondo = move |y0: f64, h: f64| {
        let r = h.min(4.0);
        format!(
            "M{x:.1} {y0:.1}v{:.1}q0 {:.1} {r:.1} {:.1}h{:.1}q{r:.1} 0 {r:.1} {r:.1}v{:.1}z",
            r - h,
            -r,
            -r,
            14.0 - 2.0 * r,
            h - r
        )
    };
    let respiro = if contas > 0.0 { 2.0 } else { 0.0 };
    rsx! {
        if cartoes > respiro {
            if contas > 0.0 { rect { x: "{x:.1}", y: "{base - contas:.1}", width: "14", height: "{contas:.1}", fill: "var(--contas)" } }
            path { d: topo_redondo(base - contas - respiro, cartoes - respiro), fill: "var(--cartoes)" }
        } else if contas > 0.0 {
            path { d: topo_redondo(base, contas), fill: "var(--contas)" }
        }
    }
}
