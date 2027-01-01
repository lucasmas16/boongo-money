//! Prova da etapa 3: abrir um cofre .bgm no navegador, mostrar o gráfico e gravar uma cópia.
use cofre::{
    banco::{Banco, Mes},
    bgm::{abrir, selar, Cabecalho, Chave, Segredo},
};
use dioxus::prelude::*;
use nucleo::dinheiro::formatar;
use std::{cell::RefCell, rc::Rc};
use wasm_bindgen::JsCast;

const MESES: [&str; 12] = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

struct Cofre {
    cabecalho: Cabecalho,
    chave: Chave,
    banco: Banco,
}

#[derive(Clone)]
struct Aberto {
    cofre: Rc<RefCell<Cofre>>,
    perfil: String,
    meses: Vec<Mes>,
    ms: u32,
}

fn main() {
    dioxus::launch(App);
}

fn agora() -> f64 {
    web_sys::window().and_then(|w| w.performance()).map_or(0.0, |p| p.now())
}

fn mes_atual() -> String {
    let d = js_sys::Date::new_0();
    format!("{:04}-{:02}", d.get_full_year(), d.get_month() + 1)
}

fn nome_mes(mes: &str) -> (&'static str, &str) {
    let n: usize = mes[5..7].parse().unwrap_or(1);
    (MESES[(n - 1).min(11)], &mes[..4])
}

fn abrir_cofre(bytes: &[u8], senha: &str) -> Result<Aberto, String> {
    let inicio = agora();
    let a = abrir(bytes, Segredo::Senha(senha)).map_err(|e| e.to_string())?;
    let falha = |e| format!("Não foi possível ler o banco: {e}");
    let banco = Banco::carregar(&a.banco).map_err(falha)?;
    let meses = banco.meses(&mes_atual(), 12).map_err(falha)?;
    let perfil = a.cabecalho.profile_name.clone();
    let cofre = Rc::new(RefCell::new(Cofre { cabecalho: a.cabecalho, chave: a.chave, banco }));
    Ok(Aberto { cofre, perfil, meses, ms: (agora() - inicio) as u32 })
}

fn baixar_copia(a: &Aberto) -> Result<(), String> {
    let mut c = a.cofre.borrow_mut();
    let banco = c.banco.exportar().map_err(|e| e.to_string())?;
    let schema = c.banco.versao().map_err(|e| e.to_string())?;
    let iso = String::from(js_sys::Date::new_0().to_iso_string());
    let bytes = selar(&c.cabecalho, &c.chave, &banco, schema, &iso).map_err(|e| e.to_string())?;
    let falha = |_| "O navegador não gerou o arquivo.".to_string();
    let partes = js_sys::Array::of1(&js_sys::Uint8Array::from(bytes.as_slice()));
    let blob = web_sys::Blob::new_with_u8_array_sequence(&partes).map_err(falha)?;
    let url = web_sys::Url::create_object_url_with_blob(&blob).map_err(falha)?;
    let doc = web_sys::window().and_then(|w| w.document()).ok_or("Sem página.")?;
    let link: web_sys::HtmlAnchorElement = doc.create_element("a").map_err(falha)?.unchecked_into();
    link.set_href(&url);
    link.set_download("copia.bgm");
    link.click();
    // O download já foi entregue ao navegador quando o endereço expira.
    gloo_timers::callback::Timeout::new(10_000, move || {
        let _ = web_sys::Url::revoke_object_url(&url);
    })
    .forget();
    Ok(())
}

#[component]
fn App() -> Element {
    let mut aberto = use_signal(|| None::<Aberto>);
    rsx! {
        main { class: "app",
            header { class: "topo",
                h1 { "Boongo" b { "Money" } }
                if let Some(a) = aberto() { span { "{a.perfil}" } }
            }
            if let Some(a) = aberto() {
                Painel { meses: a.meses.clone() }
                button { class: "copia", onclick: move |_| if let Some(a) = aberto() { let _ = baixar_copia(&a); }, "Baixar uma cópia do cofre" }
                p { class: "nota", "data-ms": "{a.ms}", "Aberto neste aparelho em {a.ms} ms." }
            } else {
                Desbloqueio { ao_abrir: move |a| aberto.set(Some(a)) }
            }
        }
    }
}

#[component]
fn Desbloqueio(ao_abrir: EventHandler<Aberto>) -> Element {
    let mut arquivo = use_signal(|| None::<(String, Vec<u8>)>);
    let mut senha = use_signal(String::new);
    let mut erro = use_signal(|| None::<String>);
    let mut abrindo = use_signal(|| false);
    let nome = arquivo.read().as_ref().map_or("Escolher arquivo .bgm".to_string(), |a| a.0.clone());

    let enviar = move |ev: FormEvent| async move {
        ev.prevent_default();
        if abrindo() {
            return;
        }
        if arquivo.read().is_none() {
            erro.set(Some("Escolha o arquivo do cofre.".into()));
            return;
        }
        abrindo.set(true);
        erro.set(None);
        // Deixa "Abrindo…" aparecer antes da conta pesada da senha.
        gloo_timers::future::TimeoutFuture::new(40).await;
        let r = abrir_cofre(&arquivo.read().as_ref().unwrap().1, &senha.read());
        abrindo.set(false);
        match r {
            Ok(a) => ao_abrir.call(a),
            Err(e) => erro.set(Some(e)),
        }
    };

    rsx! {
        form { class: "cartao", onsubmit: enviar,
            h2 { "Abrir cofre" }
            div { class: "campo",
                span { class: "rotulo", "Arquivo do cofre" }
                label { class: "arquivo",
                    "{nome}"
                    input { r#type: "file", accept: ".bgm", "aria-label": "Arquivo do cofre",
                        onchange: move |ev| async move {
                            if let Some(f) = ev.files().into_iter().next() {
                                match f.read_bytes().await {
                                    Ok(b) => { arquivo.set(Some((f.name(), b.to_vec()))); erro.set(None); }
                                    Err(_) => erro.set(Some("Não foi possível ler o arquivo.".into())),
                                }
                            }
                        },
                    }
                }
            }
            div { class: "campo",
                label { r#for: "senha", "Senha" }
                input { id: "senha", r#type: "password", autocomplete: "current-password", value: "{senha}",
                    "aria-invalid": erro().is_some(), "aria-describedby": "erro",
                    oninput: move |ev| senha.set(ev.value()) }
            }
            p { id: "erro", class: "erro", role: "alert", {erro().unwrap_or_default()} }
            button { class: "salvar", disabled: abrindo(), if abrindo() { "Abrindo…" } else { "Abrir" } }
        }
    }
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
fn Painel(meses: Vec<Mes>) -> Element {
    let mut sel = use_signal(|| 0usize);
    let (esq, larg, topo, base) = (36.0, 325.0, 14.0, 180.0);
    let maior = meses.iter().map(|m| (m.cartoes + m.recorrentes).max(m.receita_prevista)).max().unwrap_or(0).max(1);
    let p = passo(maior);
    let teto = (maior + p - 1) / p * p;
    let y = move |v: i64| base - (base - topo) * v as f64 / teto as f64;
    let vao = (larg - esq) / meses.len() as f64;
    let receita = meses.iter().enumerate().map(|(i, m)| {
        let (a, b, h) = (esq + vao * i as f64, esq + vao * (i + 1) as f64, y(m.receita_prevista));
        format!("{}{a:.1} {h:.1}L{b:.1} {h:.1}", if i == 0 { "M" } else { "L" })
    }).collect::<String>();
    let atual = &meses[sel()];
    let sobra = atual.receita_prevista - atual.cartoes - atual.recorrentes;
    let (nome, ano) = nome_mes(&atual.mes);

    rsx! {
        section { class: "cartao",
            h2 { "Comprometido por mês" }
            div { class: "legenda",
                span { i { style: "background: var(--contas)" } "Contas do mês" }
                span { i { style: "background: var(--cartoes)" } "Cartões" }
                span { i { class: "linha" } "Receita prevista" }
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
                    path { d: "{receita}", fill: "none", stroke: "var(--suave)", stroke_width: "1.5", stroke_dasharray: "6 4" }
                }
                div { class: "toques",
                    for (i, m) in meses.iter().enumerate() {
                        button { key: "{m.mes}", "aria-pressed": i == sel(), "aria-label": "{nome_mes(&m.mes).0} de {nome_mes(&m.mes).1}",
                            onclick: move |_| sel.set(i), onmouseenter: move |_| sel.set(i), onfocus: move |_| sel.set(i) }
                    }
                }
            }
            dl { class: "detalhe", "aria-live": "polite",
                h3 { "{nome} de {ano}" }
                dt { "Contas do mês" } dd { {formatar(atual.recorrentes)} }
                dt { "Cartões" } dd { {formatar(atual.cartoes)} }
                dt { "Receita prevista" } dd { {formatar(atual.receita_prevista)} }
                dt { class: "sobra", if sobra < 0 { "Falta" } else { "Sobra" } }
                dd { class: "sobra", {formatar(sobra.abs())} }
            }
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
        format!("M{x:.1} {y0:.1}v{:.1}q0 {:.1} {r:.1} {:.1}h{:.1}q{r:.1} 0 {r:.1} {r:.1}v{:.1}z", r - h, -r, -r, 14.0 - 2.0 * r, h - r)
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
