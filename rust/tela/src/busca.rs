//! Busca em todos os meses. Parcelas e meses da mesma compra ficam juntos; tocar em um lançamento abre a edição.
use crate::{
    app::{mes_atual, usar_app},
    lancar::Folha,
    pecas::*,
};
use cofre::{
    busca::*,
    lancamentos::{categorias, nomes_dos_cartoes},
};
use dioxus::prelude::*;
use nucleo::{
    categoria::padrao,
    dinheiro::formatar,
    mes::{abreviado, curta, extenso, somar},
};

/// Quantos resultados aparecem de cada vez.
const PAGINA: usize = 30;

/// O que está preenchido na busca. Fica guardado ao trocar de página e some ao bloquear.
#[derive(Clone, Default, PartialEq)]
pub struct Pedido {
    texto: String,
    /// "", "fora", "receitas" ou o id do cartão.
    onde: String,
    /// "", "nenhuma" ou o id da categoria.
    categoria: String,
    /// "", um dos atalhos de `periodo` ou "escolher".
    periodo: String,
    de: String,
    ate: String,
}

fn periodo(p: &Pedido, atual: &str) -> (Option<String>, Option<String>) {
    let ano: i32 = atual[..4].parse().unwrap_or_default();
    let (de, ate) = match p.periodo.as_str() {
        "3" => (somar(atual, -2), atual.to_string()),
        "12" => (somar(atual, -11), atual.to_string()),
        "ano" => (format!("{ano}-01"), format!("{ano}-12")),
        "anterior" => (format!("{}-01", ano - 1), format!("{}-12", ano - 1)),
        "escolher" => (p.de.clone(), p.ate.clone()),
        _ => return (None, None),
    };
    (Some(de), Some(ate))
}

fn filtro(p: &Pedido, atual: &str) -> Filtro {
    let (de, ate) = periodo(p, atual);
    Filtro {
        texto: p.texto.clone(),
        onde: match p.onde.as_str() {
            "" => Onde::Tudo,
            "fora" => Onde::ForaDoCartao,
            "receitas" => Onde::Receitas,
            id => Onde::Cartao(id.into()),
        },
        categoria: match p.categoria.as_str() {
            "" => Categoria::Qualquer,
            "nenhuma" => Categoria::Nenhuma,
            id => Categoria::Uma(id.into()),
        },
        de,
        ate,
    }
}

fn par(a: &str, b: &str) -> (String, String) {
    (a.into(), b.into())
}

#[component]
pub fn Busca() -> Element {
    let app = usar_app();
    let mut pedido = app.busca;
    let mut limite = use_signal(|| PAGINA);
    let atual = mes_atual();
    // Relê o cofre só quando algo muda nele, e não a cada letra.
    let tudo = use_memo(move || {
        app.consultar(|c| Ok((registros(c, &mes_atual())?, nomes_dos_cartoes(c)?, categorias(c)?)))
            .map_err(|e| e.to_string())
    });
    let tudo = tudo.read();
    let (registros, cartoes, nomes) = match &*tudo {
        Ok(d) => d,
        Err(e) => return rsx! { p { class: "erro caixa", role: "alert", "Não foi possível buscar: {e}" } },
    };
    let p = pedido();
    let f = filtro(&p, &atual);
    let vazio = f.vazio();
    let a = if vazio { Achados::default() } else { buscar(registros, &f, &atual) };
    let mut mudar = move |muda: &dyn Fn(&mut Pedido)| {
        muda(&mut pedido.write());
        limite.set(PAGINA);
    };

    let ondes: Vec<_> = [par("", "Tudo")]
        .into_iter()
        .chain(cartoes.iter().cloned())
        .chain([par("fora", "Contas, Pix e dinheiro"), par("receitas", "Receitas")])
        .collect();
    let cats: Vec<_> = [par("", "Todas")]
        .into_iter()
        .chain(nomes.iter().cloned())
        .chain([par("nenhuma", "Sem categoria")])
        .collect();
    let periodos = vec![
        par("", "Todos os meses"),
        par("3", "Últimos 3 meses"),
        par("12", "Últimos 12 meses"),
        par("ano", &format!("Ano de {}", &atual[..4])),
        par("anterior", &format!("Ano de {}", &somar(&atual, -12)[..4])),
        par("escolher", "Escolher os meses"),
    ];
    let achar = |l: &[(String, String)], v: &str| l.iter().find(|o| o.0 == v && !v.is_empty()).map(|o| o.1.clone());
    let meses = if p.periodo == "escolher" {
        Some(format!("{} a {}", abreviado(&p.de), abreviado(&p.ate)))
    } else {
        achar(&periodos, &p.periodo)
    };
    let usados: Vec<String> = [achar(&ondes, &p.onde), achar(&cats, &p.categoria), meses]
        .into_iter()
        .flatten()
        .collect();
    // Quem digita o nome de uma categoria ou de um cartão pode querer o filtro.
    let alvo = padrao(&p.texto);
    let parece = |l: &[(String, String)]| -> Vec<(String, String)> {
        l.iter()
            .filter(|o| alvo.len() >= 3 && padrao(&o.1).split(' ').any(|t| t.starts_with(&alvo)) || !alvo.is_empty() && padrao(&o.1) == alvo)
            .cloned()
            .collect()
    };
    let (como_cartao, como_categoria) = (parece(cartoes), parece(nomes));
    let quantos = if a.quantos == 1 {
        "1 lançamento".into()
    } else {
        format!("{} lançamentos", a.quantos)
    };
    let faltam = a.grupos.len().saturating_sub(limite());
    let somas = [
        ("Gastos até este mês", a.gastos.ate_agora),
        ("Gastos nos próximos meses", a.gastos.depois),
        ("Receitas até este mês", a.receitas.ate_agora),
        ("Receitas nos próximos meses", a.receitas.depois),
    ];

    rsx! {
        h2 { class: "so-leitor", "Buscar" }
        div { class: "colunas",
            div { role: "search",
                div { class: "campo primeiro",
                    label { r#for: "busca", "Nome, descrição ou valor" }
                    input { id: "busca", r#type: "search", autocomplete: "off", "enterkeyhint": "search", value: "{p.texto}",
                        onmounted: move |ev| focar(ev), oninput: move |ev| { let t = ev.value(); mudar(&|p| p.texto = t.clone()) } }
                }
                details { class: "mais",
                    summary { if usados.is_empty() { "Filtros" } else { "Filtros: {usados.join(\", \")}" } }
                    Lista { id: "busca-onde", rotulo: "Onde", valor: p.onde.clone(), opcoes: ondes, ao_mudar: move |v: String| mudar(&|p| p.onde = v.clone()) }
                    Lista { id: "busca-categoria", rotulo: "Categoria", valor: p.categoria.clone(), opcoes: cats, ao_mudar: move |v: String| mudar(&|p| p.categoria = v.clone()) }
                    Lista { id: "busca-periodo", rotulo: "Período", valor: p.periodo.clone(), opcoes: periodos,
                        ao_mudar: move |v: String| {
                            let atual = mes_atual();
                            mudar(&|p| {
                                p.periodo = v.clone();
                                if p.de.is_empty() { (p.de, p.ate) = (atual.clone(), atual.clone()) }
                            })
                    } }
                    if p.periodo == "escolher" {
                        div { class: "campo", role: "group", "aria-label": "De", span { class: "rotulo", "aria-hidden": "true", "De" }
                            Passador { mes: p.de.clone(), ao_mudar: move |m: String| mudar(&|p| { if p.ate < m { p.ate = m.clone() } p.de = m.clone() }) } }
                        div { class: "campo", role: "group", "aria-label": "Até", span { class: "rotulo", "aria-hidden": "true", "Até" }
                            Passador { mes: p.ate.clone(), ao_mudar: move |m: String| mudar(&|p| { if p.de > m { p.de = m.clone() } p.ate = m.clone() }) } }
                    }
                    p { class: "nota", "No cartão, vale o mês da fatura. Só gasto no cartão tem categoria." }
                }
                if !como_cartao.is_empty() || !como_categoria.is_empty() {
                    div { class: "opcoes atalhos",
                        for (id, nome) in como_categoria {
                            button { key: "{id}", r#type: "button", onclick: move |_| mudar(&|p| { p.texto.clear(); p.categoria = id.clone() }), "Ver categoria {nome}" }
                        }
                        for (id, nome) in como_cartao {
                            button { key: "{id}", r#type: "button", onclick: move |_| mudar(&|p| { p.texto.clear(); p.onde = id.clone() }), "Ver {nome}" }
                        }
                    }
                }
            }
            if vazio {
                p { class: "nota", "A busca olha todos os meses: gastos, contas, Pix e receitas." }
            } else {
                section { class: "cartao fatura achados",
                    header { h3 { "aria-live": "polite", if a.quantos == 0 { "Nada encontrado" } else { "{quantos}" } }
                        button { class: "discreto", onclick: move |_| mudar(&|p| *p = Pedido::default()), "Limpar busca" } }
                    if a.quantos == 0 { p { class: "nota", "Confira a escrita ou tire algum filtro." } }
                    dl { class: "detalhe",
                        for (nome, valor) in somas.into_iter().filter(|s| s.1 != 0) { dt { key: "{nome}", "{nome}" } dd { {formatar(valor)} } }
                    }
                    ul { class: "lista",
                        for g in a.grupos.iter().take(limite()) { Resultado { key: "{g.itens[0].chave()}", grupo: g.clone(), cartoes: cartoes.clone(), categorias: nomes.clone() } }
                    }
                    if faltam > 0 { button { class: "opcao", onclick: move |_| limite += PAGINA, "Mostrar mais {faltam.min(PAGINA)}" } }
                }
            }
        }
    }
}

/// Uma linha para lançamento único; para vários, a soma, que abre a lista de meses.
#[component]
fn Resultado(grupo: Grupo, cartoes: Vec<(String, String)>, categorias: Vec<(String, String)>) -> Element {
    let nome_de = |l: &[(String, String)], id: &str| l.iter().find(|o| o.0 == id).map(|o| o.1.clone());
    let primeiro = &grupo.itens[0];
    let sobre: Vec<Option<String>> = match primeiro {
        Item::Gasto(g) => vec![
            nome_de(&cartoes, &g.cartao),
            g.categoria.as_ref().and_then(|c| nome_de(&categorias, c)),
            g.descricao.clone(),
        ],
        Item::Conta(k) => vec![
            Some(
                match (&k.serie, k.anual) {
                    (None, _) => "Pix, boleto ou dinheiro",
                    (_, true) => "conta do ano",
                    _ => "conta mensal",
                }
                .into(),
            ),
            k.categoria.as_ref().and_then(|c| nome_de(&categorias, c)),
        ],
        Item::Receita(_) => vec![Some("receita".into())],
    };
    let sobre: Vec<String> = sobre.into_iter().flatten().collect();
    if let [unico] = &grupo.itens[..] {
        return rsx! { li { Lancamento { item: unico.clone(), nome: unico.nome().to_string(), sobre } } };
    }
    let ultimo = &grupo.itens[grupo.itens.len() - 1];
    let resumo = std::iter::once(format!(
        "{} meses, de {} a {}",
        grupo.itens.len(),
        abreviado(primeiro.mes()),
        abreviado(ultimo.mes())
    ))
    .chain(sobre)
    .collect::<Vec<_>>()
    .join(" · ");
    rsx! {
        li {
            details {
                summary { span { class: "nome", "{primeiro.nome()}" } span { class: "valor", {formatar(grupo.total)} } small { "{resumo}" } }
                ul { for i in grupo.itens.iter() { li { key: "{i.mes()}", Lancamento { item: i.clone(), nome: extenso(i.mes()), sobre: vec![] } } } }
            }
        }
    }
}

/// `nome` é o mês quando a linha está dentro de um grupo.
#[component]
fn Lancamento(item: Item, nome: String, sobre: Vec<String>) -> Element {
    let mut app = usar_app();
    let sozinho = !sobre.is_empty();
    let situacao = match &item {
        Item::Gasto(g) => g.parcela.map(|(n, t)| format!("{n} de {t}")),
        Item::Conta(k) => Some(if k.pago { "paga" } else { "em aberto" }.into()),
        Item::Receita(r) => Some(if r.recebido { "recebida" } else { "prevista" }.into()),
    };
    let detalhe = [
        item.data().map(curta).filter(|d| !d.is_empty()),
        sozinho.then(|| abreviado(item.mes())),
        situacao,
    ]
    .into_iter()
    .flatten()
    .chain(sobre)
    .collect::<Vec<_>>()
    .join(" · ");
    let valor = item.valor();
    let abrir = move |_| {
        app.folha.set(Some(match item.clone() {
            Item::Gasto(g) => Folha::Gasto(g),
            Item::Conta(k) if k.serie.is_none() => Folha::Avulso(k.avulso()),
            Item::Conta(k) => Folha::Conta(k),
            Item::Receita(r) => Folha::Receita(r),
        }))
    };
    rsx! {
        button { onclick: abrir,
            span { class: "nome", "{nome}" }
            span { class: "valor", {formatar(valor)} }
            if !detalhe.is_empty() { small { "{detalhe}" } }
        }
    }
}
