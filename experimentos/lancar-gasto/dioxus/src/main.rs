use dioxus::prelude::*;
use nucleo::{dinheiro, mes};

#[derive(Clone, PartialEq)]
struct Gasto {
    id: u32,
    nome: String,
    valor: i64,
    detalhe: String,
}

struct Cartao {
    nome: &'static str,
    fechamento: u32,
    vencimento: u32,
}

const CARTOES: [Cartao; 2] = [
    Cartao { nome: "Cartão Azul", fechamento: 25, vencimento: 5 },
    Cartao { nome: "Cartão Verde", fechamento: 3, vencimento: 10 },
];

#[derive(Clone, Copy, PartialEq)]
enum Quando {
    Hoje,
    Ontem,
    Outro,
}

fn main() {
    dioxus::launch(App);
}

fn exemplos() -> Vec<Gasto> {
    [
        (3, "Mercado Exemplo", 18_740, "Cartão Azul · ontem"),
        (2, "Farmácia Modelo", 5_290, "Cartão Verde · 20/12"),
        (1, "Streaming Fictício", 3_990, "Cartão Azul · 18/12"),
    ]
    .map(|(id, nome, valor, detalhe)| Gasto { id, nome: nome.into(), valor, detalhe: detalhe.into() })
    .to_vec()
}

fn dia(atras: u32) -> String {
    let d = js_sys::Date::new_0();
    d.set_date(d.get_date().wrapping_sub(atras));
    format!("{:04}-{:02}-{:02}", d.get_full_year(), d.get_month() + 1, d.get_date())
}

#[component]
fn App() -> Element {
    let mut gastos = use_signal(exemplos);
    let mut aberta = use_signal(|| false);
    let mut novo = use_signal(|| None::<u32>);
    let mut botao = use_signal(|| None::<std::rc::Rc<MountedData>>);

    let mut fechar = move || {
        aberta.set(false);
        if let Some(b) = botao() {
            spawn(async move {
                let _ = b.set_focus(true).await;
            });
        }
    };
    let total: i64 = gastos.read().iter().map(|g| g.valor).sum();

    rsx! {
        main { class: "app",
            div { class: "topo",
                h1 { b { "Boongo" } "Money" }
                span { "dados de exemplo" }
            }
            section { class: "total",
                p { "Lançado nos cartões" }
                strong { "data-teste": "total", {dinheiro::formatar(total)} }
            }
            h2 { "Últimos lançamentos" }
            ul { class: "lista",
                for g in gastos() {
                    li { key: "{g.id}", class: if novo() == Some(g.id) { "novo" },
                        span { class: "icone", aria_hidden: "true", {g.nome.chars().next().map(String::from)} }
                        div {
                            span { class: "nome", "{g.nome}" }
                            small { "{g.detalhe}" }
                        }
                        span { class: "valor", {dinheiro::formatar(g.valor)} }
                    }
                }
            }
            button {
                class: "fab",
                onmounted: move |e| botao.set(Some(e.data())),
                onclick: move |_| aberta.set(true),
                "+ Lançar"
            }
            if let Some(id) = novo() {
                div { class: "aviso", role: "status",
                    span { "Gasto lançado" }
                    button {
                        onclick: move |_| {
                            gastos.write().retain(|g| g.id != id);
                            novo.set(None);
                        },
                        "Desfazer"
                    }
                }
            }
            if aberta() {
                Folha {
                    on_fechar: move |()| fechar(),
                    on_salvar: move |mut g: Gasto| {
                        g.id = gastos.read().iter().map(|x| x.id).max().unwrap_or(0) + 1;
                        let id = g.id;
                        gastos.write().insert(0, g);
                        novo.set(Some(id));
                        spawn(async move {
                            gloo_timers::future::TimeoutFuture::new(6000).await;
                            if novo() == Some(id) {
                                novo.set(None);
                            }
                        });
                        fechar();
                    },
                }
            }
        }
    }
}

#[component]
fn Folha(on_fechar: EventHandler<()>, on_salvar: EventHandler<Gasto>) -> Element {
    let mut valor = use_signal(|| 0i64);
    let mut nome = use_signal(String::new);
    let mut cartao = use_signal(|| 0usize);
    let mut quando = use_signal(|| Quando::Hoje);
    let mut outro_dia = use_signal(|| dia(2));
    let mut vezes = use_signal(|| 1u32);
    let mut tentou = use_signal(|| false);

    let data = match quando() {
        Quando::Hoje => dia(0),
        Quando::Ontem => dia(1),
        Quando::Outro => outro_dia(),
    };
    let erro_valor = tentou() && valor() == 0;
    let erro_nome = tentou() && nome.read().trim().is_empty();
    let c = &CARTOES[cartao()];
    let (primeira, demais) = dinheiro::parcelas(valor(), vezes());
    let mut resumo = if vezes() == 1 {
        dinheiro::formatar(valor())
    } else {
        format!("{}x: 1ª de {}, demais de {}", vezes(), dinheiro::formatar(primeira), dinheiro::formatar(demais))
    };
    if let Some(f) = mes::fatura(&data, c.fechamento, c.vencimento) {
        resumo += &format!(" · fatura de {f}");
    }

    let salvar = move |e: FormEvent| {
        e.prevent_default();
        tentou.set(true);
        let nome = nome.read().trim().to_string();
        if valor() == 0 || nome.is_empty() || data.is_empty() {
            return;
        }
        let quando = match quando() {
            Quando::Hoje => "hoje".into(),
            Quando::Ontem => "ontem".into(),
            Quando::Outro => mes::curta(&data),
        };
        let vezes = if vezes() > 1 { format!(" · {}x", vezes()) } else { String::new() };
        on_salvar.call(Gasto { id: 0, nome, valor: valor(), detalhe: format!("{} · {quando}{vezes}", c.nome) });
    };

    rsx! {
        div { onkeydown: move |e| if e.key() == Key::Escape { on_fechar.call(()) },
            div { class: "fundo", onclick: move |_| on_fechar.call(()) }
            form { class: "folha", role: "dialog", aria_modal: "true", aria_labelledby: "titulo", novalidate: true, onsubmit: salvar,
                div { class: "alca" }
                header {
                    h2 { id: "titulo", "Lançar gasto" }
                    button { r#type: "button", class: "fechar", aria_label: "Fechar", onclick: move |_| on_fechar.call(()), "✕" }
                }
                div { class: "campo grande",
                    label { r#for: "valor", "Valor" }
                    input {
                        id: "valor",
                        inputmode: "numeric",
                        autocomplete: "off",
                        value: dinheiro::formatar(valor()),
                        onmounted: move |e| async move {
                            let _ = e.set_focus(true).await;
                        },
                        oninput: move |e| valor.set(dinheiro::digitar(&e.value())),
                        aria_invalid: "{erro_valor}",
                        aria_describedby: if erro_valor { "erro-valor" },
                    }
                    if erro_valor {
                        p { class: "erro", id: "erro-valor", "Informe o valor." }
                    }
                }
                div { class: "campo",
                    label { r#for: "nome", "Onde foi?" }
                    input {
                        id: "nome",
                        autocomplete: "off",
                        placeholder: "Ex.: Mercado",
                        value: "{nome}",
                        oninput: move |e| nome.set(e.value()),
                        aria_invalid: "{erro_nome}",
                        aria_describedby: if erro_nome { "erro-nome" },
                    }
                    if erro_nome {
                        p { class: "erro", id: "erro-nome", "Informe o lugar." }
                    }
                }
                div { class: "campo", role: "group", aria_labelledby: "r-cartao",
                    span { class: "rotulo", id: "r-cartao", "Cartão" }
                    div { class: "opcoes",
                        for (i , x) in CARTOES.iter().enumerate() {
                            button { r#type: "button", aria_pressed: "{i == cartao()}", onclick: move |_| cartao.set(i), "{x.nome}" }
                        }
                    }
                }
                div { class: "campo", role: "group", aria_labelledby: "r-quando",
                    span { class: "rotulo", id: "r-quando", "Quando" }
                    div { class: "opcoes",
                        for (v , rotulo) in [(Quando::Hoje, "Hoje"), (Quando::Ontem, "Ontem"), (Quando::Outro, "Outro dia")] {
                            button { r#type: "button", aria_pressed: "{v == quando()}", onclick: move |_| quando.set(v), "{rotulo}" }
                        }
                    }
                }
                if quando() == Quando::Outro {
                    div { class: "campo",
                        label { r#for: "data", "Data da compra" }
                        input { id: "data", r#type: "date", value: "{outro_dia}", oninput: move |e| outro_dia.set(e.value()) }
                    }
                }
                div { class: "campo", role: "group", aria_labelledby: "r-vezes",
                    span { class: "rotulo", id: "r-vezes", "Parcelas" }
                    div { class: "passo",
                        button { r#type: "button", aria_label: "Menos parcelas", disabled: vezes() == 1, onclick: move |_| vezes -= 1, "−" }
                        span { aria_live: "polite", if vezes() == 1 { "À vista" } else { "{vezes}x" } }
                        button { r#type: "button", aria_label: "Mais parcelas", disabled: vezes() == 24, onclick: move |_| vezes += 1, "+" }
                    }
                }
                p { class: "resumo", "data-teste": "resumo", "{resumo}" }
                button { class: "salvar", "Salvar gasto" }
            }
        }
    }
}
