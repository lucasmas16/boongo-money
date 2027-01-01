//! Folhas das contas fixas e das receitas.
use crate::{
    app::{mes_atual, usar_app},
    lancar::{fechar, preenchido, EscolherCategoria, Janela, Tipo, Trocar},
    pecas::*,
};
use cofre::{fechamento::*, lancamentos::Alcance, patrimonio::contas_bancarias};
use dioxus::prelude::*;
use nucleo::{
    dinheiro::formatar,
    mes::{extenso, no_dia, nome},
};

fn alcances(valor: Alcance, mut alcance: Signal<Alcance>) -> Element {
    rsx! {
        Opcoes { rotulo: "Alterar", valor: Some(valor), opcoes: vec![(Alcance::SoEste, "Só este mês".into()), (Alcance::Seguintes, "Este e os próximos".into())],
            ao_mudar: move |v| alcance.set(v) }
    }
}

/// Último mês da série, se houver.
fn ate_quando(mes: &str, fim: Signal<Option<String>>) -> Element {
    let (mut fim, primeiro) = (fim, mes.to_string());
    let antes = primeiro.clone();
    rsx! {
        label { class: "marcar", input { r#type: "checkbox", checked: fim().is_some(), onchange: move |ev| fim.set(ev.checked().then(|| antes.clone())) } "Tem mês para acabar" }
        if let Some(f) = fim() {
            div { class: "campo", role: "group", "aria-label": "Último mês", span { class: "rotulo", "aria-hidden": "true", "Último mês" }
                Passador { mes: f, ao_mudar: move |m: String| if m >= primeiro { fim.set(Some(m)) } } }
        }
    }
}

fn marcar(texto: String, valor: Signal<bool>) -> Element {
    let mut valor = valor;
    rsx! { label { class: "marcar", input { r#type: "checkbox", checked: valor(), onchange: move |ev| valor.set(ev.checked()) } "{texto}" } }
}

fn primeiro_mes(rotulo: &'static str, mes: Signal<String>, fim: Signal<Option<String>>) -> Element {
    let (mut mes, mut fim) = (mes, fim);
    rsx! {
        div { class: "campo", role: "group", "aria-label": rotulo, span { class: "rotulo", "aria-hidden": "true", "{rotulo}" }
            Passador { mes: mes(), ao_mudar: move |m: String| {
                if fim.peek().as_ref().is_some_and(|f| *f < m) { fim.set(Some(m.clone())) }
                mes.set(m)
        } } }
    }
}

#[component]
pub fn FormConta(conta: Conta) -> Element {
    let app = usar_app();
    let a = conta;
    let novo = a.serie.is_none();
    let valor = use_signal(|| a.valor);
    let descricao = use_signal(|| a.descricao.clone());
    let dia = use_signal(|| a.dia.map(|d| d.to_string()).unwrap_or_default());
    let variavel = use_signal(|| a.variavel);
    let mut anual = use_signal(|| a.anual);
    let categoria = use_signal(|| a.categoria.clone());
    let mut banco = use_signal(|| a.banco.clone());
    let bancos = use_hook(|| app.consultar(contas_bancarias).unwrap_or_default());
    // Quem abre a conta do mês que já chegou quase sempre está com ela na mão.
    let confirmado = use_signal(|| a.confirmado || a.variavel && !a.pago && a.mes <= mes_atual());
    let pago = use_signal(|| a.pago);
    let mes = use_signal(|| a.mes.clone());
    let fim = use_signal(|| a.fim.clone());
    let alcance = use_signal(|| {
        if novo || a.ativa && !a.variavel {
            Alcance::Seguintes
        } else {
            Alcance::SoEste
        }
    });
    let mut tentou = use_signal(|| false);
    let mut erro = use_signal(|| None::<String>);

    let dia_lido = dia.read().trim().parse::<u32>().ok().filter(|d| (1..=31).contains(d));
    let dia_ruim = dia_lido.is_none() && !dia.read().trim().is_empty();
    let adiante = alcance() == Alcance::Seguintes;
    let n = Conta {
        valor: valor(),
        descricao: descricao.read().trim().into(),
        dia: dia_lido,
        variavel: if adiante { variavel() } else { a.variavel },
        confirmado: confirmado(),
        pago: pago(),
        mes: mes(),
        fim: if adiante { fim() } else { a.fim.clone() },
        anual: anual(),
        categoria: categoria(),
        banco: banco(),
        ..a.clone()
    };
    let inicial = use_hook(|| n.clone());
    let falta = |ruim: bool, texto: &str| (tentou() && ruim).then(|| texto.to_string());
    let (sem_valor, sem_nome) = (valor() == 0, n.descricao.is_empty());
    let resumo = if novo {
        let quando = match dia_lido {
            _ if n.anual => format!(" todo ano em {}", nome(&n.mes)),
            Some(d) => format!(", todo dia {d}"),
            None => String::new(),
        };
        let estimado = if n.variavel { "Cerca de " } else { "" };
        let fim = n.fim.as_ref().map(|f| format!(" até {}", extenso(f))).unwrap_or_default();
        format!("{estimado}{}{quando}, a partir de {}{fim}", formatar(n.valor), extenso(&n.mes))
    } else if adiante {
        format!("Muda de {} em diante. O que já foi pago continua igual.", extenso(&n.mes))
    } else {
        format!("Muda só {}.", extenso(&n.mes))
    };

    let mudou = n != inicial;
    let antes = a.clone();
    let enviar = move |()| {
        tentou.set(true);
        if sem_valor || sem_nome || dia_ruim {
            return;
        }
        if n == antes {
            return fechar(app);
        }
        let r = if novo {
            app.registrar(format!("Conta criada a partir de {}", extenso(&n.mes)), |c| criar_conta(c, &n))
        } else {
            app.registrar("Conta alterada".into(), |c| editar_conta(c, &antes, &n, alcance()))
        };
        match r {
            Ok(()) => fechar(app),
            Err(e) => erro.set(Some(e.to_string())),
        }
    };
    let da_vez = a.clone();
    let apagar = move |_| {
        let r = if adiante {
            app.registrar(format!("{} encerrada", da_vez.descricao), |c| encerrar_conta(c, &da_vez))
        } else {
            app.registrar(format!("{} fora de {}", da_vez.descricao, nome(&da_vez.mes)), |c| {
                tirar_conta(c, &da_vez, true)
            })
        };
        match r {
            Ok(()) => fechar(app),
            Err(e) => erro.set(Some(e.to_string())),
        }
    };
    let vencimento = dia_lido.filter(|d| *d > 28).map(|d| no_dia(&mes(), d));

    rsx! {
        Janela { titulo: if novo { "Lançar conta fixa" } else { "Editar conta" }, mudou, ao_enviar: enviar,
            if novo { Tipo { atual: Trocar::Conta } }
            CampoValor { valor, foco: novo || a.falta_valor(), erro: falta(sem_valor, "Informe o valor."),
                rotulo: if novo && variavel() { "Valor estimado".to_string() } else if novo { "Valor".into() } else { format!("Valor de {}", nome(&a.mes)) } }
            Campo { id: "onde", rotulo: "Qual conta?", valor: descricao, erro: falta(sem_nome, "Informe o nome da conta.") }
            Campo { id: "dia", rotulo: "Dia do vencimento (opcional)", numerico: true, valor: dia, erro: falta(dia_ruim, "De 1 a 31.") }
            if vencimento.is_some_and(|v| !v.ends_with(&dia_lido.unwrap_or_default().to_string())) { p { class: "nota", "Neste mês, vence no último dia." } }
            if !novo {
                if a.variavel { {marcar("Este é o valor da conta que chegou".into(), confirmado)} }
                {marcar("Já paguei".into(), pago)}
                if a.ativa { {alcances(alcance(), alcance)} }
            }
            if novo {
                Opcoes { rotulo: "Repete", valor: Some(anual()), opcoes: vec![(false, "Todo mês".into()), (true, "Uma vez por ano".into())], ao_mudar: move |v| anual.set(v) }
                {primeiro_mes(if anual() { "Próximo vencimento" } else { "Começa em" }, mes, fim)}
            }
            EscolherCategoria { valor: categoria, nome: descricao(), novo }
            if !bancos.is_empty() {
                Lista { id: "banco-da-conta", rotulo: "Sai de qual conta bancária?", valor: banco().unwrap_or_default(),
                    opcoes: std::iter::once((String::new(), "Não informar".to_string())).chain(bancos.iter().map(|k| (k.id.clone(), k.nome()))).collect::<Vec<_>>(),
                    ao_mudar: move |v: String| banco.set(preenchido(&v)) }
            }
            if !novo { p { class: "nota", if bancos.is_empty() { "A categoria vale para todos os meses desta conta." } else { "A categoria e a conta bancária valem para todos os meses." } } }
            if adiante {
                {marcar(if anual() { "O valor muda a cada ano, como IPVA" } else { "O valor muda todo mês, como luz e água" }.into(), variavel)}
                {ate_quando(&mes(), fim)}
            }
            p { class: "resumo", "{resumo}" }
            if let Some(e) = erro() { p { class: "erro", role: "alert", "{e}" } }
            button { class: "salvar", if novo { "Lançar" } else { "Salvar" } }
            if !novo {
                button { r#type: "button", class: "opcao perigo", onclick: apagar, if adiante { "Encerrar a partir de {nome(&a.mes)}" } else { "Tirar só de {nome(&a.mes)}" } }
            }
        }
    }
}

#[component]
pub fn FormReceita(receita: Receita) -> Element {
    let app = usar_app();
    let a = receita;
    let novo = a.serie.is_none() && a.id.is_empty();
    let em_serie = a.serie.is_some();
    let valor = use_signal(|| a.valor);
    let descricao = use_signal(|| a.descricao.clone());
    let variavel = use_signal(|| a.variavel);
    let recebido = use_signal(|| a.recebido || a.variavel && a.mes <= mes_atual());
    let repete = use_signal(|| true);
    let mes = use_signal(|| a.mes.clone());
    let fim = use_signal(|| a.fim.clone());
    let alcance = use_signal(|| if a.ativa && !a.variavel { Alcance::Seguintes } else { Alcance::SoEste });
    let mut tentou = use_signal(|| false);
    let mut erro = use_signal(|| None::<String>);

    let adiante = if novo { repete() } else { em_serie && alcance() == Alcance::Seguintes };
    let muda_tipo = novo || adiante || !em_serie;
    let n = Receita {
        valor: valor(),
        descricao: descricao.read().trim().into(),
        variavel: if muda_tipo { variavel() } else { a.variavel },
        recebido: recebido(),
        mes: mes(),
        fim: if adiante { fim() } else { a.fim.clone() },
        ..a.clone()
    };
    let inicial = use_hook(|| n.clone());
    let falta = |ruim: bool, texto: &str| (tentou() && ruim).then(|| texto.to_string());
    let (sem_valor, sem_nome, muda) = (valor() == 0, n.descricao.is_empty(), n.variavel);
    let resumo = if novo {
        let quando = match (adiante, &n.fim) {
            (true, Some(f)) => format!("por mês, de {} até {}", extenso(&n.mes), extenso(f)),
            (true, None) => format!("por mês, a partir de {}", extenso(&n.mes)),
            _ => format!("só em {}", extenso(&n.mes)),
        };
        format!("{} {quando}", formatar(n.valor))
    } else if adiante {
        format!("Muda de {} em diante. Valores já confirmados continuam iguais.", extenso(&n.mes))
    } else {
        format!("Muda só {}.", extenso(&n.mes))
    };

    let mudou = n != inicial;
    let antes = a.clone();
    let enviar = move |()| {
        tentou.set(true);
        if sem_valor || sem_nome {
            return;
        }
        if n == antes {
            return fechar(app);
        }
        let atual = mes_atual();
        let r = if novo {
            app.registrar(format!("Receita lançada em {}", extenso(&n.mes)), |c| {
                criar_receita(c, &n, adiante, &atual)
            })
        } else {
            let ate = if adiante { Alcance::Seguintes } else { Alcance::SoEste };
            app.registrar("Receita alterada".into(), |c| editar_receita(c, &antes, &n, ate, &atual))
        };
        match r {
            Ok(()) => fechar(app),
            Err(e) => erro.set(Some(e.to_string())),
        }
    };
    let da_vez = a.clone();
    let apagar = move |_| {
        let atual = mes_atual();
        let r = if adiante {
            app.registrar(format!("{} encerrada", da_vez.descricao), |c| encerrar_receita(c, &da_vez, &atual))
        } else if em_serie {
            app.registrar(format!("{} fora de {}", da_vez.descricao, nome(&da_vez.mes)), |c| {
                tirar_receita(c, &da_vez, true, &atual)
            })
        } else {
            app.registrar("Receita excluída".into(), |c| tirar_receita(c, &da_vez, true, &atual))
        };
        match r {
            Ok(()) => fechar(app),
            Err(e) => erro.set(Some(e.to_string())),
        }
    };

    rsx! {
        Janela { titulo: if novo { "Lançar receita" } else { "Editar receita" }, mudou, ao_enviar: enviar,
            if novo { Tipo { atual: Trocar::Receita } }
            CampoValor { valor, foco: novo || a.falta_valor(), erro: falta(sem_valor, "Informe o valor."),
                rotulo: if novo && variavel() { "Valor estimado".to_string() } else if novo { "Valor".into() } else { format!("Valor de {}", nome(&a.mes)) } }
            Campo { id: "onde", rotulo: "De onde vem?", valor: descricao, erro: falta(sem_nome, "Informe de onde vem.") }
            if novo {
                {marcar("Repete todo mês".into(), repete)}
                {primeiro_mes(if repete() { "Começa em" } else { "Mês" }, mes, fim)}
            } else {
                if muda { {marcar("Já recebi este valor".into(), recebido)} }
                if a.ativa { {alcances(alcance(), alcance)} }
            }
            if muda_tipo { {marcar("O valor muda, quero confirmar quando receber".into(), variavel)} }
            if adiante { {ate_quando(&mes(), fim)} }
            p { class: "resumo", "{resumo}" }
            if let Some(e) = erro() { p { class: "erro", role: "alert", "{e}" } }
            button { class: "salvar", if novo { "Lançar" } else { "Salvar" } }
            if !novo {
                button { r#type: "button", class: "opcao perigo", onclick: apagar,
                    if adiante { "Encerrar a partir de {nome(&a.mes)}" } else if em_serie { "Tirar só de {nome(&a.mes)}" } else { "Excluir" } }
            }
        }
    }
}
