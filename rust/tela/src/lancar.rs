//! Folhas que abrem sobre a tela: lançar, editar um lançamento e cadastrar um cartão.
use crate::{
    app::{dia, mes_atual, usar_app, App},
    contas::{FormConta, FormReceita},
    guarda::{esconder, mostrar},
    metas::FormMeta,
    patrimonio::{FormBanco, FormInvestimento, FormMovimento},
    pecas::*,
    planejamento::FormCategoria,
    seguranca::{FormFrase, FormRestaurar, FormSenha},
};
use cofre::{
    cartao,
    entrada::{tratar, Proposta},
    fechamento::{Conta, Receita},
    lancamentos::*,
    metas::Meta,
    patrimonio::{ContaBancaria, Investimento, Movimento},
    planejamento::Categoria,
};
use dioxus::prelude::*;
use nucleo::{
    categoria::sugerir,
    dinheiro::{formatar, parcelas},
    mes,
};
use std::rc::Rc;

#[derive(Clone, PartialEq)]
pub enum Folha {
    Novo,
    Gasto(Gasto),
    Avulso(Avulso),
    /// Item que chegou pelo WhatsApp e o que o app entendeu dele.
    Recebido(String, Box<Proposta>),
    /// Sem série: conta fixa nova, a partir do mês que vier nela.
    Conta(Conta),
    /// Sem série nem id: receita nova.
    Receita(Receita),
    /// Sem id: cartão novo. Com `true`, volta para o lançamento depois de salvar.
    Cartao(Cartao, bool),
    /// Sem id: categoria nova.
    Categoria(Categoria),
    /// As três sem id quando são novas.
    Banco(ContaBancaria),
    Investimento(Investimento),
    Meta(Meta),
    /// Uma linha do extrato importado.
    Movimento(Movimento),
    Senha,
    Frase,
    /// Nome e conteúdo do arquivo.
    Restaurar(String, Rc<Vec<u8>>),
}

#[derive(Clone, Copy, PartialEq)]
enum Quando {
    Hoje,
    Ontem,
    Outro,
}

const ID: &str = "folha";
const MAIOR_PARCELAMENTO: u32 = 48;

pub fn fechar(mut app: App) {
    esconder(ID);
    app.folha.set(None);
}

pub fn preenchido(t: &str) -> Option<String> {
    Some(t.trim().to_string()).filter(|t| !t.is_empty())
}

#[component]
pub fn Folhas() -> Element {
    let app = usar_app();
    match (app.folha)() {
        None => rsx! {},
        Some(Folha::Novo) => rsx! { Lancar { key: "{ID}" } },
        Some(Folha::Gasto(g)) => rsx! { Lancar { key: "{g.id}", gasto: g } },
        Some(Folha::Avulso(a)) => rsx! { Lancar { key: "{a.id}", avulso: a } },
        Some(Folha::Recebido(id, p)) => rsx! { Lancar { key: "recebido-{id}", recebido: (id, *p) } },
        Some(Folha::Conta(k)) => rsx! { FormConta { key: "conta-{k.serie:?}", conta: k } },
        Some(Folha::Receita(r)) => rsx! { FormReceita { key: "receita-{r.id}{r.serie:?}", receita: r } },
        Some(Folha::Cartao(k, volta)) => rsx! { FormCartao { key: "cartao-{k.id}", cartao: k, volta } },
        Some(Folha::Categoria(k)) => rsx! { FormCategoria { key: "categoria-{k.id}", categoria: k } },
        Some(Folha::Banco(k)) => rsx! { FormBanco { key: "banco-{k.id}", conta: k } },
        Some(Folha::Investimento(i)) => rsx! { FormInvestimento { key: "investimento-{i.id}", investimento: i } },
        Some(Folha::Meta(m)) => rsx! { FormMeta { key: "meta-{m.id}", meta: m } },
        Some(Folha::Movimento(m)) => rsx! { FormMovimento { key: "{m.id}", movimento: m } },
        Some(Folha::Senha) => rsx! { FormSenha {} },
        Some(Folha::Frase) => rsx! { FormFrase {} },
        Some(Folha::Restaurar(nome, bytes)) => rsx! { FormRestaurar { key: "{nome}", nome, bytes } },
    }
}

#[derive(Clone, Copy, PartialEq)]
pub enum Trocar {
    Gasto,
    Conta,
    Receita,
}

/// Troca o que está sendo lançado. As novas começam no mês que está na tela.
#[component]
pub fn Tipo(atual: Trocar) -> Element {
    let mut app = usar_app();
    rsx! {
        Opcoes { rotulo: "O que você quer lançar?", valor: Some(atual),
            opcoes: vec![(Trocar::Gasto, "Gasto".into()), (Trocar::Conta, "Conta fixa".into()), (Trocar::Receita, "Receita".into())],
            ao_mudar: move |t| {
                if t == atual { return }
                let mes = app.mes.peek().clone();
                esconder(ID);
                app.folha.set(Some(match t {
                    Trocar::Gasto => Folha::Novo,
                    Trocar::Conta => Folha::Conta(Conta { mes, ..Default::default() }),
                    Trocar::Receita => Folha::Receita(Receita { mes, ..Default::default() }),
                }))
            }
        }
    }
}

#[component]
pub fn Janela(titulo: String, mudou: bool, ao_enviar: EventHandler<()>, children: Element) -> Element {
    let app = usar_app();
    rsx! {
        dialog { id: ID, class: "folha", "aria-labelledby": "folha-titulo", "data-mudou": "{mudou}", onmounted: move |_| mostrar(ID),
            form { novalidate: true, onsubmit: move |ev| { ev.prevent_default(); ao_enviar.call(()) },
                header {
                    h2 { id: "folha-titulo", "{titulo}" }
                    button { r#type: "button", class: "fechar", "aria-label": "Fechar", onclick: move |_| fechar(app), "✕" }
                }
                {children}
            }
        }
    }
}

/// Sem escolha, um lançamento novo recebe a categoria que as regras sugerem para o nome.
#[component]
pub fn EscolherCategoria(valor: Signal<Option<String>>, nome: String, novo: bool) -> Element {
    let app = usar_app();
    let mut valor = valor;
    let (categorias, regras) = use_hook(|| app.consultar(|c| Ok((categorias(c)?, regras(c)?))).unwrap_or_default());
    let da_regra = sugerir(&regras, &nome)
        .and_then(|id| categorias.iter().find(|c| c.0 == id))
        .map(|c| c.1.clone());
    let nenhuma = match (novo, da_regra) {
        (true, Some(nome)) => format!("Automática: {nome}"),
        (true, None) => "Automática".into(),
        _ => "Sem categoria".into(),
    };
    rsx! {
        Lista { id: "categoria", rotulo: "Categoria", valor: valor().unwrap_or_default(),
            opcoes: std::iter::once((String::new(), nenhuma)).chain(categorias).collect::<Vec<_>>(),
            ao_mudar: move |v: String| valor.set(preenchido(&v)) }
    }
}

#[component]
fn Lancar(
    #[props(default)] gasto: Option<Gasto>,
    #[props(default)] avulso: Option<Avulso>,
    #[props(default)] recebido: Option<(String, Proposta)>,
) -> Element {
    let mut app = usar_app();
    let (item, veio) = use_hook(|| recebido.clone().unzip());
    // O que veio do WhatsApp preenche um lançamento novo.
    let veio_avulso = veio.as_ref().and_then(|p| p.avulso.clone());
    let vindo = veio.as_ref().map(|p| match &p.avulso {
        Some(a) => Compra {
            onde: a.onde.clone(),
            data: a.data.clone(),
            valor: a.valor,
            inicio: 1,
            total: 1,
            categoria: a.categoria.clone(),
            ..Default::default()
        },
        None => p.compra.clone(),
    });
    let novo = gasto.is_none() && avulso.is_none();
    let g = use_hook(|| gasto.clone());
    let a = use_hook(|| avulso.clone());
    let grupo = g.as_ref().is_some_and(|g| g.grupo.is_some());
    let (num, total_antes) = g.as_ref().and_then(|g| g.parcela).unwrap_or((1, 1));
    // Estornos vêm negativos da fatura; o campo mostra sem o sinal.
    let sinal = if g.as_ref().is_some_and(|g| g.valor < 0) { -1 } else { 1 };

    // O que não muda enquanto a folha está aberta.
    let base = use_hook(|| {
        app.consultar(|c| {
            let mes = g.as_ref().map_or_else(mes_atual, |g| g.fatura.clone());
            Ok((
                cartoes(c, &mes)?
                    .into_iter()
                    .filter(|k| !k.arquivado || g.as_ref().is_some_and(|g| g.cartao == k.id))
                    .collect::<Vec<_>>(),
                ultimo_cartao(c)?,
            ))
        })
        .map_err(|e| e.to_string())
    });
    let (cartoes, ultimo) = base.clone().unwrap_or_default();

    let mut fora = use_signal(|| a.is_some() || veio_avulso.is_some());
    let valor = use_signal(|| {
        g.as_ref()
            .map(|g| g.valor.abs())
            .or(a.as_ref().map(|a| a.valor))
            .or(vindo.as_ref().map(|v| v.valor + v.demais * (i64::from(v.total) - 1)))
            .unwrap_or(0)
    });
    let onde = use_signal(|| {
        g.as_ref()
            .map(|g| g.onde.clone())
            .or(a.as_ref().map(|a| a.onde.clone()))
            .or(vindo.as_ref().map(|v| v.onde.clone()))
            .unwrap_or_default()
    });
    let mut cartao = use_signal(|| {
        g.as_ref()
            .map(|g| g.cartao.clone())
            // Vazio quando não deu para saber: a pessoa escolhe.
            .or(vindo.as_ref().filter(|_| veio_avulso.is_none()).map(|v| v.cartao.clone()))
            .or(ultimo.clone())
            .or(cartoes.first().map(|k| k.id.clone()))
            .unwrap_or_default()
    });
    let mut quando = use_signal(|| if novo && vindo.is_none() { Quando::Hoje } else { Quando::Outro });
    let outra = use_signal(|| {
        if let Some(v) = &vindo {
            return v.data.clone().unwrap_or_default();
        }
        if novo {
            return dia(2);
        }
        g.as_ref()
            .and_then(|g| g.data.clone())
            .or(a.as_ref().and_then(|a| a.data.clone()))
            .unwrap_or_default()
    });
    let mut fatura = use_signal(|| g.as_ref().map(|g| g.fatura.clone()));
    let mut total = use_signal(|| vindo.as_ref().map_or(total_antes, |v| v.total));
    let mut inicio = use_signal(|| 1u32);
    let mut por_parcela = use_signal(|| false);
    let mut recorrente = use_signal(|| g.as_ref().is_some_and(|g| g.recorrente));
    let categoria = use_signal(|| {
        g.as_ref()
            .map(|g| g.categoria.clone())
            .or(a.as_ref().map(|a| a.categoria.clone()))
            .or(vindo.as_ref().map(|v| v.categoria.clone()))
            .flatten()
    });
    let descricao = use_signal(|| {
        g.as_ref()
            .and_then(|g| g.descricao.clone())
            .or(vindo.as_ref().and_then(|v| v.descricao.clone()))
            .unwrap_or_default()
    });
    let mut pago = use_signal(|| a.as_ref().is_none_or(|a| a.pago));
    let mut alcance = use_signal(|| Alcance::Seguintes);
    let mut tentou = use_signal(|| false);
    let mut erro = use_signal(|| base.err());

    let data = match quando() {
        Quando::Hoje => dia(0),
        Quando::Ontem => dia(1),
        Quando::Outro => outra(),
    };
    let escolhido = cartoes.iter().find(|k| k.id == cartao());
    // Compra que já começou: as parcelas que faltam entram a partir da fatura aberta hoje.
    let referencia = if inicio() > 1 { dia(0) } else { data.clone() };
    let sugerida = escolhido.and_then(|k| mes::fatura(&referencia, k.fechamento, k.vencimento));
    let mes_fatura = fatura().or(sugerida.clone()).unwrap_or_else(mes_atual);
    let divide = !grupo && !recorrente() && total() > 1;
    let (primeira, demais) = if divide && !por_parcela() {
        parcelas(valor(), total())
    } else {
        (valor(), valor())
    };
    let compra = Compra {
        cartao: cartao(),
        fatura: mes_fatura.clone(),
        onde: onde.read().trim().into(),
        descricao: preenchido(&descricao.read()),
        data: preenchido(&data),
        valor: primeira * sinal,
        demais: demais * sinal,
        inicio: inicio(),
        total: total(),
        recorrente: recorrente(),
        categoria: categoria(),
    };
    let solto = Avulso {
        id: a.as_ref().map(|a| a.id.clone()).unwrap_or_default(),
        // O mês só acompanha a data quando ela muda.
        mes: match &a {
            Some(a) if a.data == preenchido(&data) || data.is_empty() => a.mes.clone(),
            _ => data.get(..7).map_or_else(mes_atual, String::from),
        },
        data: preenchido(&data),
        onde: onde.read().trim().into(),
        valor: valor(),
        pago: pago(),
        categoria: categoria(),
    };
    let igual = match (&g, &a) {
        (Some(g), _) => {
            compra.cartao == g.cartao
                && compra.fatura == g.fatura
                && compra.onde == g.onde
                && compra.descricao == g.descricao
                && compra.data == g.data
                && compra.valor == g.valor
                && compra.total == total_antes
                && compra.recorrente == g.recorrente
                && compra.categoria == g.categoria
        }
        (_, Some(a)) => solto == *a,
        _ => valor() == 0 && onde.read().is_empty(),
    };
    let encerrada = !fora()
        && g.as_ref().is_none_or(|g| g.fatura != mes_fatura)
        && app.consultar(|c| fatura_encerrada(c, &cartao(), &mes_fatura)).unwrap_or(false);

    let sem_valor = (tentou() && valor() == 0).then(|| "Informe o valor.".to_string());
    let sem_onde = (tentou() && onde.read().trim().is_empty()).then(|| "Informe o lugar.".to_string());
    let sem_data = tentou() && novo && data.is_empty();
    let faltam_cartoes = !fora() && cartoes.is_empty();

    let resumo = {
        let partes = |de: &str, n: u32| {
            if n > 1 {
                format!("faturas de {} a {}", mes::extenso(de), mes::extenso(&mes::somar(de, n as i32 - 1)))
            } else {
                format!("fatura de {}", mes::extenso(de))
            }
        };
        let t = total();
        if grupo {
            match (alcance(), g.as_ref().is_some_and(|g| g.recorrente)) {
                (Alcance::SoEste, _) => format!("Muda só a fatura de {}.", mes::extenso(&g.as_ref().unwrap().fatura)),
                (_, true) => format!("Muda de {} em diante.", mes::extenso(&g.as_ref().unwrap().fatura)),
                (_, false) => format!("Muda da parcela {num} em diante, até a {t}ª."),
            }
        } else if recorrente() {
            format!("{} por mês, em 12 faturas a partir de {}", formatar(valor()), mes::extenso(&mes_fatura))
        } else if t > 1 {
            let valores = if primeira == demais {
                format!("{t}x de {}", formatar(demais))
            } else if inicio() > 1 {
                format!("{t}x, faltam {} de {}", t - inicio() + 1, formatar(demais))
            } else {
                format!("{t}x: 1ª de {}, demais de {}", formatar(primeira), formatar(demais))
            };
            format!("{valores} · {}", partes(&mes_fatura, t - inicio() + 1))
        } else {
            format!("{} · {}", formatar(valor()), partes(&mes_fatura, 1))
        }
    };

    let id = g.as_ref().map(|g| g.id.clone()).or(a.as_ref().map(|a| a.id.clone())).unwrap_or_default();
    let alcanca = if grupo { alcance() } else { Alcance::SoEste };
    let mes_texto = mes::extenso(&mes_fatura);
    let enviar = {
        let id = id.clone();
        let item = item.clone();
        move |()| {
            let marcar = |c: &cofre::Conexao| item.as_ref().map_or(Ok(()), |i| tratar(c, i));
            tentou.set(true);
            if valor() == 0 || onde.peek().trim().is_empty() || sem_data || (novo && data.is_empty()) || faltam_cartoes {
                return;
            }
            if igual {
                return fechar(app);
            }
            let r = if fora() {
                let texto = if novo { "Gasto lançado" } else { "Gasto alterado" };
                app.registrar(texto.into(), |c| salvar_avulso(c, &solto).and_then(|()| marcar(c)))
            } else if novo {
                app.registrar(format!("Gasto lançado na fatura de {mes_texto}"), |c| {
                    lancar(c, &compra).and_then(|()| marcar(c))
                })
            } else {
                app.registrar("Gasto alterado".into(), |c| editar(c, &id, &compra, alcanca))
            };
            match r {
                Ok(()) => fechar(app),
                Err(e) => erro.set(Some(e.to_string())),
            }
        }
    };
    let apagar = move |_| {
        let r = if fora() {
            app.registrar("Gasto excluído".into(), |c| excluir_avulso(c, &id))
        } else {
            let texto = if alcanca == Alcance::Seguintes {
                "Gastos excluídos deste mês em diante"
            } else {
                "Gasto excluído"
            };
            app.registrar(texto.into(), |c| excluir(c, &id, alcanca).map(drop))
        };
        match r {
            Ok(()) => fechar(app),
            Err(e) => erro.set(Some(e.to_string())),
        }
    };
    let rotulo_data = if fora() { "Data" } else { "Data da compra" };

    rsx! {
        Janela { titulo: if novo { "Lançar gasto" } else { "Editar gasto" }, mudou: !igual, ao_enviar: enviar,
            if novo && item.is_none() {
                Tipo { atual: Trocar::Gasto }
            }
            if novo {
                Opcoes { rotulo: "Como você pagou?", valor: Some(fora()), opcoes: vec![(false, "Cartão de crédito".into()), (true, "Pix, boleto ou dinheiro".into())], ao_mudar: move |v| fora.set(v) }
            }
            if g.as_ref().is_some_and(|g| g.conferido) {
                p { class: "nota", "Este gasto foi conferido com a fatura do banco." }
            }
            CampoValor { valor, foco: novo && item.is_none(), erro: sem_valor,
                rotulo: if sinal < 0 { "Valor do estorno" } else if grupo && total_antes > 1 || divide && por_parcela() { "Valor da parcela" } else if divide { "Valor total" } else { "Valor" } }
            Campo { id: "onde", rotulo: "Onde foi?", valor: onde, erro: sem_onde }
            if faltam_cartoes {
                div { class: "campo",
                    p { class: "nota", "Cadastre um cartão para o app saber em qual fatura o gasto entra." }
                    button { r#type: "button", class: "opcao", onclick: move |_| { esconder(ID); app.folha.set(Some(Folha::Cartao(Cartao::default(), true))) }, "Cadastrar cartão" }
                }
            }
            if !fora() && !cartoes.is_empty() {
                Opcoes { rotulo: "Cartão", valor: Some(cartao()), opcoes: cartoes.iter().map(|k| (k.id.clone(), k.nome.clone())).collect::<Vec<_>>(), ao_mudar: move |v| cartao.set(v) }
            }
            if novo {
                Opcoes { rotulo: "Quando", valor: Some(quando()), opcoes: vec![(Quando::Hoje, "Hoje".into()), (Quando::Ontem, "Ontem".into()), (Quando::Outro, "Outro dia".into())], ao_mudar: move |v| quando.set(v) }
            }
            if quando() == Quando::Outro {
                Campo { id: "data", rotulo: rotulo_data, tipo: "date", valor: outra, erro: sem_data.then(|| "Informe a data.".to_string()) }
            }
            if fora() {
                EscolherCategoria { valor: categoria, nome: onde(), novo }
                label { class: "marcar", input { r#type: "checkbox", checked: pago(), onchange: move |ev| pago.set(ev.checked()) } "Já paguei" }
            } else if !cartoes.is_empty() {
                if !recorrente() {
                    Lista { id: "parcelas", rotulo: "Parcelas", valor: total().to_string(),
                        opcoes: (num.max(1)..=MAIOR_PARCELAMENTO.max(total_antes)).map(|n| (n.to_string(), if n == 1 { "À vista".into() } else { format!("{n}x") })).collect::<Vec<_>>(),
                        ao_mudar: move |v: String| {
                            let n = v.parse().unwrap_or(1);
                            total.set(n);
                            if inicio() > n { inicio.set(1) }
                            if grupo && n != total_antes { alcance.set(Alcance::Seguintes) }
                        }
                    }
                }
                if divide {
                    Opcoes { rotulo: "O valor acima é", valor: Some(por_parcela()), opcoes: vec![(false, "Da compra toda".into()), (true, "De cada parcela".into())], ao_mudar: move |v| por_parcela.set(v) }
                }
                if divide && novo {
                    Lista { id: "inicio", rotulo: "Começar na parcela", valor: inicio().to_string(),
                        opcoes: (1..=total()).map(|n| (n.to_string(), if n == 1 { "1ª (compra nova)".into() } else { format!("{n}ª") })).collect::<Vec<_>>(),
                        ao_mudar: move |v: String| inicio.set(v.parse().unwrap_or(1)) }
                }
                if !grupo && total() == 1 {
                    label { class: "marcar", input { r#type: "checkbox", checked: recorrente(), onchange: move |ev| recorrente.set(ev.checked()) } "Repete todo mês (assinatura)" }
                }
                div { class: "campo", role: "group", "aria-label": "Fatura",
                    span { class: "rotulo", "aria-hidden": "true", if grupo || total() == 1 && !recorrente() { "Fatura" } else { "Primeira fatura" } }
                    Passador { mes: mes_fatura.clone(), ao_mudar: move |m| fatura.set(Some(m)) }
                    if encerrada {
                        p { class: "nota alerta", "Esta fatura já foi fechada ou paga. Confira se o gasto não entra na próxima." }
                    } else if novo && fatura().is_none() {
                        p { class: "nota", if escolhido.is_some_and(|k| k.fechamento.is_some()) { "Sugerida pela data e pelo fechamento do cartão." } else { "Informe o dia de fechamento do cartão para o app sugerir a fatura certa." } }
                    }
                }
                details { class: "mais", open: !novo,
                    summary { "Categoria e descrição" }
                    EscolherCategoria { valor: categoria, nome: onde(), novo }
                    Campo { id: "descricao", rotulo: "Descrição (opcional)", valor: descricao }
                }
                if grupo {
                    Opcoes { rotulo: "Alterar", valor: Some(alcance()),
                        opcoes: vec![(Alcance::Seguintes, "Esta e as próximas".into()), (Alcance::SoEste, "Só esta".into())],
                        ao_mudar: move |v| { alcance.set(v); if v == Alcance::SoEste { total.set(total_antes) } } }
                }
                p { class: "resumo", "{resumo}" }
            }
            if let Some(e) = erro() { p { class: "erro", role: "alert", "{e}" } }
            button { class: "salvar", if novo { "Lançar" } else { "Salvar" } }
            if !novo {
                button { r#type: "button", class: "opcao perigo", onclick: apagar, if alcanca == Alcance::Seguintes { "Excluir esta e as próximas" } else { "Excluir" } }
            }
        }
    }
}

#[component]
fn FormCartao(cartao: Cartao, volta: bool) -> Element {
    let mut app = usar_app();
    let novo = cartao.id.is_empty();
    let texto = |n: Option<u32>| n.map(|n| n.to_string()).unwrap_or_default();
    let nome = use_signal(|| cartao.nome.clone());
    let mut emissor = use_signal(|| cartao.emissor.clone().unwrap_or_default());
    let fechamento = use_signal(|| texto(cartao.fechamento));
    let vencimento = use_signal(|| texto(cartao.vencimento));
    let final_ = use_signal(|| cartao.final_.clone().unwrap_or_default());
    let limite = use_signal(|| cartao.limite.unwrap_or(0));
    let mut tentou = use_signal(|| false);
    let mut erro = use_signal(|| None::<String>);

    // Vazio é permitido só em cartão antigo que já não tinha o dia.
    let dia_de = |t: &str| t.trim().parse::<u32>().ok().filter(|d| (1..=31).contains(d));
    let ruim = |t: &str, antes: Option<u32>| dia_de(t).is_none() && !(t.trim().is_empty() && !novo && antes.is_none());
    let (f_ruim, v_ruim) = (ruim(&fechamento.read(), cartao.fechamento), ruim(&vencimento.read(), cartao.vencimento));
    let final_ruim =
        !final_.read().trim().is_empty() && (final_.read().trim().len() != 4 || !final_.read().trim().bytes().all(|b| b.is_ascii_digit()));
    let mut cor = use_signal(|| cartao.cor.clone());
    let sem_nome = nome.read().trim().is_empty();
    let sem_banco = emissor.read().is_empty();
    let k = Cartao {
        id: cartao.id.clone(),
        nome: nome.read().trim().into(),
        emissor: preenchido(&emissor.read()),
        final_: preenchido(&final_.read()),
        limite: Some(limite()).filter(|l| *l > 0),
        vencimento: dia_de(&vencimento.read()),
        fechamento: dia_de(&fechamento.read()),
        arquivado: cartao.arquivado,
        cor: cor(),
    };
    let mudou = k != cartao;
    let id = cartao.id.clone();

    let enviar = move |()| {
        tentou.set(true);
        if sem_nome || sem_banco || f_ruim || v_ruim || final_ruim {
            return;
        }
        if !mudou {
            return fechar(app);
        }
        let feito = if novo { "Cartão cadastrado" } else { "Cartão alterado" };
        match app.registrar(feito.into(), |c| salvar_cartao(c, &k)) {
            Ok(_) => {
                fechar(app);
                if volta {
                    app.folha.set(Some(Folha::Novo));
                }
            }
            Err(e) => erro.set(Some(e.to_string())),
        }
    };
    // Com gastos, a pessoa escolhe antes entre apagar tudo e só arquivar.
    let mut removendo = use_signal(|| false);
    let historico = use_hook(|| app.consultar(|c| cartao::historico(c, &id)).unwrap_or_default());
    let quantos = historico.as_ref().map_or(0, |h| h.0);
    let gastos = if quantos == 1 {
        "1 gasto".to_string()
    } else {
        format!("{quantos} gastos")
    };
    let feito = if quantos == 0 {
        "Cartão removido".to_string()
    } else {
        format!("Cartão e {gastos} apagados")
    };
    let mut apagar = {
        let id = id.clone();
        move || match app.registrar(feito.clone(), |c| cartao::apagar(c, &id)) {
            Ok(_) => fechar(app),
            Err(e) => erro.set(Some(e.to_string())),
        }
    };
    let mut apagar_tudo = apagar.clone();
    let arquivar = move |_| match app.registrar("Cartão arquivado".into(), |c| arquivar_cartao(c, &id)) {
        Ok(_) => fechar(app),
        Err(e) => erro.set(Some(e.to_string())),
    };
    let falta = |ruim: bool, texto: &str| (tentou() && ruim).then(|| texto.to_string());
    let bancos = std::iter::once(("".to_string(), "Escolha o banco".to_string()))
        .chain(EMISSORES.iter().map(|(a, b)| (a.to_string(), b.to_string())))
        .collect::<Vec<_>>();

    rsx! {
        Janela { titulo: if novo { "Cadastrar cartão" } else { "Editar cartão" }, mudou, ao_enviar: enviar,
            Campo { id: "cartao-nome", rotulo: "Nome do cartão", valor: nome, foco: novo, erro: falta(sem_nome, "Informe o nome do cartão.") }
            Lista { id: "banco", rotulo: "Banco", valor: emissor(), opcoes: bancos, ao_mudar: move |v| emissor.set(v) }
            if let Some(e) = falta(sem_banco, "Escolha o banco.") { p { class: "erro", "{e}" } }
            div { class: "dupla",
                Campo { id: "fechamento", rotulo: "Dia do fechamento", numerico: true, valor: fechamento, erro: falta(f_ruim, "De 1 a 31.") }
                Campo { id: "vencimento", rotulo: "Dia do vencimento", numerico: true, valor: vencimento, erro: falta(v_ruim, "De 1 a 31.") }
            }
            p { class: "nota", "Com esses dias, o app sugere em qual fatura cada compra entra. Eles aparecem na fatura do banco." }
            Campo { id: "final", rotulo: "Final do cartão (opcional)", numerico: true, valor: final_, erro: falta(final_ruim, "Use os 4 últimos dígitos.") }
            CampoValor { valor: limite, rotulo: "Limite (opcional)" }
            div { class: "campo", role: "group", "aria-label": "Cor da etiqueta",
                span { class: "rotulo", "aria-hidden": "true", "Cor da etiqueta" }
                div { class: "opcoes",
                    for (id, texto) in CORES {
                        button { key: "{id}", r#type: "button", "aria-pressed": cor() == id, onclick: move |_| cor.set(id.into()), span { class: "bolinha cor-{id}", "aria-hidden": "true" } "{texto}" }
                    }
                }
            }
            if cor.read().is_empty() { p { class: "nota", "Sem escolher, o app usa uma cor que nenhum outro cartão tem." } }
            if let Some(e) = erro() { p { class: "erro", role: "alert", "{e}" } }
            button { class: "salvar", "Salvar cartão" }
            if !novo && !removendo() {
                button { r#type: "button", class: "opcao perigo", onclick: move |_| if quantos == 0 { apagar() } else { removendo.set(true) }, "Remover cartão" }
            }
            if let Some((_, de, ate)) = historico.filter(|_| removendo()) {
                div { class: "resumo", role: "alert", onmounted: move |e| async move { let _ = e.scroll_to(ScrollBehavior::Instant).await; },
                    p { class: "quebra", "Este cartão tem {gastos}, "
                        if de == ate { "em {mes::extenso(&de)}." } else { "de {mes::extenso(&de)} a {mes::extenso(&ate)}." }
                        " Apagar tira tudo de todos os meses, inclusive as faturas importadas."
                    }
                }
                button { r#type: "button", class: "opcao perigo", onclick: move |_| apagar_tudo(), "Apagar cartão e {gastos}" }
                if !cartao.arquivado {
                    button { r#type: "button", class: "opcao", onclick: arquivar, "Só arquivar" }
                    p { class: "nota", "Arquivado, o cartão sai das opções e os gastos continuam nos meses." }
                }
            }
        }
    }
}
