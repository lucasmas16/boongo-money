//! Metas e reserva de emergência.
use crate::{
    app::{mes_atual, usar_app},
    lancar::{fechar, preenchido, Folha, Janela},
    pecas::*,
};
use cofre::{metas::*, patrimonio::investimentos, simular::projecao};
use dioxus::prelude::*;
use nucleo::{
    dinheiro::formatar,
    mes::{abreviado, extenso},
};
use std::collections::BTreeMap;

#[component]
pub fn PaginaMetas() -> Element {
    let mut app = usar_app();
    let atual = mes_atual();
    let (r, l, sobra) = match app.consultar(|c| Ok((reserva(c, &atual)?, metas(c)?, projecao(c, &atual)?))) {
        Ok((r, l, p)) => (r, l, p.tem_receita().then(|| p.sobra_media())),
        Err(e) => return rsx! { p { class: "erro caixa", role: "alert", "Não foi possível montar as metas: {e}" } },
    };
    let (feitas, ativas): (Vec<_>, Vec<_>) = l.into_iter().partition(|m| m.concluida);
    let por_mes: i64 = ativas.iter().filter_map(|m| m.por_mes(&atual)).sum();
    rsx! {
        h2 { class: "so-leitor", "Metas e reserva" }
        div { class: "colunas",
            CartaoReserva { reserva: r }
            section { class: "cartao fatura",
                h3 { "Metas" }
                if ativas.is_empty() { p { class: "nota", "Viagem, entrada da casa, troca do carro: diga quanto e até quando, e o app mostra quanto guardar por mês." } }
                if por_mes > 0 {
                    p { class: if sobra.is_some_and(|s| s < por_mes) { "nota alerta" } else { "nota" },
                        "Suas metas pedem {formatar(por_mes)} por mês."
                        if let Some(s) = sobra { if s > 0 { " A sobra média prevista é de {formatar(s)}." } else { " Não há sobra prevista nos próximos meses." } }
                    }
                }
                ul { class: "lista", for m in ativas { LinhaMeta { key: "{m.id}", meta: m } } }
                button { class: "discreto", onclick: move |_| app.folha.set(Some(Folha::Meta(Meta::default()))), "Nova meta" }
                if !feitas.is_empty() {
                    details { summary { "Concluídas ({feitas.len()})" } ul { class: "lista", for m in feitas { LinhaMeta { key: "{m.id}", meta: m } } } }
                }
            }
        }
    }
}

#[component]
fn CartaoReserva(reserva: Reserva) -> Element {
    let r = reserva;
    let d = r.decimos();
    let uso = (d * 10 / RECOMENDADO).clamp(0, 100);
    rsx! {
        section { class: "cartao",
            h2 { class: "suave", "Reserva de emergência" }
            if r.gasto == 0 {
                p { class: "nota", "Quando houver gastos lançados, o app mostra por quantos meses o seu dinheiro guardado duraria." }
            } else {
                p { class: "total", "{d / 10},{d % 10}" if d == 10 { " mês" } else { " meses" } }
                span { class: "medidor", "aria-hidden": "true", i { style: "width: {uso}%" } }
                p { class: if r.falta(MINIMO) > 0 { "nota alerta" } else { "nota" },
                    if r.falta(MINIMO) > 0 { "Faltam {formatar(r.falta(MINIMO))} para {MINIMO} meses, o mínimo recomendado." }
                    else if r.falta(RECOMENDADO) > 0 { "O mínimo está garantido. Faltam {formatar(r.falta(RECOMENDADO))} para {RECOMENDADO} meses." }
                    else { "Completa: cobre os {RECOMENDADO} meses recomendados." }
                }
                dl { class: "detalhe",
                    dt { "Guardado, fora de metas" } dd { {formatar(r.guardado)} }
                    dt { if r.do_historico { "Gasto médio por mês" } else { "Já comprometido por mês" } } dd { {formatar(r.gasto)} }
                }
                p { class: "nota", if r.do_historico { "O gasto é a média dos últimos 3 meses." } else { "Ainda não há meses anteriores. O gasto usa só o que já está previsto." } }
            }
        }
    }
}

#[component]
fn LinhaMeta(meta: Meta) -> Element {
    let mut app = usar_app();
    let m = meta.clone();
    let atual = mes_atual();
    let ja = m.alcancado();
    let prazo = m.data.as_deref().and_then(|d| d.get(..7)).map(abreviado);
    let sobre = match (m.falta(), m.por_mes(&atual), prazo) {
        _ if m.concluida => "Concluída".into(),
        (0, ..) => "Valor alcançado. Toque para concluir.".into(),
        (falta, Some(v), Some(p)) => format!("Faltam {}: {} por mês até {p}", formatar(falta), formatar(v)),
        (falta, None, Some(p)) => format!("Faltam {}. O prazo era {p}", formatar(falta)),
        (falta, ..) => format!("Faltam {}, sem data", formatar(falta)),
    };
    let uso = if m.alvo > 0 { (ja.max(0) * 100 / m.alvo).min(100) } else { 0 };
    rsx! {
        li {
            button { onclick: move |_| app.folha.set(Some(Folha::Meta(meta.clone()))),
                span { class: "nome", "{m.descricao}" } span { class: "valor", {formatar(m.alvo)} }
                if !m.concluida { span { class: "medidor", "aria-hidden": "true", i { style: "width: {uso}%" } } }
                small { if ja > 0 && !m.concluida && m.falta() > 0 { "Já tem {formatar(ja)}. " } "{sobre}" }
            }
        }
    }
}

#[component]
pub fn FormMeta(meta: Meta) -> Element {
    let app = usar_app();
    let a = meta;
    let novo = a.id.is_empty();
    let descricao = use_signal(|| a.descricao.clone());
    let alvo = use_signal(|| a.alvo);
    let data = use_signal(|| a.data.clone().unwrap_or_default());
    // Investimento marcado → texto do percentual.
    let mut marcados = use_signal(|| {
        a.partes
            .iter()
            .map(|p| (p.investimento.clone(), p.percentual.to_string()))
            .collect::<BTreeMap<_, _>>()
    });
    let mut tentou = use_signal(|| false);
    let mut erro = use_signal(|| None::<String>);
    let guardados = use_hook(|| {
        let mut l = app.consultar(investimentos).unwrap_or_default();
        // O que já é desta meta também está livre para ela.
        for i in l.iter_mut().filter(|_| !a.concluida) {
            i.livre += a.partes.iter().filter(|p| p.investimento == i.id).map(|p| p.percentual).sum::<i64>();
        }
        l.retain(|i| i.livre > 0 || a.partes.iter().any(|p| p.investimento == i.id));
        l
    });
    let lido = |t: &str| t.trim().parse::<i64>().ok().filter(|p| (1..=100).contains(p));
    let ruim = marcados.read().values().any(|t| lido(t).is_none());
    let partes = guardados
        .iter()
        .filter_map(|i| {
            Some(Parte {
                investimento: i.id.clone(),
                percentual: lido(marcados.read().get(&i.id)?)?,
                valor: i.valor(),
            })
        })
        .collect();
    let n = Meta {
        descricao: descricao.read().trim().into(),
        alvo: alvo(),
        data: preenchido(&data.read()),
        partes,
        ..a.clone()
    };
    let mudou = n != a;
    let (sem_nome, sem_valor) = (n.descricao.is_empty(), n.alvo == 0);
    let falta = |ruim: bool, texto: &str| (tentou() && ruim).then(|| texto.to_string());
    let atual = mes_atual();
    let resumo = match (n.falta(), n.por_mes(&atual)) {
        (0, _) => "O valor já foi alcançado.".to_string(),
        (_, Some(v)) => {
            let ate = n.data.as_deref().and_then(|d| d.get(..7)).map(extenso).unwrap_or_default();
            format!("Faltam {}. São {} por mês até {ate}.", formatar(n.falta()), formatar(v))
        }
        _ => format!("Faltam {}.", formatar(n.falta())),
    };
    let salvar = move |n: &Meta, texto: &str| match app.registrar(texto.into(), |c| salvar_meta(c, n)) {
        Ok(()) => fechar(app),
        Err(e) => erro.set(Some(e.to_string())),
    };
    let trocada = Meta {
        concluida: !a.concluida,
        ..n.clone()
    };
    let mut ao_salvar = salvar;
    let mut ao_trocar = salvar;
    let invalida = sem_nome || sem_valor || ruim;
    let enviar = move |()| {
        tentou.set(true);
        if invalida {
            return;
        }
        if !mudou && !novo {
            return fechar(app);
        }
        ao_salvar(&n, if novo { "Meta criada" } else { "Meta alterada" });
    };
    let (id, concluida) = (a.id.clone(), a.concluida);
    rsx! {
        Janela { titulo: if novo { "Nova meta" } else { "Editar meta" }, mudou, ao_enviar: enviar,
            Campo { id: "meta-nome", rotulo: "Qual é a meta?", valor: descricao, foco: novo, erro: falta(sem_nome, "Informe a meta.") }
            CampoValor { valor: alvo, rotulo: "Quanto custa?", erro: falta(sem_valor, "Informe o valor.") }
            Campo { id: "meta-data", rotulo: "Até quando? (opcional)", tipo: "date", valor: data }
            if !guardados.is_empty() {
                fieldset { class: "partes",
                    legend { "Dinheiro que já é desta meta" }
                    for i in guardados.iter().cloned() {
                        LinhaParte { key: "{i.id}", nome: i.nome.clone(), valor: i.valor(), livre: i.livre, texto: marcados.read().get(&i.id).cloned(),
                            ao_mudar: move |t: Option<String>| { let mut m = marcados.write(); match t { Some(t) => m.insert(i.id.clone(), t), None => m.remove(&i.id) }; } }
                    }
                    if let Some(e) = falta(ruim, "Use de 1 a 100 em cada parte.") { p { class: "erro", role: "alert", "{e}" } }
                }
            } else {
                p { class: "nota", "Para acompanhar quanto já juntou, cadastre o cofrinho ou a aplicação em Contas e investimentos." }
            }
            if alvo() > 0 { p { class: "resumo", "{resumo}" } }
            if let Some(e) = erro() { p { class: "erro", role: "alert", "{e}" } }
            button { class: "salvar", "Salvar" }
            if !novo {
                button { r#type: "button", class: "opcao", onclick: move |_| {
                    tentou.set(true);
                    if !invalida { ao_trocar(&trocada, if concluida { "Meta reaberta" } else { "Meta concluída" }) }
                    }, if concluida { "Reabrir meta" } else { "Concluir meta" } }
                button { r#type: "button", class: "opcao perigo", onclick: move |_| match app.registrar("Meta excluída".into(), |c| excluir_meta(c, &id)) {
                    Ok(()) => fechar(app),
                    Err(e) => erro.set(Some(e.to_string())),
                    }, "Excluir meta" }
            }
        }
    }
}

/// Um investimento para marcar e, marcado, a parte dele que é da meta.
#[component]
fn LinhaParte(nome: String, valor: i64, livre: i64, texto: Option<String>, ao_mudar: EventHandler<Option<String>>) -> Element {
    rsx! {
        div { class: "parte",
            label { class: "marcar",
                input { r#type: "checkbox", checked: texto.is_some(), onchange: move |ev| ao_mudar.call(ev.checked().then(|| livre.to_string())) }
                span { "{nome}" small { {formatar(valor)} if livre < 100 { " · {livre}% livre" } } }
            }
            if let Some(t) = &texto {
                label { class: "percentual", input { inputmode: "numeric", autocomplete: "off", value: "{t}", "aria-label": "Parte de {nome}, em %", oninput: move |ev| ao_mudar.call(Some(ev.value())) } "%" }
            }
        }
    }
}
