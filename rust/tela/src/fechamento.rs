//! Fechamento: o que entra, o que falta pagar e o que pede atenção no mês, tudo em uma página.
use crate::{
    app::{dia, mes_atual, usar_app, App},
    cofre_tela::Aba,
    lancar::Folha,
    pecas::*,
};
use cofre::{fechamento::*, Conexao, Erro};
use dioxus::prelude::*;
use nucleo::{
    dinheiro::formatar,
    mes::{curta, extenso, nome},
};

/// Pendências à vista; as outras ficam em "Ver mais".
const A_VISTA: usize = 4;

#[derive(Clone, PartialEq)]
enum Item {
    Conta(Conta),
    Fatura(Fatura),
}

impl Item {
    fn vencimento(&self) -> &Option<String> {
        match self {
            Item::Conta(k) => &k.vencimento,
            Item::Fatura(f) => &f.vencimento,
        }
    }
}

/// Registra a ação e oferece "Desfazer"; se falhar, avisa no topo.
fn fazer(mut app: App, texto: String, f: impl FnOnce(&Conexao) -> Result<(), Erro>) {
    if let Err(e) = app.registrar(texto, f) {
        app.aviso.set(Some(e.to_string()));
    }
}

#[component]
pub fn PaginaFechamento(ir: EventHandler<Aba>) -> Element {
    let mut app = usar_app();
    let mes = (app.mes)();
    let atual = mes_atual();
    let dados = app.consultar(|c| Ok((fechamento(c, &mes, &atual)?, pendencias(c, &mes, &dia(0))?, encerradas(c)?)));
    let (f, pendencias, encerradas) = match dados {
        Ok(d) => d,
        Err(e) => return rsx! { p { class: "erro caixa", role: "alert", "Não foi possível montar o fechamento: {e}" } },
    };
    let sobra = f.sobra();
    let titulo = match (sobra < 0, mes < atual) {
        (false, false) => "Sobra prevista",
        (true, false) => "Falta prevista",
        (false, true) => "Sobrou no mês",
        (true, true) => "Faltou no mês",
    };
    let (receita, recebido, falta) = (f.receita(), f.recebido(), f.falta_pagar());
    let (total_faturas, total_contas) = (f.total_faturas(), f.total_contas());

    let mut itens: Vec<Item> = f.contas.iter().filter(|k| !k.fora()).cloned().map(Item::Conta).collect();
    itens.extend(f.faturas.iter().cloned().map(Item::Fatura));
    itens.sort_by(|a, b| (a.vencimento().is_none(), a.vencimento()).cmp(&(b.vencimento().is_none(), b.vencimento())));
    let receitas: Vec<_> = f.receitas.iter().filter(|r| !r.fora()).cloned().collect();
    let contas_fora: Vec<_> = f.contas.iter().filter(|k| k.fora()).cloned().collect();
    let receitas_fora: Vec<_> = f.receitas.iter().filter(|r| r.fora()).cloned().collect();
    let recomeco = if mes < atual { atual.clone() } else { mes.clone() };
    let mais = pendencias.len().saturating_sub(A_VISTA);
    let (nova_conta, nova_receita) = (mes.clone(), mes.clone());

    rsx! {
        h2 { class: "so-leitor", "Fechamento do mês" }
        PassadorDoMes {}
        div { class: "colunas",
            div {
                section { class: "cartao",
                    h2 { class: "suave", "{titulo}" }
                    p { class: if sobra < 0 { "total negativo" } else { "total" }, {formatar(sobra.abs())} }
                    dl { class: "detalhe",
                        dt { "Receitas" } dd { {formatar(receita)} }
                        if recebido < receita { dt { class: "dentro", "já recebido" } dd { {formatar(recebido)} } }
                        dt { "Faturas dos cartões" } dd { {formatar(total_faturas)} }
                        dt { "Contas e outros gastos" } dd { {formatar(total_contas)} }
                        dt { class: "sobra", "Falta pagar" } dd { class: "sobra", {formatar(falta)} }
                    }
                }
                if !pendencias.is_empty() {
                    section { class: "cartao pendencias",
                        h2 { "Precisa de atenção" }
                        ul { for (i, p) in pendencias.iter().take(A_VISTA).enumerate() { Aviso { key: "{i}-{p.texto}", p: p.clone(), ir } } }
                        if mais > 0 {
                            details {
                                summary { "Ver mais {mais}" }
                                ul { for (i, p) in pendencias.iter().skip(A_VISTA).enumerate() { Aviso { key: "{i}-{p.texto}", p: p.clone(), ir } } }
                            }
                        }
                    }
                }
            } div {
                section { class: "cartao fatura",
                    header { div { h3 { "Contas e faturas" } small { "Toque no círculo quando pagar" } } strong { {formatar(total_faturas + total_contas)} } }
                    if itens.is_empty() { p { class: "nota", "Nada a pagar em {extenso(&mes)}." } }
                    ul { class: "lista marcavel",
                        for item in itens {
                            match item {
                                Item::Conta(k) => rsx! { LinhaConta { key: "{k.id}{k.serie:?}", conta: k } },
                                Item::Fatura(f) => rsx! { LinhaFatura { key: "{f.cartao.id}", fatura: f, ir } },
                            }
                        }
                    }
                    button { class: "discreto", onclick: move |_| app.folha.set(Some(Folha::Conta(Conta { mes: nova_conta.clone(), ..Default::default() }))), "Adicionar conta fixa" }
                }
                section { class: "cartao fatura",
                    header { div { h3 { "Receitas" } } strong { {formatar(receita)} } }
                    if receitas.is_empty() { p { class: "nota", "Nenhuma receita em {extenso(&mes)}." } }
                    ul { class: "lista",
                        for r in receitas {
                            li { key: "{r.id}{r.serie:?}",
                                button { onclick: { let r = r.clone(); move |_| app.folha.set(Some(Folha::Receita(r.clone()))) },
                                    span { class: "nome", "{r.descricao}" }
                                    span { class: "valor", {formatar(r.valor)} }
                                    small { {[if r.recebido { "recebida" } else if r.variavel { "valor a confirmar" } else { "prevista" }.to_string(), if r.serie.is_some() { ate(&r.fim) } else { "só este mês".into() }].join(" · ")} }
                                }
                            }
                        }
                    }
                    button { class: "discreto", onclick: move |_| app.folha.set(Some(Folha::Receita(Receita { mes: nova_receita.clone(), ..Default::default() }))), "Adicionar receita" }
                }
                if !contas_fora.is_empty() || !receitas_fora.is_empty() {
                    details { class: "cartao guardadas",
                        summary { "Fora deste mês ({contas_fora.len() + receitas_fora.len()})" }
                        ul { class: "versoes",
                            for k in contas_fora {
                                li { key: "{k.id}", span { "{k.descricao}" }
                                    button { onclick: move |_| fazer(app, format!("{} voltou para o mês", k.descricao), |c| tirar_conta(c, &k, false)), "Colocar de volta" } }
                            }
                            for r in receitas_fora {
                                li { key: "{r.id}", span { "{r.descricao}" }
                                    button { onclick: move |_| fazer(app, format!("{} voltou para o mês", r.descricao), |c| tirar_receita(c, &r, false, &mes_atual())), "Colocar de volta" } }
                            }
                        }
                    }
                }
                if !encerradas.is_empty() {
                    details { class: "cartao guardadas",
                        summary { "Contas encerradas ({encerradas.len()})" }
                        ul { class: "versoes",
                            for (serie, descricao, fim) in encerradas {
                                li { key: "{serie}", span { "{descricao}" if !fim.is_empty() { br {} small { "até {extenso(&fim)}" } } }
                                    button { onclick: { let m = recomeco.clone(); move |_| fazer(app, format!("{descricao} se repete a partir de {}", extenso(&m)), |c| recomecar_conta(c, &serie, &m)) }, "Repetir de novo" } }
                            }
                        }
                    }
                }
            }
        }
    }
}

#[component]
fn Aviso(p: Pendencia, ir: EventHandler<Aba>) -> Element {
    let mut app = usar_app();
    let texto = p.texto.clone();
    let botao = match &p.acao {
        Acao::PagarConta(_) | Acao::PagarFatura(_) => "Já paguei".to_string(),
        Acao::ValorConta(_) | Acao::ValorReceita(_) => "Informar valor".into(),
        Acao::PagarMes(_) => "Já paguei tudo".into(),
        Acao::VerMes(m) => format!("Ver {}", nome(m)),
        Acao::Aviso(_, Some(_)) => "Ver fatura".into(),
        Acao::Aviso(_, None) => "Resolvido".into(),
    };
    let resolver = |app: App, id: String| fazer(app, "Aviso resolvido".into(), |c| resolver_aviso(c, &id));
    let com_fatura = match &p.acao {
        Acao::Aviso(id, Some(_)) => Some(id.clone()),
        _ => None,
    };
    rsx! {
        li {
            p { "{texto}" }
            div {
                button { "aria-label": "{botao}: {texto}",
                    onclick: move |_| match p.acao.clone() {
                        Acao::PagarConta(k) => fazer(app, format!("{} marcada como paga", k.descricao), |c| pagar_conta(c, &k, true)),
                        Acao::PagarFatura(f) => fazer(app, format!("Fatura do {} marcada como paga", f.cartao.nome), |c| pagar_fatura(c, &f, true)),
                        Acao::ValorConta(k) => app.folha.set(Some(Folha::Conta(k))),
                        Acao::ValorReceita(r) => app.folha.set(Some(Folha::Receita(r))),
                        Acao::PagarMes(m) => fazer(app, format!("Tudo de {} marcado como pago", nome(&m)), |c| pagar_mes(c, &m)),
                        Acao::VerMes(m) => app.mes.set(m),
                        Acao::Aviso(_, Some(m)) => { app.mes.set(m); ir.call(Aba::Lancamentos) }
                        Acao::Aviso(id, None) => resolver(app, id),
                    },
                    "{botao}"
                }
                if let Some(id) = com_fatura { button { "aria-label": "Resolvido: {texto}", onclick: move |_| resolver(app, id.clone()), "Resolvido" } }
            }
        }
    }
}

#[component]
fn Linha(nome: String, valor: i64, detalhe: String, pago: bool, ao_marcar: EventHandler<()>, ao_abrir: EventHandler<()>) -> Element {
    rsx! {
        li { class: if pago { "pago" },
            button { class: "marca", role: "checkbox", "aria-checked": "{pago}", "aria-label": "{nome}: paga", onclick: move |_| ao_marcar.call(()), span { "aria-hidden": "true", if pago { "✓" } } }
            button { onclick: move |_| ao_abrir.call(()),
                span { class: "nome", "{nome}" }
                span { class: "valor", {formatar(valor)} }
                small { "{detalhe}" }
            }
        }
    }
}

fn vence(vencimento: &Option<String>, pago: bool) -> Option<String> {
    let v = vencimento.as_ref()?;
    Some(format!("{} {}", if !pago && *v < dia(0) { "venceu" } else { "vence" }, curta(v)))
}

fn juntar(partes: [Option<String>; 3]) -> String {
    partes.into_iter().flatten().collect::<Vec<_>>().join(" · ")
}

fn frase(nome: &str, pago: bool) -> String {
    format!("{nome} {}", if pago { "marcada como paga" } else { "voltou a ficar em aberto" })
}

#[component]
fn LinhaConta(conta: Conta) -> Element {
    let mut app = usar_app();
    let tipo = if conta.anual && conta.fim.is_none() {
        "uma vez por ano".into()
    } else if conta.serie.is_some() {
        ate(&conta.fim)
    } else {
        "só este mês".into()
    };
    let situacao = if conta.pago {
        Some("paga".into())
    } else {
        conta.falta_valor().then(|| "valor a confirmar".to_string())
    };
    let detalhe = juntar([vence(&conta.vencimento, conta.pago), situacao, Some(tipo)]);
    let k = conta.clone();
    rsx! {
        Linha { nome: conta.descricao.clone(), valor: conta.valor, detalhe, pago: conta.pago,
            ao_marcar: move |_| fazer(app, frase(&k.descricao, !k.pago), |c| pagar_conta(c, &k, !k.pago)),
            ao_abrir: move |_| app.folha.set(Some(if conta.serie.is_some() { Folha::Conta(conta.clone()) } else { Folha::Avulso(conta.avulso()) })) }
    }
}

#[component]
fn LinhaFatura(fatura: Fatura, ir: EventHandler<Aba>) -> Element {
    let mut app = usar_app();
    let cartao = fatura.cartao.id.clone();
    let nome = format!("Fatura {}", fatura.cartao.nome);
    let detalhe = juntar([vence(&fatura.vencimento, fatura.paga), fatura.paga.then(|| "paga".into()), None]);
    rsx! {
        Linha { nome: nome.clone(), valor: fatura.total, detalhe, pago: fatura.paga,
            ao_marcar: move |_| fazer(app, frase(&nome, !fatura.paga), |c| pagar_fatura(c, &fatura, !fatura.paga)),
            ao_abrir: move |_| { app.cartao.set(cartao.clone()); ir.call(Aba::Cartoes) } }
    }
}
