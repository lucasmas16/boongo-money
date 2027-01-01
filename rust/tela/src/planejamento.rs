//! Planejamento: limite por categoria e tudo o que se repete.
use crate::{
    app::{mes_atual, usar_app, App},
    cofre_tela::Aba,
    lancar::{fechar, Folha, Janela},
    pecas::*,
};
use cofre::{
    fechamento::Conta,
    lancamentos::{editar, nomes_dos_cartoes, Alcance, Compra, Gasto},
    planejamento::*,
    Erro,
};
use dioxus::prelude::*;
use nucleo::{
    dinheiro::formatar,
    mes::{abreviado, curta, extenso, somar},
};

// ---------- Orçamento ----------

#[component]
pub fn PaginaOrcamento(ir: EventHandler<Aba>) -> Element {
    let mut app = usar_app();
    let mes = (app.mes)();
    let o = match app.consultar(|c| orcamento(c, &mes)) {
        Ok(o) => o,
        Err(e) => return rsx! { p { class: "erro caixa", role: "alert", "Não foi possível montar o orçamento: {e}" } },
    };
    let limite: i64 = o.com_limite().filter_map(|k| k.limite).sum();
    let gasto: i64 = o.com_limite().map(|k| k.gasto).sum();
    let passaram = o.com_limite().filter(|k| k.passou()).count();
    let (com, sem): (Vec<_>, Vec<_>) = o.categorias.into_iter().partition(|k| k.limite.is_some());
    let resta = limite - gasto;
    rsx! {
        h2 { class: "so-leitor", "Orçamento por categoria" }
        PassadorDoMes {}
        div { class: "colunas",
            if com.is_empty() {
                section { class: "cartao", h2 { "Quanto você quer gastar?" } p { class: "nota", "Toque em uma categoria e defina um limite por mês. O app mostra quanto ainda resta." } }
            } else {
                section { class: "cartao",
                    h2 { class: "suave", if resta < 0 { "Passou dos limites em" } else { "Ainda pode gastar" } }
                    p { class: if resta < 0 { "total negativo" } else { "total" }, {formatar(resta.abs())} }
                    p { class: "nota", "{formatar(gasto)} de {formatar(limite)}, somando faturas, contas e Pix de {extenso(&mes)}." }
                    if passaram > 0 { p { class: "nota alerta", if passaram == 1 { "1 categoria passou do limite." } else { "{passaram} categorias passaram do limite." } } }
                }
            } div {
                if !com.is_empty() {
                    section { class: "cartao fatura", h3 { "Com limite" }
                        ul { class: "lista", for k in com { LinhaCategoria { key: "{k.id}", categoria: k } } }
                    }
                }
                section { class: "cartao fatura", h3 { "Sem limite" }
                    ul { class: "lista",
                        for k in sem { LinhaCategoria { key: "{k.id}", categoria: k } }
                        if o.sem_categoria != 0 {
                            li { button { onclick: move |_| ir.call(Aba::Lancamentos), span { class: "nome", "Sem categoria" } span { class: "valor", {formatar(o.sem_categoria)} } small { "Toque para ver os lançamentos e escolher a categoria" } } }
                        }
                    }
                    button { class: "discreto", onclick: move |_| app.folha.set(Some(Folha::Categoria(Categoria::default()))), "Nova categoria" }
                }
            }
        }
    }
}

#[component]
fn LinhaCategoria(categoria: Categoria) -> Element {
    let mut app = usar_app();
    let k = categoria.clone();
    let sobre = match k.limite {
        Some(l) if k.passou() => format!("Passou {} do limite de {}", formatar(k.gasto - l), formatar(l)),
        Some(l) => format!("Restam {} de {}", formatar(l - k.gasto), formatar(l)),
        None if k.media > 0 => format!("Média de {} por mês", formatar(k.media)),
        None => String::new(),
    };
    rsx! {
        li {
            button { onclick: move |_| app.folha.set(Some(Folha::Categoria(categoria.clone()))),
                span { class: "nome", "{k.nome}" }
                span { class: "valor", {formatar(k.gasto)} }
                if k.limite.is_some() {
                    span { class: if k.passou() { "medidor passou" } else { "medidor" }, "aria-hidden": "true", i { style: "width: {k.uso().clamp(0, 100)}%" } }
                }
                if !sobre.is_empty() { small { class: if k.passou() { "passou" }, "{sobre}" } }
            }
        }
    }
}

#[component]
pub fn FormCategoria(categoria: Categoria) -> Element {
    let app = usar_app();
    let a = categoria;
    let novo = a.id.is_empty();
    let mut limite = use_signal(|| a.limite.unwrap_or(0));
    let nome = use_signal(|| a.nome.clone());
    let mut tentou = use_signal(|| false);
    let mut erro = use_signal(|| None::<String>);
    let em_uso = !novo && app.consultar(|c| categoria_em_uso(c, &a.id)).unwrap_or(true);
    let n = Categoria {
        nome: nome.read().trim().into(),
        limite: Some(limite()).filter(|l| *l > 0),
        ..a.clone()
    };
    let mudou = n != a;
    let sem_nome = n.nome.is_empty();
    let enviar = move |()| {
        tentou.set(true);
        if sem_nome {
            return;
        }
        if !mudou {
            return fechar(app);
        }
        let texto = if novo { "Categoria criada" } else { "Categoria alterada" };
        match app.registrar(texto.into(), |c| salvar_categoria(c, &n)) {
            Ok(()) => fechar(app),
            Err(e) => erro.set(Some(e.to_string())),
        }
    };
    let (id, media) = (a.id.clone(), a.media);
    rsx! {
        Janela { titulo: if novo { "Nova categoria" } else { "Editar categoria" }, mudou, ao_enviar: enviar,
            Campo { id: "categoria-nome", rotulo: "Nome", valor: nome, foco: novo, erro: (tentou() && sem_nome).then(|| "Informe o nome da categoria.".to_string()) }
            CampoValor { valor: limite, foco: !novo, rotulo: "Limite por mês" }
            p { class: "nota", "Deixe em zero para não ter limite. Ele vale para todos os meses." }
            if media > 0 && limite() != media {
                button { r#type: "button", class: "opcao", onclick: move |_| limite.set(media), "Usar a média: {formatar(media)}" }
            }
            if let Some(e) = erro() { p { class: "erro", role: "alert", "{e}" } }
            button { class: "salvar", "Salvar" }
            if !novo && !em_uso {
                button { r#type: "button", class: "opcao perigo", onclick: move |_| match app.registrar("Categoria excluída".into(), |c| excluir_categoria(c, &id)) {
                    Ok(()) => fechar(app),
                    Err(e) => erro.set(Some(e.to_string())),
                    }, "Excluir categoria" }
            }
        }
    }
}

// ---------- O que se repete ----------

fn fazer(mut app: App, texto: String, f: impl FnOnce(&cofre::Conexao) -> Result<(), Erro>) {
    if let Err(e) = app.registrar(texto, f) {
        app.aviso.set(Some(e.to_string()));
    }
}

#[component]
pub fn PaginaFixos() -> Element {
    let mut app = usar_app();
    let atual = mes_atual();
    let (f, cartoes) = match app.consultar(|c| Ok((fixos(c, &atual)?, nomes_dos_cartoes(c)?))) {
        Ok(d) => d,
        Err(e) => return rsx! { p { class: "erro caixa", role: "alert", "Não foi possível montar a lista: {e}" } },
    };
    let (por_mes, reserva) = (f.por_mes(), f.reserva());
    let (mensais, anuais, assinaturas) = (f.total_mensais(), f.total_anuais(), f.total_assinaturas());
    let cartao = |id: &str| cartoes.iter().find(|k| k.0 == id).map(|k| k.1.clone()).unwrap_or_default();
    let nova = move |anual: bool| {
        let conta = Conta {
            mes: mes_atual(),
            anual,
            ..Default::default()
        };
        app.folha.set(Some(Folha::Conta(conta)))
    };
    let mut nova_mensal = nova;
    let mut nova_anual = nova;
    rsx! {
        h2 { class: "so-leitor", "Contas fixas e assinaturas" }
        div { class: "colunas",
            section { class: "cartao",
                h2 { class: "suave", "Compromisso fixo por mês" }
                p { class: "total", {formatar(por_mes)} }
                dl { class: "detalhe",
                    dt { "Contas de todo mês" } dd { {formatar(mensais)} }
                    dt { "Assinaturas no cartão" } dd { {formatar(assinaturas)} }
                    dt { "Separar para as contas do ano" } dd { {formatar(reserva)} }
                    dt { class: "sobra", "Em um ano" } dd { class: "sobra", {formatar((mensais + assinaturas) * 12 + anuais)} }
                }
            }
            div {
                section { class: "cartao fatura",
                    header { div { h3 { "Contas do ano" } small { "Como IPVA, IPTU e seguro" } } strong { {formatar(anuais)} } }
                    if f.anuais.is_empty() { p { class: "nota", "Cadastre o que vence uma vez por ano. O app divide por 12 e mostra quanto separar por mês." } }
                    ul { class: "lista",
                        for k in f.anuais.iter().cloned() {
                            li { key: "{k.serie:?}", button { onclick: { let k = k.clone(); move |_| app.folha.set(Some(Folha::Conta(k.clone()))) },
                                span { class: "nome", "{k.descricao}" } span { class: "valor", {formatar(k.valor)} }
                                small { {
                                    let quando = k.vencimento.as_deref().map(|v| format!("{}/{}", curta(v), &v[..4])).unwrap_or_else(|| extenso(&k.mes));
                                    format!("vence {quando} · {} por mês", formatar((k.valor + 11) / 12))
                                } }
                            } }
                        }
                    }
                    button { class: "discreto", onclick: move |_| nova_anual(true), "Adicionar conta do ano" }
                }
                section { class: "cartao fatura",
                    header { div { h3 { "Assinaturas no cartão" } small { "Pelo preço de agora" } } strong { {formatar(assinaturas)} } }
                    if f.assinaturas.is_empty() { p { class: "nota", "Ao lançar um gasto no cartão, marque “Repete todo mês (assinatura)”." } }
                    ul { class: "lista",
                        for a in f.assinaturas.iter().cloned() { LinhaAssinatura { key: "{a.gasto.id}", cartao: cartao(&a.gasto.cartao), assinatura: a } }
                    }
                    if !f.parecem.is_empty() {
                        details {
                            summary { "Parecem assinaturas ({f.parecem.len()})" }
                            p { class: "nota", "Cobradas no mesmo lugar em 3 meses seguidos. Ainda não entram na conta." }
                            ul { class: "versoes",
                                for g in f.parecem.iter().cloned() {
                                    li { key: "{g.id}", span { "{g.onde}" br {} small { "{formatar(g.valor)} · {cartao(&g.cartao)}" } }
                                        button { "aria-label": "É assinatura: {g.onde}", onclick: move |_| fazer(app, format!("{} agora é assinatura", g.onde), |c| virar_assinatura(c, &g)), "É assinatura" } }
                                }
                            }
                        }
                    }
                }
                section { class: "cartao fatura",
                    header { h3 { "Contas de todo mês" } strong { {formatar(mensais)} } }
                    if f.mensais.is_empty() { p { class: "nota", "Aluguel, internet, escola: o que se paga todo mês fora do cartão." } }
                    ul { class: "lista",
                        for k in f.mensais.iter().cloned() {
                            li { key: "{k.serie:?}", button { onclick: { let k = k.clone(); move |_| app.folha.set(Some(Folha::Conta(k.clone()))) },
                                span { class: "nome", "{k.descricao}" } span { class: "valor", {formatar(k.valor)} }
                                small { {
                                    [
                                        k.dia.map(|d| format!("dia {d}")),
                                        (k.mes > atual).then(|| format!("a partir de {}", extenso(&k.mes))),
                                        k.variavel.then(|| "valor muda".to_string()),
                                        k.fim.as_ref().map(|f| format!("até {}", extenso(f))),
                                    ].into_iter().flatten().collect::<Vec<_>>().join(" · ")
                                } }
                            } }
                        }
                    }
                    button { class: "discreto", onclick: move |_| nova_mensal(false), "Adicionar conta de todo mês" }
                }
            }
        }
    }
}

fn virar_assinatura(c: &cofre::Conexao, g: &Gasto) -> Result<(), Erro> {
    let n = Compra {
        cartao: g.cartao.clone(),
        fatura: g.fatura.clone(),
        onde: g.onde.clone(),
        descricao: g.descricao.clone(),
        data: g.data.clone(),
        valor: g.valor,
        demais: g.valor,
        inicio: 1,
        total: 1,
        recorrente: true,
        categoria: g.categoria.clone(),
    };
    editar(c, &g.id, &n, Alcance::SoEste)
}

#[component]
fn LinhaAssinatura(assinatura: Assinatura, cartao: String) -> Element {
    let mut app = usar_app();
    let a = assinatura;
    let g = a.gasto.clone();
    let atual = mes_atual();
    let mut sobre = vec![cartao];
    if g.fatura > atual {
        sobre.push(format!("a partir de {}", abreviado(&g.fatura)));
    }
    if let Some((mes, valor)) = &a.depois {
        sobre.push(format!("muda para {} em {}", formatar(*valor), abreviado(mes)));
    }
    sobre.push(if a.segue {
        format!("lançada até {}", abreviado(&a.ate))
    } else {
        "última fatura neste mês, fora da soma".into()
    });
    let acabando = a.ate <= somar(&atual, 2);
    let abrir = g.clone();
    rsx! {
        li { class: if !a.segue { "pago" },
            button { onclick: move |_| app.folha.set(Some(Folha::Gasto(abrir.clone()))),
                span { class: "nome", "{g.onde}" } span { class: "valor", {formatar(g.valor)} }
                small { {sobre.join(" · ")} }
            }
            if acabando {
                button { class: "renovar", "aria-label": "Lançar mais 12 meses de {g.onde}", onclick: move |_| fazer(app, format!("{} lançada por mais 12 meses", g.onde), |c| renovar_assinatura(c, &g)), "Continua? Lançar mais 12 meses" }
            }
        }
    }
}
