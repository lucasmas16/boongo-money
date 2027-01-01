//! Importar fatura, extrato ou planilha: escolher o arquivo, conferir o que muda e só então gravar.
use crate::{
    app::{dia, mes_atual, usar_app, App},
    cofre_tela::Aba,
    guarda::{ao_topo, ler_documento, Documento},
    lancamentos::sobre_a_data,
    pecas::*,
    servidor,
};
use cofre::{
    entrada::tratar,
    importar::*,
    lancamentos::{cartoes, salvar_cartao, Cartao, Gasto, EMISSORES},
    patrimonio::{contas_bancarias, ContaBancaria},
    planilha::Planilha,
    Conexao, Erro,
};
use dioxus::prelude::*;
use nucleo::{
    arquivo::{claude, ler, Extrato, Fatura, Formato, Lido, LinhaFatura, Origem, Tipo},
    dinheiro::formatar,
    mes::{self, com_ano, curta, extenso, nome, somar},
};
use std::rc::Rc;

const LIMITE: u64 = 25 * 1024 * 1024;
/// Valor de "criar" nas listas de cartão e de conta.
const NOVO: &str = "novo";

#[derive(Clone, PartialEq)]
struct Arquivo {
    nome: String,
    bytes: Rc<Vec<u8>>,
    /// O texto do PDF, para o Claude ler se o app não conseguir.
    texto: Option<Rc<str>>,
    /// Item da caixa de entrada, quando veio do WhatsApp.
    item: Option<String>,
}

impl Arquivo {
    /// Junto com a importação: ou os dois entram no cofre, ou nenhum.
    fn tratar(&self, c: &Conexao) -> Result<(), Erro> {
        self.item.as_ref().map_or(Ok(()), |i| tratar(c, i))
    }
}

#[derive(Clone)]
enum Passo {
    Escolher,
    /// PDF protegido. `true` depois de uma senha errada.
    Senha(Arquivo, bool),
    /// Nenhum leitor entendeu o PDF, e há um Claude ligado ao servidor.
    ComClaude(Arquivo),
    Fatura(Arquivo, Rc<Fatura>),
    Extrato(Arquivo, Rc<Extrato>),
    Planilha(Arquivo, Rc<Planilha>),
    Feito(Pronto),
}

#[derive(Clone, PartialEq)]
struct Pronto {
    resumo: String,
    titulo: String,
    linhas: Vec<String>,
    mes: Option<String>,
    /// Conta do extrato importado; sem ela, o caminho é a página de lançamentos.
    conta: Option<String>,
}

fn contar(n: usize, um: &str, varios: &str) -> String {
    format!("{n} {}", if n == 1 { um } else { varios })
}

async fn abrir(arquivo: Arquivo, senha: Option<String>) -> Result<Passo, String> {
    match ler_documento(&arquivo.bytes, senha.as_deref()).await.map_err(|e| e.to_string())? {
        Documento::Texto(formato, texto) => {
            let lido = ler(formato, &texto);
            let pdf = (formato == Formato::Pdf && !texto.trim().is_empty()).then(|| texto.into());
            let arquivo = Arquivo { texto: pdf, ..arquivo };
            match lido {
                Ok(Lido::Fatura(f)) => Ok(Passo::Fatura(arquivo, Rc::new(f))),
                Ok(Lido::Extrato(e)) => Ok(Passo::Extrato(arquivo, Rc::new(e))),
                Err(_) if arquivo.texto.is_some() && servidor::claude_pronto().await => Ok(Passo::ComClaude(arquivo)),
                Err(e) => Err(e),
            }
        }
        Documento::Planilha(abas) => Ok(Passo::Planilha(arquivo, Rc::new(Planilha::ler(&abas).map_err(|e| e.to_string())?))),
        Documento::PedeSenha { errada } => Ok(Passo::Senha(arquivo, errada)),
    }
}

#[component]
pub fn PaginaImportar(ir: EventHandler<Aba>) -> Element {
    let mut passo = use_signal(|| Passo::Escolher);
    let mut erro = use_signal(|| None::<String>);
    let mut lendo = use_signal(|| false);
    let mut trocar = move |p: Passo| {
        erro.set(None);
        passo.set(p);
        ao_topo();
    };
    let tentar = move |arquivo: Arquivo, senha: Option<String>| async move {
        lendo.set(true);
        erro.set(None);
        respirar().await;
        match abrir(arquivo, senha).await {
            Ok(p) => trocar(p),
            Err(e) => {
                passo.set(Passo::Escolher);
                erro.set(Some(e));
            }
        }
        lendo.set(false);
    };
    let ao_ler = move |r: Result<(String, Vec<u8>), String>| match r {
        Ok((nome, bytes)) => drop(spawn(tentar(
            Arquivo {
                nome,
                bytes: Rc::new(bytes),
                texto: None,
                item: None,
            },
            None,
        ))),
        Err(e) => erro.set(Some(e)),
    };
    let mut app = usar_app();
    use_future(move || async move {
        let trazido = app.trazido.write().take();
        if let Some(t) = trazido {
            let (nome, bytes, item) = (t.nome, t.bytes, Some(t.item));
            tentar(
                Arquivo {
                    nome,
                    bytes,
                    texto: None,
                    item,
                },
                None,
            )
            .await;
        }
    });
    let recomecar = move |()| trocar(Passo::Escolher);
    let feito = move |p: Pronto| trocar(Passo::Feito(p));
    let atual = passo.read().clone();
    rsx! {
        h2 { class: "so-leitor", "Importar" }
        match atual {
            Passo::Escolher => rsx! {
                section { class: "cartao estreito",
                    h2 { "Importar um arquivo" }
                    p { class: "nota", "Fatura do cartão, extrato da conta ou planilha. O app reconhece o arquivo e mostra o que vai mudar antes de gravar." }
                    if lendo() { p { class: "resumo", role: "status", "Lendo o arquivo…" } } else { EscolherArquivo { texto: "Escolher arquivo", aceita: "", limite: LIMITE, principal: true, ao_ler } }
                    if let Some(e) = erro() { p { class: "erro", role: "alert", "{e}" } }
                    dl { class: "detalhe explica",
                        dt { "OFX" } dd { "Fatura ou extrato de qualquer banco. É o mais exato." }
                        dt { "PDF" } dd { "Fatura do Nubank, Caixa, Inter, Mercado Pago ou Itaú. De outro banco, se a soma bater com o total. E alguns extratos." }
                        dt { "CSV" } dd { "Fatura do Nubank ou extrato da conta." }
                        dt { "Planilha" } dd { "O modelo BoongoMoney em .xlsx." }
                    }
                    p { class: "nota", "O arquivo é lido neste aparelho e não é guardado." }
                }
            },
            Passo::Senha(arquivo, errada) => rsx! { PedirSenha { nome: arquivo.nome.clone(), errada, lendo: lendo(),
                ao_enviar: move |s: String| { spawn(tentar(arquivo.clone(), Some(s))); }, ao_voltar: recomecar } },
            Passo::ComClaude(arquivo) => rsx! {
                section { class: "cartao estreito",
                    h2 { "O app não reconheceu esta fatura" }
                    p { class: "nota quebra", "{arquivo.nome}" }
                    PedirAoClaude { texto: arquivo.texto.clone().unwrap_or_default(), banco: "outro", ao_ler: move |f| trocar(Passo::Fatura(arquivo.clone(), Rc::new(f))) }
                    button { class: "opcao", onclick: move |_| trocar(Passo::Escolher), "Escolher outro arquivo" }
                }
            },
            Passo::Fatura(arquivo, f) => rsx! {
                // A chave refaz a conferência do zero quando o Claude lê de novo a mesma fatura.
                for f in [f] {
                    ConferirFatura { key: "{f.origem:?}", arquivo: arquivo.clone(), fatura: Def(f), feito, ao_voltar: recomecar,
                        ao_reler: { let arquivo = arquivo.clone(); move |f| trocar(Passo::Fatura(arquivo.clone(), Rc::new(f))) } }
                }
            },
            Passo::Extrato(arquivo, e) => rsx! { ConferirExtrato { arquivo, extrato: Def(e), feito, ao_voltar: recomecar } },
            Passo::Planilha(arquivo, p) => rsx! { ConferirPlanilha { arquivo, planilha: Def(p), feito, ao_voltar: recomecar } },
            Passo::Feito(p) => rsx! { Importado { pronto: p, ir, ao_voltar: recomecar } },
        }
    }
}

#[component]
fn PedirSenha(nome: String, errada: bool, lendo: bool, ao_enviar: EventHandler<String>, ao_voltar: EventHandler<()>) -> Element {
    let senha = use_signal(String::new);
    let mut vazia = use_signal(|| false);
    let erro = if vazia() {
        Some("Digite a senha do arquivo.")
    } else {
        errada.then_some("A senha não abriu o arquivo. Confira e tente de novo.")
    };
    rsx! {
        form { class: "cartao estreito", novalidate: true,
            onsubmit: move |ev| {
                ev.prevent_default();
                vazia.set(senha.peek().is_empty());
                if !vazia() && !lendo { ao_enviar.call(senha.peek().clone()) }
            },
            h2 { "Este PDF tem senha" }
            p { class: "nota quebra", "{nome}" }
            Campo { id: "senha-do-arquivo", rotulo: "Senha do arquivo", valor: senha, tipo: "password", foco: true, erro: erro.map(String::from),
                dica: Some("É a senha que o banco definiu, muitas vezes os primeiros números do CPF. O app não guarda.") }
            Enviar { ocupado: lendo, texto: "Abrir", durante: "Abrindo…" }
            button { r#type: "button", class: "opcao", onclick: move |_| ao_voltar.call(()), "Escolher outro arquivo" }
        }
    }
}

/// Mostra o que vai sair do aparelho e só envia quando a pessoa toca no botão.
#[component]
fn PedirAoClaude(texto: Rc<str>, banco: &'static str, ao_ler: EventHandler<Fatura>) -> Element {
    let app = usar_app();
    let dono = use_hook(|| Rc::<str>::from(app.nome_do_cofre()));
    let linhas = use_hook(|| Rc::new(claude::preparar(&texto, &dono)));
    let mut lendo = use_signal(|| false);
    let mut erro = use_signal(|| None::<String>);
    let enviar = {
        let linhas = linhas.clone();
        move |_| {
            let (linhas, texto, dono) = (linhas.clone(), texto.clone(), dono.clone());
            async move {
                lendo.set(true);
                erro.set(None);
                let r = servidor::ler_com_claude(&linhas).await;
                lendo.set(false);
                match r.and_then(|r| claude::montar(&texto, &dono, banco, &r)) {
                    Ok(f) => ao_ler.call(f),
                    Err(e) => erro.set(Some(e)),
                }
            }
        }
    };
    rsx! {
        div { class: "pedir-claude",
            p { "O Claude pode ler o texto e separar os lançamentos. O app confere cada valor no arquivo, e nada é gravado antes de você ver." }
            p { class: "nota", "O texto vai para a Anthropic pela conta do Claude ligada ao servidor e gasta o limite do plano. Use só com faturas do dono dessa conta." }
            details {
                summary { "Ver o que será enviado" }
                p { class: "nota", "CPF, cartão, contato e endereço são escondidos, mas algum dado pode escapar." }
                pre { class: "enviado", tabindex: "0", {linhas.join("\n")} }
            }
            if let Some(e) = erro() { p { class: "erro", role: "alert", "{e}" } }
            button { class: "salvar", disabled: lendo(), "aria-busy": "{lendo}", onclick: enviar, if lendo() { "Lendo com o Claude…" } else { "Ler com o Claude" } }
            if lendo() { p { class: "nota", role: "status", "Pode levar um minuto. Não feche esta página." } }
        }
    }
}

// ---------- Fatura ----------

/// O vencimento diz o mês. Sem ele, vale a data no nome do arquivo ou a última compra. O segundo valor diz se é certo.
fn mes_da_fatura(f: &Fatura, arquivo: &str, k: Option<&Cartao>) -> (String, bool) {
    if let Some(m) = f.mes() {
        return (m.into(), true);
    }
    let no_nome = (0..arquivo.len()).find_map(|i| arquivo.get(i..i + 10).filter(|d| mes::ler(d).is_some()));
    if let Some(d) = no_nome {
        return (d[..7].into(), true);
    }
    let ultima = f
        .linhas
        .iter()
        .filter(|l| l.tipo != Tipo::Pagamento)
        .filter_map(|l| l.data.as_deref())
        .max();
    let mes = ultima.and_then(|d| mes::fatura(d, k.and_then(|k| k.fechamento), k.and_then(|k| k.vencimento)));
    (mes.unwrap_or_else(mes_atual), false)
}

/// Cartões que podem ser o da fatura: do mesmo banco ou sem banco informado.
fn possiveis(todos: Vec<Cartao>, banco: &str) -> Vec<Cartao> {
    let serve = |k: &Cartao| banco == "outro" || k.emissor.as_deref().is_none_or(|e| e == banco || e == "outro");
    todos.into_iter().filter(|k| !k.arquivado && serve(k)).collect()
}

fn sugerido(cartoes: &[Cartao], f: &Fatura) -> Option<Cartao> {
    let pelo_final = cartoes.iter().find(|k| k.final_.as_ref().is_some_and(|n| f.finais.contains(n)));
    let mut do_banco = cartoes.iter().filter(|k| k.emissor.as_deref() == Some(f.banco));
    pelo_final
        .or_else(|| match (do_banco.next(), do_banco.next()) {
            // Com final diferente é outro cartão do mesmo banco.
            (Some(k), None) if k.final_.is_none() || f.finais.is_empty() => Some(k),
            _ => None,
        })
        .cloned()
}

fn sobre_a_linha(l: &LinhaFatura) -> String {
    let partes = [
        l.data.as_deref().map(curta),
        l.parcela.map(|(n, t)| format!("{n} de {t}")),
        (l.tipo == Tipo::Estorno).then(|| "estorno".into()),
        (l.valor > 0 && l.conferir()).then(|| "tarifa, juros ou seguro: vale conferir".into()),
    ];
    partes.into_iter().flatten().collect::<Vec<_>>().join(" · ")
}

fn frase_do_gasto(g: &Gasto) -> String {
    let partes = [
        Some(formatar(g.valor)),
        g.data.as_deref().map(curta),
        g.parcela.map(|(n, t)| format!("{n} de {t}")),
        g.recorrente.then(|| "todo mês".into()),
    ];
    format!("{}: {}", g.onde, partes.into_iter().flatten().collect::<Vec<_>>().join(" · "))
}

#[component]
fn ConferirFatura(
    arquivo: Arquivo,
    fatura: Def<Rc<Fatura>>,
    feito: EventHandler<Pronto>,
    ao_voltar: EventHandler<()>,
    ao_reler: EventHandler<Fatura>,
) -> Element {
    let app = usar_app();
    let f = fatura.0;
    let nao_fecha = f.total.is_some_and(|t| (t - f.soma()).abs() > 1);
    // Se o banco mudou o desenho da fatura, o leitor dele deixa escapar linhas.
    let mut com_claude = use_signal(|| false);
    use_future({
        let vale = nao_fecha && f.origem != Origem::Claude && arquivo.texto.is_some();
        move || async move {
            if vale {
                com_claude.set(servidor::claude_pronto().await);
            }
        }
    });
    let resumo = use_hook(|| resumo(&arquivo.bytes));
    let inicial = use_hook(|| {
        let lista = possiveis(app.consultar(|c| cartoes(c, "")).unwrap_or_default(), f.banco);
        let k = sugerido(&lista, &f);
        let (mes, certo) = mes_da_fatura(&f, &arquivo.nome, k.as_ref());
        (k.map_or_else(|| NOVO.to_string(), |k| k.id), mes, certo)
    });
    let mut cartao = use_signal(|| inicial.0.clone());
    let mut mes = use_signal(|| inicial.1.clone());
    let mut erro = use_signal(|| None::<String>);
    let mut previa = use_signal(Previa::default);
    // Refeita quando muda o cartão, o mês ou algum dado do cofre.
    use_effect({
        let f = f.clone();
        move || match app.consultar(|c| conferir_fatura(c, &f, &cartao.read(), &mes.read())) {
            Ok(p) => previa.set(p),
            Err(e) => erro.set(Some(e.to_string())),
        }
    });
    let lista = possiveis(app.consultar(|c| cartoes(c, "")).unwrap_or_default(), f.banco);
    let repetido = app.consultar(|c| ja_importado(c, &resumo, &cartao.read())).unwrap_or(false);
    let novo = cartao_da_fatura(&f);
    let opcoes = lista.iter().map(|k| {
        let final_ = k.final_.as_ref().filter(|n| !k.nome.contains(*n)).map(|n| format!(" (final {n})"));
        (k.id.clone(), format!("{}{}", k.nome, final_.unwrap_or_default()))
    });
    let opcoes: Vec<_> = opcoes.chain([(NOVO.to_string(), format!("Criar o cartão “{}”", novo.nome))]).collect();

    let p = previa.read().clone();
    let grupo = |quer: fn(&Situacao) -> bool| p.itens.iter().cloned().enumerate().filter(|(_, i)| quer(&i.situacao)).collect::<Vec<_>>();
    let novas = grupo(|s| *s == Situacao::Nova);
    let parecidas = grupo(|s| matches!(s, Situacao::Parecida(_)));
    let iguais = grupo(|s| matches!(s, Situacao::Igual(_)));
    let fora = grupo(|s| *s == Situacao::Fora);
    let total = f.total.unwrap_or_else(|| f.soma());
    let (soma, lido) = (p.soma(), f.soma());
    let depois = somar(&mes.read(), 1);
    let a_decidir = parecidas.len() + p.sobrando.len();
    let itens = contar(a_decidir, "gasto", "gastos");

    let importar = {
        let f = f.clone();
        let arquivo = arquivo.clone();
        move |_| {
            let (mes, escolhido) = (mes.peek().clone(), cartao.peek().clone());
            let r = app.registrar(format!("Fatura de {} importada", nome(&mes)), |c| {
                let id = if escolhido == NOVO { salvar_cartao(c, &novo)? } else { escolhido };
                arquivo.tratar(c)?;
                importar_fatura(c, &f, &previa.peek(), &id, &mes, &resumo)
            });
            match r {
                Ok(n) => {
                    let linhas = [
                        (n.novas, "gasto novo", "gastos novos"),
                        (n.conferidas, "já lançado e conferido", "já lançados e conferidos"),
                        (n.futuras, "parcela nos próximos meses", "parcelas nos próximos meses"),
                    ];
                    feito.call(Pronto {
                        resumo: resumo.clone(),
                        titulo: format!("Fatura de {} importada", extenso(&mes)),
                        linhas: linhas.iter().filter(|l| l.0 > 0).map(|l| contar(l.0, l.1, l.2)).collect(),
                        mes: Some(mes),
                        conta: None,
                    });
                }
                Err(e) => erro.set(Some(e.to_string())),
            }
        }
    };
    rsx! {
        div { class: "colunas",
            section { class: "cartao",
                h2 { class: "suave", if f.banco == "outro" { "Total da fatura" } else { "Fatura {banco_por_extenso(f.banco)}" } }
                p { class: "total", {formatar(total)} }
                if let Some(v) = &f.vencimento { p { class: "nota", "Vence em {com_ano(v)}." } }
                Lista { id: "cartao", rotulo: "Cartão", valor: cartao(), opcoes, ao_mudar: move |v| { erro.set(None); cartao.set(v) } }
                div { class: "campo",
                    span { class: "rotulo", "Fatura que vence em" }
                    Passador { mes: mes(), ao_mudar: move |m| { erro.set(None); mes.set(m) } }
                    if !inicial.2 { p { class: "nota alerta", "O arquivo não traz o vencimento. Confira se o mês é este." } }
                }
                dl { class: "detalhe",
                    dt { "Soma no app depois de importar" } dd { {formatar(soma)} }
                    if soma != total { dt { "Diferença para o banco" } dd { {formatar(soma - total)} } }
                }
                if (total - lido).abs() > 1 { p { class: "nota alerta", "A soma das compras lidas é {formatar(lido)}, diferente do total da fatura. Pode faltar alguma linha: confira." } }
                match f.origem {
                    Origem::Banco => rsx! {},
                    Origem::Geral => rsx! { p { class: "nota alerta", "O app não conhece este banco. A soma bate com o total da fatura, mas confira os lançamentos." } },
                    Origem::Claude => rsx! { p { class: "nota alerta", "Lida com o Claude. Os valores estão no arquivo e a soma bate com o total, mas confira os lançamentos." } },
                }
                if com_claude() { PedirAoClaude { texto: arquivo.texto.clone().unwrap_or_default(), banco: f.banco, ao_ler: ao_reler } }
                if repetido { p { class: "nota alerta", "Este arquivo já foi importado neste cartão." } } else if a_decidir > 0 { p { class: "nota alerta", "Antes de importar, veja {itens} que o app não sabe resolver sozinho." } }
                if let Some(e) = erro() { p { class: "erro", role: "alert", "{e}" } }
                button { class: "salvar", disabled: repetido, onclick: importar, "Importar fatura" }
                button { class: "opcao", onclick: move |_| ao_voltar.call(()), "Escolher outro arquivo" }
            }
            div {
                if !parecidas.is_empty() {
                    section { class: "cartao fatura decidir",
                        h3 { "São o mesmo gasto?" }
                        p { class: "nota", "A data ou o valor na fatura é diferente do que está no app." }
                        ul { class: "lista",
                            for (i, item) in parecidas {
                                if let Situacao::Parecida(g) = &item.situacao {
                                    li { key: "{i}",
                                        div { class: "linha", span { class: "nome", "{item.linha.descricao}" } span { class: "valor", {formatar(item.linha.valor)} } small { {sobre_a_linha(&item.linha)} } }
                                        p { class: "nota", "No app, {frase_do_gasto(g)}" }
                                        Escolha { sobre: item.linha.descricao.clone(), valor: item.sim, opcoes: vec![(true, "É o mesmo".to_string()), (false, "São dois gastos".into())], ao_mudar: move |s| previa.write().itens[i].sim = s }
                                    }
                                }
                            }
                        }
                    }
                }
                if !p.sobrando.is_empty() {
                    section { class: "cartao fatura decidir",
                        h3 { "No app, mas fora da fatura" }
                        p { class: "nota", "Compra perto do fechamento costuma vir na próxima." }
                        ul { class: "lista",
                            for (i, (g, destino)) in p.sobrando.iter().cloned().enumerate() {
                                li { key: "{g.id}",
                                    div { class: "linha", span { class: "nome", "{g.onde}" } span { class: "valor", {formatar(g.valor)} } small { {sobre_a_data(&g)} } }
                                    Escolha { sobre: g.onde.clone(), valor: destino,
                                        opcoes: vec![(Destino::Fica, "Manter aqui".to_string()), (Destino::Proxima, format!("Passar para {}", nome(&depois))), (Destino::Sai, "Excluir".into())],
                                        ao_mudar: move |d| previa.write().sobrando[i].1 = d }
                                }
                            }
                        }
                    }
                }
                section { class: "cartao fatura",
                    header { h3 { "Novos ({novas.len()})" } strong { {formatar(novas.iter().filter(|(_, i)| i.sim).map(|(_, i)| i.linha.valor).sum())} } }
                    if novas.is_empty() { p { class: "nota", "Tudo desta fatura já estava lançado." } } else { p { class: "nota", "Toque para deixar algum de fora." } }
                    ul { class: "lista",
                        for (i, item) in novas {
                            li { key: "{i}", class: if !item.sim { "pago" },
                                button { class: "com-marca", role: "checkbox", "aria-checked": "{item.sim}", onclick: move |_| { let mut p = previa.write(); p.itens[i].sim = !p.itens[i].sim; },
                                    span { class: "marca", "aria-checked": "{item.sim}", "aria-hidden": "true", span { if item.sim { "✓" } } }
                                    span { class: "nome", "{item.linha.descricao}" }
                                    span { class: "valor", {formatar(item.linha.valor)} }
                                    small { class: if item.linha.valor > 0 && item.linha.conferir() { "alerta" }, {sobre_a_linha(&item.linha)} }
                                }
                            }
                        }
                    }
                }
                if !iguais.is_empty() {
                    details { class: "cartao guardadas fatura",
                        summary { "Já lançados ({iguais.len()})" }
                        ul { class: "lista",
                            for (i, item) in iguais {
                                if let Situacao::Igual(g) = &item.situacao {
                                    li { key: "{i}", div { class: "linha", span { class: "nome", "{g.onde}" } span { class: "valor", {formatar(item.linha.valor)} } small { "na fatura, {item.linha.descricao} · {sobre_a_linha(&item.linha)}" } } }
                                }
                            }
                        }
                    }
                }
                if !fora.is_empty() {
                    details { class: "cartao guardadas fatura",
                        summary { "Pagamentos, que não entram ({fora.len()})" }
                        ul { class: "lista",
                            for (i, item) in fora { li { key: "{i}", div { class: "linha", span { class: "nome", "{item.linha.descricao}" } span { class: "valor", {formatar(item.linha.valor)} } small { {sobre_a_linha(&item.linha)} } } } }
                        }
                    }
                }
            }
        }
    }
}

fn banco_por_extenso(codigo: &str) -> &'static str {
    EMISSORES.iter().find(|e| e.0 == codigo).map_or("", |e| e.1)
}

/// Poucas opções lado a lado para um item da lista.
#[component]
fn Escolha<T: Clone + PartialEq + 'static>(sobre: String, valor: T, opcoes: Vec<(T, String)>, ao_mudar: EventHandler<T>) -> Element {
    rsx! {
        div { class: "opcoes", role: "group", "aria-label": "{sobre}",
            for (v, texto) in opcoes { button { key: "{texto}", "aria-pressed": valor == v, onclick: move |_| ao_mudar.call(v.clone()), "{texto}" } }
        }
    }
}

// ---------- Extrato ----------

fn conta_sugerida(contas: &[ContaBancaria], e: &Extrato) -> String {
    let limpo = |s: &str| nucleo::categoria::padrao(s).replace(' ', "");
    let banco = e.banco.map(|b| limpo(banco_por_extenso(b)));
    let achada = banco.and_then(|b| contas.iter().find(|k| limpo(&k.banco).contains(&b)));
    achada.map_or_else(
        || {
            if contas.is_empty() || e.banco.is_some() {
                NOVO.into()
            } else {
                String::new()
            }
        },
        |k| k.id.clone(),
    )
}

#[component]
fn ConferirExtrato(arquivo: Arquivo, extrato: Def<Rc<Extrato>>, feito: EventHandler<Pronto>, ao_voltar: EventHandler<()>) -> Element {
    let app = usar_app();
    let e = extrato.0;
    let resumo = use_hook(|| resumo(&arquivo.bytes));
    let contas = app.consultar(contas_bancarias).unwrap_or_default();
    let mut conta = use_signal(|| conta_sugerida(&contas, &e));
    let mut erro = use_signal(|| None::<String>);
    let dados = app.consultar(|c| Ok((conferir_extrato(c, &e, &conta.read())?, ja_importado(c, &resumo, &conta.read())?)));
    let (p, repetido) = match dados {
        Ok(d) => d,
        Err(e) => return rsx! { p { class: "erro caixa", role: "alert", "Não foi possível conferir o extrato: {e}" } },
    };
    let banco = e.banco.map_or("da conta", banco_por_extenso);
    let mut opcoes: Vec<_> = contas.iter().map(|k| (k.id.clone(), k.nome())).collect();
    opcoes.push((
        NOVO.into(),
        format!("Criar a conta “{}”", e.banco.map_or("Minha conta", banco_por_extenso)),
    ));
    if conta.read().is_empty() {
        opcoes.insert(0, (String::new(), "Escolha a conta".into()));
    }
    let novas: Vec<_> = p.linhas.iter().filter(|l| !l.2).cloned().collect();
    let repetidas = p.linhas.len() - novas.len();
    let (entra, sai) = novas
        .iter()
        .fold((0, 0), |(a, b), l| if l.0.valor > 0 { (a + l.0.valor, b) } else { (a, b + l.0.valor) });
    let meses = p.meses();
    let importar = {
        let (e, ultimo) = (e.clone(), meses.last().cloned());
        move |_| {
            let escolhida = conta.peek().clone();
            if escolhida.is_empty() {
                return erro.set(Some("Escolha de qual conta é este extrato.".into()));
            }
            let r = app.registrar("Extrato importado".into(), |c| {
                let id = if escolhida == NOVO {
                    conta_do_extrato(c, &e, &dia(0))?
                } else {
                    escolhida
                };
                arquivo.tratar(c)?;
                Ok((importar_extrato(c, &e, &id, &resumo)?, id))
            });
            match r {
                Ok((n, id)) => feito.call(Pronto {
                    resumo: resumo.clone(),
                    titulo: "Extrato importado".into(),
                    linhas: vec![if n == 0 {
                        "Nenhum lançamento novo: todos já estavam na conta.".into()
                    } else {
                        contar(n, "lançamento novo", "lançamentos novos")
                    }],
                    mes: ultimo.clone(),
                    conta: Some(id),
                }),
                Err(x) => erro.set(Some(x.to_string())),
            }
        }
    };
    rsx! {
        div { class: "colunas",
            section { class: "cartao",
                h2 { "Extrato {banco}" }
                if let (Some(de), Some(ate)) = (&e.inicio, &e.fim) { p { class: "nota", "De {com_ano(de)} a {com_ano(ate)}." } }
                Lista { id: "conta", rotulo: "Conta", valor: conta(), opcoes, ao_mudar: move |v| { erro.set(None); conta.set(v) } }
                dl { class: "detalhe",
                    dt { "Lançamentos novos" } dd { "{novas.len()}" }
                    if repetidas > 0 { dt { "Já estavam na conta" } dd { "{repetidas}" } }
                    dt { "Entrou" } dd { {formatar(entra)} }
                    dt { "Saiu" } dd { {formatar(sai)} }
                    if let Some((v, _)) = &p.saldo { dt { "Saldo passa a ser" } dd { {formatar(*v)} } }
                }
                if repetido { p { class: "nota alerta", "Este arquivo já foi importado nesta conta." } }
                if let Some(e) = erro() { p { class: "erro", role: "alert", "{e}" } }
                button { class: "salvar", disabled: repetido, onclick: importar, "Importar extrato" }
                button { class: "opcao", onclick: move |_| ao_voltar.call(()), "Escolher outro arquivo" }
            }
            div {
                if novas.is_empty() { section { class: "cartao", p { class: "nota", "Todos os lançamentos deste arquivo já estão na conta." } } }
                for m in meses {
                    if novas.iter().any(|l| l.1 == m) {
                        section { key: "{m}", class: "cartao fatura",
                            h3 { "Novos em {extenso(&m)}" }
                            ul { class: "lista",
                                for (i, (l, _, _)) in novas.iter().filter(|l| l.1 == m).cloned().enumerate() {
                                    li { key: "{i}", div { class: "linha", span { class: "nome", "{l.descricao}" } span { class: "valor", {formatar(l.valor)} }
                                        small { class: if l.conferir { "alerta" }, {l.data.as_deref().map(curta).unwrap_or_default()} if l.conferir { " · tarifa, juros ou seguro: vale conferir" } } } }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

// ---------- Planilha ----------

#[component]
fn ConferirPlanilha(arquivo: Arquivo, planilha: Def<Rc<Planilha>>, feito: EventHandler<Pronto>, ao_voltar: EventHandler<()>) -> Element {
    let app = usar_app();
    let p = planilha.0;
    let mut erro = use_signal(|| None::<String>);
    let conteudo = p.conteudo();
    let periodo = p.periodo();
    let importar = {
        let (p, ultimo) = (p.clone(), periodo.as_ref().map(|m| m.1.clone().min(mes_atual())));
        move |_| match app.registrar("Planilha importada".into(), |c| {
            arquivo.tratar(c).and_then(|()| p.importar(c, &arquivo.bytes))
        }) {
            Ok(n) => {
                let linhas = [
                    (n.cartoes, "cartão", "cartões"),
                    (n.gastos, "gasto no cartão", "gastos no cartão"),
                    (n.bancos, "conta bancária", "contas bancárias"),
                    (n.contas, "conta a pagar", "contas a pagar"),
                    (n.receitas, "receita", "receitas"),
                    (n.investimentos, "investimento", "investimentos"),
                    (
                        n.repetidos,
                        "já estava no cofre e não se repetiu",
                        "já estavam no cofre e não se repetiram",
                    ),
                ];
                feito.call(Pronto {
                    resumo: resumo(&arquivo.bytes),
                    titulo: "Planilha importada".into(),
                    linhas: linhas.iter().filter(|l| l.0 > 0).map(|l| contar(l.0, l.1, l.2)).collect(),
                    mes: ultimo.clone(),
                    conta: None,
                })
            }
            Err(e) => erro.set(Some(e.to_string())),
        }
    };
    rsx! {
        section { class: "cartao estreito",
            h2 { "{p.origem()}" }
            if let Some((de, ate)) = &periodo { p { class: "nota", if de == ate { "Lançamentos de {extenso(de)}." } else { "Lançamentos de {extenso(de)} a {extenso(ate)}." } } }
            dl { class: "detalhe quantos", for (n, um, varios) in conteudo.iter().copied() { dt { key: "{um}", if n == 1 { "{um}" } else { "{varios}" } } dd { "{n}" } } }
            if conteudo.is_empty() { p { class: "nota", "A planilha está vazia." } }
            p { class: "nota", "O que já está no cofre não se repete." }
            if !p.avisos.is_empty() {
                p { class: "nota alerta", {contar(p.avisos.len(), "linha não entra:", "linhas não entram:")} }
                ul { class: "avisos", for a in p.avisos.iter().take(10) { li { key: "{a}", "{a}" } } if p.avisos.len() > 10 { li { "e mais {p.avisos.len() - 10}" } } }
            }
            if let Some(e) = erro() { p { class: "erro", role: "alert", "{e}" } }
            button { class: "salvar", disabled: conteudo.is_empty(), onclick: importar, "Importar planilha" }
            button { class: "opcao", onclick: move |_| ao_voltar.call(()), "Escolher outro arquivo" }
        }
    }
}

// ---------- Depois ----------

#[component]
fn Importado(pronto: Pronto, ir: EventHandler<Aba>, ao_voltar: EventHandler<()>) -> Element {
    let app: App = usar_app();
    // "Desfazer" pode ter tirado a importação enquanto esta página está aberta.
    let valendo = app.consultar(|c| foi_importado(c, &pronto.resumo)).unwrap_or(false);
    let ver = {
        let pronto = pronto.clone();
        move |_| {
            let mut app = app;
            if let Some(m) = &pronto.mes {
                app.mes.set(m.clone());
            }
            if let Some(k) = &pronto.conta {
                app.conta.set(k.clone());
            }
            ir.call(if pronto.conta.is_some() { Aba::Extrato } else { Aba::Lancamentos });
        }
    };
    rsx! {
        section { class: "cartao estreito",
            if valendo {
                h2 { "{pronto.titulo}" }
                ul { class: "avisos", for l in pronto.linhas.iter() { li { key: "{l}", "{l}" } } }
                button { class: "salvar", onclick: ver, if pronto.conta.is_some() { "Ver extrato" } else { "Ver lançamentos" } }
            } else {
                h2 { "Importação desfeita" }
                p { class: "nota", "O cofre voltou a ser como era antes." }
            }
            button { class: "opcao", onclick: move |_| ao_voltar.call(()), "Importar outro arquivo" }
        }
    }
}
