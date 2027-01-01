//! Contas bancárias, extrato, investimentos e o patrimônio.
use crate::{
    app::{dia, mes_atual, usar_app},
    cofre_tela::Aba,
    lancar::{fechar, preenchido, Folha, Janela},
    pecas::*,
};
use cofre::{fechamento::fechamento, patrimonio::*};
use dioxus::prelude::*;
use nucleo::{
    dinheiro::formatar,
    mes::{com_ano, curta, extenso, nome},
};

fn negativo(v: i64) -> &'static str {
    if v < 0 {
        "valor negativo"
    } else {
        "valor"
    }
}

/// "rendeu R$ 50,00 (5,0%)".
fn rendimento(aplicado: i64, valor: i64) -> Option<String> {
    let ganho = valor - aplicado;
    if ganho == 0 || aplicado <= 0 {
        return None;
    }
    let decimos = ganho.abs() * 1000 / aplicado;
    let verbo = if ganho > 0 { "rendeu" } else { "perdeu" };
    Some(format!("{verbo} {} ({},{}%)", formatar(ganho.abs()), decimos / 10, decimos % 10))
}

#[component]
pub fn PaginaPatrimonio(ir: EventHandler<Aba>) -> Element {
    let mut app = usar_app();
    let (p, contas, investidos) = match app.consultar(|c| Ok((patrimonio(c, &mes_atual())?, contas_bancarias(c)?, investimentos(c)?))) {
        Ok(d) => d,
        Err(e) => return rsx! { p { class: "erro caixa", role: "alert", "Não foi possível montar a página: {e}" } },
    };
    let aplicado: i64 = investidos.iter().map(|i| i.aplicado).sum();
    let novo = Investimento {
        tipo: TIPOS[0].0.into(),
        ..Default::default()
    };
    rsx! {
        h2 { class: "so-leitor", "Contas e investimentos" }
        div { class: "colunas",
            section { class: "cartao",
                h2 { class: "suave", "Seu patrimônio" }
                p { class: if p.total() < 0 { "total negativo" } else { "total" }, {formatar(p.total())} }
                dl { class: "detalhe",
                    dt { "Nas contas" } dd { {formatar(p.contas)} }
                    dt { "Investido" } dd { {formatar(p.investido)} }
                    dt { "Compras no cartão a pagar" } dd { {formatar(-p.a_pagar)} }
                }
            }
            div {
                section { class: "cartao fatura",
                    header { h3 { "Contas bancárias" } strong { {formatar(p.contas)} } }
                    if contas.is_empty() { p { class: "nota", "Cadastre suas contas com o saldo de hoje para saber quanto você tem guardado." } }
                    ul { class: "lista setas",
                        for k in contas {
                            li { key: "{k.id}",
                                button { onclick: { let id = k.id.clone(); move |_| { app.conta.set(id.clone()); ir.call(Aba::Extrato) } },
                                    span { class: "nome", {k.nome()} } span { class: negativo(k.saldo), {formatar(k.saldo)} }
                                    if let Some(d) = &k.data { small { "saldo de {curta(d)}" } }
                                }
                            }
                        }
                    }
                    button { class: "discreto", onclick: move |_| app.folha.set(Some(Folha::Banco(ContaBancaria::default()))), "Nova conta" }
                }
                section { class: "cartao fatura",
                    header { h3 { "Investimentos" } strong { {formatar(p.investido)} } }
                    if investidos.is_empty() { p { class: "nota", "Poupança, cofrinho, CDB, Tesouro, ações: o que está guardado para render." } }
                    if let Some(r) = rendimento(aplicado, p.investido) { p { class: "nota", "No total, {r}." } }
                    ul { class: "lista",
                        for i in investidos {
                            li { key: "{i.id}",
                                button { onclick: { let i = i.clone(); move |_| app.folha.set(Some(Folha::Investimento(i.clone()))) },
                                    span { class: "nome", "{i.nome}" } span { class: "valor", {formatar(i.valor())} }
                                    small { {
                                        [
                                            Some(i.tipo_por_extenso().to_string()),
                                            i.indexador.clone(),
                                            rendimento(i.aplicado, i.valor()),
                                            i.resgate.as_deref().map(|d| format!("resgate em {}", com_ano(d))),
                                        ].into_iter().flatten().collect::<Vec<_>>().join(" · ")
                                    } }
                                }
                            }
                        }
                    }
                    button { class: "discreto", onclick: move |_| app.folha.set(Some(Folha::Investimento(novo.clone()))), "Novo investimento" }
                }
            }
        }
    }
}

// ---------- Uma conta e o extrato dela ----------

#[component]
pub fn PaginaExtrato(ir: EventHandler<Aba>) -> Element {
    let mut app = usar_app();
    let (mes, atual, id) = ((app.mes)(), mes_atual(), (app.conta)());
    let dados = app.consultar(|c| {
        let conta = contas_bancarias(c)?.into_iter().find(|k| k.id == id);
        let mut saem = fechamento(c, &mes, &atual)?.contas;
        saem.retain(|k| k.banco.as_ref() == Some(&id) && !k.fora());
        Ok((conta, extrato(c, &id, &mes)?, saem))
    });
    let (conta, e, saem) = match dados {
        Ok((Some(k), e, l)) => (k, e, l),
        Ok(_) => {
            return rsx! { section { class: "cartao", h2 { "Esta conta não existe mais" } button { class: "opcao", onclick: move |_| ir.call(Aba::Patrimonio), "Ver contas e investimentos" } } }
        }
        Err(e) => return rsx! { p { class: "erro caixa", role: "alert", "Não foi possível abrir o extrato: {e}" } },
    };
    let aberto: i64 = saem.iter().filter(|k| !k.pago).map(|k| k.valor).sum();
    let a_editar = conta.clone();
    rsx! {
        h2 { class: "so-leitor", "Conta {conta.nome()}" }
        PassadorDoMes {}
        div { class: "colunas",
            section { class: "cartao",
                h2 { class: "suave", {conta.nome()} }
                p { class: if conta.saldo < 0 { "total negativo" } else { "total" }, {formatar(conta.saldo)} }
                if let Some(d) = &conta.data { p { class: "nota", "Saldo de {com_ano(d)}." } }
                dl { class: "detalhe",
                    if mes == atual && aberto > 0 {
                        dt { "Contas fixas a pagar em {nome(&mes)}" } dd { {formatar(-aberto)} }
                        dt { class: "sobra", "Fica na conta" } dd { class: "sobra", {formatar(conta.saldo - aberto)} }
                    }
                    if let Some(v) = conta.cheque { dt { "Cheque especial" } dd { {formatar(v)} } }
                }
                button { class: "opcao", onclick: move |_| app.folha.set(Some(Folha::Banco(a_editar.clone()))), "Atualizar saldo ou editar" }
            }
            div {
                section { class: "cartao fatura",
                    h3 { "Extrato de {extenso(&mes)}" }
                    if e.movimentos.is_empty() {
                        p { class: "nota", "Sem extrato neste mês. Baixe o arquivo no app do banco e importe aqui." }
                    } else {
                        dl { class: "detalhe",
                            dt { "Entrou" } dd { {formatar(e.entradas())} }
                            dt { "Saiu" } dd { {formatar(-e.saidas())} }
                        }
                        if !e.completo { p { class: "nota", "O arquivo importado não ia até o fim do mês." } }
                        ul { class: "lista",
                            for m in e.movimentos {
                                li { key: "{m.id}",
                                    button { onclick: { let m = m.clone(); move |_| app.folha.set(Some(Folha::Movimento(m.clone()))) },
                                        span { class: "nome", "{m.descricao}" } span { class: "valor", {formatar(m.valor)} }
                                        small { class: if m.conferir { "alerta" },
                                            {m.data.as_deref().map(curta).unwrap_or_default()} if m.conferir { " · tarifa, juros ou seguro: vale conferir" }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    button { class: "discreto", onclick: move |_| ir.call(Aba::Importar), "Importar extrato" }
                }
                if !saem.is_empty() {
                    section { class: "cartao fatura",
                        h3 { "Contas fixas que saem daqui" }
                        ul { class: "lista",
                            for k in saem {
                                li { key: "{k.serie:?}", class: if k.pago { "pago" },
                                    button { onclick: { let k = k.clone(); move |_| app.folha.set(Some(Folha::Conta(k.clone()))) },
                                        span { class: "nome", "{k.descricao}" } span { class: "valor", {formatar(k.valor)} }
                                        small { {
                                            let vence = k.vencimento.as_deref().map(|v| format!("vence {}", curta(v)));
                                            if k.pago { "paga".to_string() } else { vence.unwrap_or_default() }
                                        } }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

#[component]
pub fn FormMovimento(movimento: Movimento) -> Element {
    let app = usar_app();
    let m = movimento;
    let id = m.id.clone();
    let mut erro = use_signal(|| None::<String>);
    rsx! {
        Janela { titulo: "Lançamento do extrato", mudou: false, ao_enviar: move |()| fechar(app),
            p { class: "total", {formatar(m.valor)} }
            p { "{m.descricao}" }
            dl { class: "detalhe",
                if let Some(d) = &m.data { dt { "Data" } dd { {com_ano(d)} } }
                if let Some(s) = m.saldo { dt { "Saldo depois" } dd { {formatar(s)} } }
            }
            if let Some(e) = erro() { p { class: "erro", role: "alert", "{e}" } }
            button { class: "salvar", "Fechar" }
            button { r#type: "button", class: "opcao perigo", onclick: move |_| match app.registrar("Lançamento excluído do extrato".into(), |c| excluir_movimento(c, &id)) {
                Ok(()) => fechar(app),
                Err(e) => erro.set(Some(e.to_string())),
                }, "Excluir do extrato" }
        }
    }
}

#[component]
pub fn FormBanco(conta: ContaBancaria) -> Element {
    let app = usar_app();
    let a = conta;
    let novo = a.id.is_empty();
    let banco = use_signal(|| a.banco.clone());
    let apelido = use_signal(|| a.apelido.clone().unwrap_or_default());
    let saldo = use_signal(|| a.saldo.abs());
    let mut no_vermelho = use_signal(|| a.saldo < 0);
    let cheque = use_signal(|| a.cheque.unwrap_or(0));
    let mut tentou = use_signal(|| false);
    let mut erro = use_signal(|| None::<String>);
    let n = ContaBancaria {
        banco: banco.read().trim().into(),
        apelido: preenchido(&apelido.read()),
        saldo: if no_vermelho() { -saldo() } else { saldo() },
        cheque: Some(cheque()).filter(|v| *v > 0),
        ..a.clone()
    };
    let mudou = n != a;
    let sem_nome = n.banco.is_empty();
    let enviar = move |()| {
        tentou.set(true);
        if sem_nome {
            return;
        }
        if !mudou {
            return fechar(app);
        }
        let texto = if novo { "Conta cadastrada" } else { "Conta alterada" };
        match app.registrar(texto.into(), |c| salvar_conta_bancaria(c, &n, &dia(0))) {
            Ok(_) => fechar(app),
            Err(e) => erro.set(Some(e.to_string())),
        }
    };
    let id = a.id.clone();
    rsx! {
        Janela { titulo: if novo { "Nova conta bancária" } else { "Editar conta bancária" }, mudou, ao_enviar: enviar,
            if !novo { CampoValor { valor: saldo, foco: true, rotulo: "Saldo de hoje" } }
            Campo { id: "banco-nome", rotulo: "Qual banco?", valor: banco, foco: novo, erro: (tentou() && sem_nome).then(|| "Informe o banco.".to_string()) }
            if novo { CampoValor { valor: saldo, rotulo: "Saldo de hoje" } }
            label { class: "marcar", input { r#type: "checkbox", checked: no_vermelho(), onchange: move |ev| no_vermelho.set(ev.checked()) } "O saldo está negativo" }
            Campo { id: "apelido", rotulo: "Apelido (opcional)", valor: apelido }
            CampoValor { id: "cheque", valor: cheque, rotulo: "Cheque especial (opcional)" }
            if let Some(e) = erro() { p { class: "erro", role: "alert", "{e}" } }
            button { class: "salvar", "Salvar" }
            if !novo {
                button { r#type: "button", class: "opcao perigo", onclick: move |_| match app.registrar("Conta excluída".into(), |c| excluir_conta_bancaria(c, &id)) {
                    Ok(()) => fechar(app),
                    Err(e) => erro.set(Some(e.to_string())),
                    }, "Excluir conta e extrato" }
            }
        }
    }
}

#[component]
pub fn FormInvestimento(investimento: Investimento) -> Element {
    let app = usar_app();
    let a = investimento;
    let novo = a.id.is_empty();
    let nome = use_signal(|| a.nome.clone());
    let mut tipo = use_signal(|| a.tipo.clone());
    let indexador = use_signal(|| a.indexador.clone().unwrap_or_default());
    let aplicado = use_signal(|| a.aplicado);
    let atual = use_signal(|| a.atual.unwrap_or(0));
    let aplicado_em = use_signal(|| a.aplicado_em.clone().unwrap_or_default());
    let resgate = use_signal(|| a.resgate.clone().unwrap_or_default());
    let mut tentou = use_signal(|| false);
    let mut erro = use_signal(|| None::<String>);
    let n = Investimento {
        nome: nome.read().trim().into(),
        tipo: tipo(),
        indexador: preenchido(&indexador.read()),
        aplicado: aplicado(),
        atual: Some(atual()).filter(|v| *v > 0),
        aplicado_em: preenchido(&aplicado_em.read()),
        resgate: preenchido(&resgate.read()),
        ..a.clone()
    };
    let mudou = n != a;
    let (sem_nome, sem_valor) = (n.nome.is_empty(), n.aplicado == 0);
    let falta = |ruim: bool, texto: &str| (tentou() && ruim).then(|| texto.to_string());
    let enviar = move |()| {
        tentou.set(true);
        if sem_nome || sem_valor {
            return;
        }
        if !mudou {
            return fechar(app);
        }
        let texto = if novo { "Investimento cadastrado" } else { "Investimento alterado" };
        match app.registrar(texto.into(), |c| salvar_investimento(c, &n)) {
            Ok(()) => fechar(app),
            Err(e) => erro.set(Some(e.to_string())),
        }
    };
    let (id, metas) = (a.id.clone(), a.metas.join(", "));
    let hoje = |foco| rsx! { CampoValor { id: "atual", valor: atual, foco, rotulo: "Quanto vale hoje" } p { class: "nota", "Deixe em zero se não souber. O app usa o valor aplicado." } };
    rsx! {
        Janela { titulo: if novo { "Novo investimento" } else { "Editar investimento" }, mudou, ao_enviar: enviar,
            // Quem volta aqui quase sempre quer só atualizar o valor.
            if !novo { {hoje(true)} }
            Campo { id: "investimento-nome", rotulo: "Onde está aplicado?", valor: nome, foco: novo, erro: falta(sem_nome, "Informe onde o dinheiro está aplicado.") }
            Lista { id: "tipo", rotulo: "Tipo", valor: tipo(), opcoes: TIPOS.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect::<Vec<_>>(), ao_mudar: move |v| tipo.set(v) }
            CampoValor { valor: aplicado, rotulo: "Quanto você aplicou", erro: falta(sem_valor, "Informe quanto você aplicou.") }
            if novo { {hoje(false)} }
            details { class: "mais", open: n_tem_mais(&a),
                summary { "Rendimento e datas" }
                Campo { id: "indexador", rotulo: "Rende por (CDI, IPCA, prefixado)", valor: indexador }
                Campo { id: "aplicado-em", rotulo: "Data da aplicação", tipo: "date", valor: aplicado_em }
                Campo { id: "resgate", rotulo: "Resgate previsto", tipo: "date", valor: resgate }
            }
            if let Some(e) = erro() { p { class: "erro", role: "alert", "{e}" } }
            button { class: "salvar", "Salvar" }
            if !novo {
                button { r#type: "button", class: "opcao perigo", onclick: move |_| match app.registrar("Investimento excluído".into(), |c| excluir_investimento(c, &id)) {
                    Ok(()) => fechar(app),
                    Err(e) => erro.set(Some(e.to_string())),
                    }, "Excluir investimento" }
                if !metas.is_empty() { p { class: "nota", "Se excluir, ele sai também das metas: {metas}." } }
            }
        }
    }
}

fn n_tem_mais(i: &Investimento) -> bool {
    i.indexador.is_some() || i.aplicado_em.is_some() || i.resgate.is_some()
}
