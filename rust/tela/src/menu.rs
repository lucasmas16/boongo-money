//! Menu com as páginas em grupos (lateral na tela larga), aparência e os primeiros passos de um cofre novo.
use crate::{
    app::{mes_atual, usar_app},
    cofre_tela::Aba,
    conferir, guarda,
    lancar::Folha,
    pecas::Opcoes,
};
use cofre::{
    fechamento::{Conta, Receita},
    lancamentos::Cartao,
    passos::{dispensar, Passos},
};
use dioxus::prelude::*;

const GRUPOS: [(&str, &[Pagina]); 4] = [
    (
        "Dia a dia",
        &[
            (Aba::Inicio, "Início", "Quanto já está comprometido em cada mês"),
            (Aba::Fechamento, "Fechamento", "O que entra, o que falta pagar e a sobra"),
            (Aba::Lancamentos, "Lançamentos", "Todos os gastos do mês, por data"),
            (Aba::Cartoes, "Cartões", "Um cartão por vez: fatura, limite e próximos meses"),
            (Aba::Busca, "Buscar", "Por nome, valor, cartão, categoria e período"),
            (Aba::Importar, "Importar", "Fatura do cartão, extrato da conta ou planilha"),
            (Aba::Conferir, "WhatsApp", "O que você mandou e falta conferir"),
        ],
    ),
    (
        "Planejamento",
        &[
            (Aba::Orcamento, "Orçamento", "Limite por categoria e quanto ainda resta"),
            (Aba::Fixos, "Contas fixas e assinaturas", "O que se repete todo mês e uma vez por ano"),
            (Aba::Comprar, "Posso comprar?", "Se a compra cabe, em qual cartão e quando"),
        ],
    ),
    (
        "Seu dinheiro",
        &[
            (Aba::Patrimonio, "Contas e investimentos", "Saldos, extratos e quanto você tem ao todo"),
            (Aba::Metas, "Metas e reserva", "Quanto guardar por mês e a reserva de emergência"),
        ],
    ),
    (
        "Ajustes",
        &[
            (Aba::Cofre, "Cofre e senha", "Nome, senha, frase de recuperação e exclusão"),
            (Aba::Copias, "Cópias e versões", "Baixar, restaurar e voltar no tempo"),
            (Aba::Aparencia, "Aparência", "Tema claro ou escuro e instalação do app"),
        ],
    ),
];

type Pagina = (Aba, &'static str, &'static str);

fn paginas(itens: &'static [Pagina], whatsapp: bool) -> impl Iterator<Item = Pagina> {
    itens.iter().copied().filter(move |i| whatsapp || i.0 != Aba::Conferir)
}

#[component]
pub fn Menu(ir: EventHandler<Aba>) -> Element {
    let whatsapp = conferir::visivel(&usar_app());
    rsx! {
        h2 { class: "so-leitor", "Menu" }
        div { class: "grade", for (grupo, itens) in GRUPOS {
            section { key: "{grupo}", class: "cartao fatura",
                h3 { "{grupo}" }
                ul { class: "lista setas",
                    for (aba, nome, sobre) in paginas(itens, whatsapp) {
                        li { key: "{nome}", button { onclick: move |_| ir.call(aba), span { class: "nome", "{nome}" } small { "{sobre}" } } }
                    }
                }
            }
        } }
    }
}

/// As mesmas páginas, sempre à vista na tela larga. No celular, o CSS esconde.
#[component]
pub fn Lateral(atual: Aba, ir: EventHandler<Aba>) -> Element {
    let mut app = usar_app();
    // O extrato é uma parte da página de contas.
    let atual = if atual == Aba::Extrato { Aba::Patrimonio } else { atual };
    let whatsapp = conferir::visivel(&app);
    rsx! {
        nav { class: "lateral", "aria-label": "Páginas",
            button { class: "salvar", onclick: move |_| app.folha.set(Some(Folha::Novo)), "+ Lançar" }
            for (grupo, itens) in GRUPOS {
                div { key: "{grupo}",
                    h2 { "{grupo}" }
                    for (aba, nome, _) in paginas(itens, whatsapp) {
                        button { key: "{nome}", "aria-current": if aba == atual { "page" }, onclick: move |_| ir.call(aba), "{nome}" }
                    }
                }
            }
        }
    }
}

#[component]
pub fn Aparencia() -> Element {
    let mut tema = use_signal(guarda::tema);
    let mut instalacao = use_signal(guarda::instalacao);
    rsx! {
        h2 { class: "so-leitor", "Aparência" }
        section { class: "cartao",
            h2 { "Aparência" }
            Opcoes { rotulo: "Tema", valor: Some(tema()),
                opcoes: vec![(String::new(), "Igual ao aparelho".into()), ("claro".into(), "Claro".into()), ("escuro".into(), "Escuro".into())],
                ao_mudar: move |t: String| { guarda::usar_tema(&t); tema.set(t) } }
            p { class: "nota", "Vale só neste aparelho, para todos os cofres." }
        }
        if instalacao() != "instalado" {
            section { class: "cartao",
                h2 { "Usar como aplicativo" }
                p { "O BoongoMoney ganha um ícone na tela inicial e abre mesmo sem internet." }
                match instalacao().as_str() {
                    "pronto" => rsx! {
                        button { class: "opcao", onclick: move |_| async move { let _ = guarda::instalar().await; instalacao.set(guarda::instalacao()); }, "Instalar neste aparelho" }
                    },
                    "iphone" => rsx! { p { class: "nota", "No iPhone e no iPad: toque em Compartilhar e em “Adicionar à Tela de Início”." } },
                    _ => rsx! { p { class: "nota", "Abra o menu do navegador e toque em “Instalar app” ou “Adicionar à tela inicial”." } },
                }
            }
        }
    }
}

#[component]
pub fn PrimeirosPassos(passos: Passos, vazio: bool) -> Element {
    let mut app = usar_app();
    let mes = mes_atual();
    let lista = [
        (
            passos.receita,
            "Informar o que você recebe",
            "Salário ou outra renda do mês",
            Folha::Receita(Receita {
                mes: mes.clone(),
                ..Default::default()
            }),
        ),
        (
            passos.conta,
            "Cadastrar as contas do mês",
            "Aluguel, internet, escola",
            Folha::Conta(Conta { mes, ..Default::default() }),
        ),
        (
            passos.cartao,
            "Cadastrar um cartão",
            "Com o fechamento, o app sugere a fatura",
            Folha::Cartao(Cartao::default(), false),
        ),
        (passos.gasto, "Lançar um gasto", "No cartão, por Pix ou em dinheiro", Folha::Novo),
    ];
    let feitos = lista.iter().filter(|p| p.0).count();
    rsx! {
        section { class: "cartao fatura passos",
            header { h2 { "Primeiros passos" } strong { class: "suave", "{feitos} de 4" } }
            p { class: "nota",
                if vazio { "Ainda não há gastos nem receitas neste cofre. " }
                "Com estes passos, o app já mostra quanto sobra no mês."
            }
            ol { class: "lista setas",
                for (feito, nome, sobre, folha) in lista {
                    li { key: "{nome}", class: if feito { "feito" },
                        span { class: "marca", "aria-hidden": "true", span { if feito { "✓" } } }
                        if feito { p { "{nome}" span { class: "so-leitor", " (feito)" } } } else {
                            button { onclick: move |_| app.folha.set(Some(folha.clone())), span { class: "nome", "{nome}" } small { "{sobre}" } }
                        }
                    }
                }
            }
            button { class: "discreto", onclick: move |_| {
                if let Err(e) = app.registrar("Primeiros passos dispensados".into(), dispensar) { app.aviso.set(Some(e.to_string())) }
                }, "Não preciso disso" }
        }
    }
}
