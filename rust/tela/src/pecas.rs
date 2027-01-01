//! Peças de formulário usadas em todas as telas.
use crate::app::{mes_atual, usar_app};
use dioxus::prelude::*;
use gloo_timers::future::TimeoutFuture;
use nucleo::{
    dinheiro::{formatar, no_campo},
    mes::{extenso, somar},
};

/// Deixa o botão mudar para "Abrindo…" antes da conta pesada da senha.
pub async fn respirar() {
    TimeoutFuture::new(40).await;
}

pub fn focar(ev: Event<MountedData>) {
    spawn(async move {
        let _ = ev.set_focus(true).await;
    });
}

#[component]
pub fn Topo(children: Element) -> Element {
    rsx! { header { class: "topo", h1 { "Boongo" b { "Money" } } {children} } }
}

/// Embrulho para passar valores sem comparação às peças; cada passo é montado do zero.
#[derive(Clone)]
pub struct Def<T>(pub T);
impl<T> PartialEq for Def<T> {
    fn eq(&self, _: &Self) -> bool {
        true
    }
}

/// Campo com rótulo e erro ligados para leitores de tela.
#[component]
pub fn Campo(
    id: &'static str,
    rotulo: &'static str,
    valor: Signal<String>,
    #[props(default)] erro: Option<String>,
    #[props(default = "text")] tipo: &'static str,
    #[props(default = "off")] completar: &'static str,
    #[props(default)] foco: bool,
    #[props(default)] numerico: bool,
    #[props(default)] dica: Option<&'static str>,
) -> Element {
    let mut valor = valor;
    let id_erro = format!("{id}-erro");
    let invalido = erro.is_some();
    rsx! {
        div { class: "campo",
            label { r#for: id, "{rotulo}" }
            input { id, r#type: tipo, inputmode: if numerico { "numeric" }, autocomplete: completar, value: "{valor}",
                "aria-invalid": invalido, "aria-describedby": "{id_erro}",
                onmounted: move |ev| if foco { focar(ev) },
                oninput: move |ev| valor.set(ev.value()) }
            if let Some(d) = dica { p { class: "nota", "{d}" } }
            p { id: "{id_erro}", class: "erro", {erro.unwrap_or_default()} }
        }
    }
}

/// Valor em reais, digitado da direita para a esquerda. Texto colado é lido como está escrito.
#[component]
pub fn CampoValor(
    valor: Signal<i64>,
    rotulo: String,
    #[props(default)] erro: Option<String>,
    #[props(default)] foco: bool,
    #[props(default = "valor")] id: &'static str,
) -> Element {
    let mut valor = valor;
    let id_erro = format!("{id}-erro");
    let invalido = erro.is_some();
    rsx! {
        div { class: "campo grande",
            label { r#for: id, "{rotulo}" }
            input { id, inputmode: "numeric", autocomplete: "off", value: formatar(valor()),
                "aria-invalid": invalido, "aria-describedby": "{id_erro}",
                onmounted: move |ev| if foco { focar(ev) },
                oninput: move |ev| { let v = no_campo(*valor.peek(), &ev.value()); valor.set(v) } }
            p { id: "{id_erro}", class: "erro", {erro.unwrap_or_default()} }
        }
    }
}

/// Lista de escolha com rótulo. Cada opção é (valor, texto).
#[component]
pub fn Lista(id: &'static str, rotulo: String, valor: String, opcoes: Vec<(String, String)>, ao_mudar: EventHandler<String>) -> Element {
    rsx! {
        div { class: "campo",
            label { r#for: id, "{rotulo}" }
            select { id, onchange: move |ev| ao_mudar.call(ev.value()),
                for (v, texto) in opcoes { option { key: "{v}", value: "{v}", selected: v == valor, "{texto}" } }
            }
        }
    }
}

/// Escolha entre poucas opções, todas à vista.
#[component]
pub fn Opcoes<T: Clone + PartialEq + 'static>(
    rotulo: &'static str,
    valor: Option<T>,
    opcoes: Vec<(T, String)>,
    ao_mudar: EventHandler<T>,
) -> Element {
    rsx! {
        div { class: "campo", role: "group", "aria-label": rotulo,
            span { class: "rotulo", "aria-hidden": "true", "{rotulo}" }
            div { class: "opcoes",
                for (v, texto) in opcoes {
                    button { key: "{texto}", r#type: "button", "aria-pressed": valor.as_ref() == Some(&v), onclick: move |_| ao_mudar.call(v.clone()), "{texto}" }
                }
            }
        }
    }
}

/// Mês com botões de anterior e próximo.
#[component]
pub fn Passador(mes: String, ao_mudar: EventHandler<String>) -> Element {
    let (antes, depois) = (somar(&mes, -1), somar(&mes, 1));
    rsx! {
        div { class: "passo",
            button { r#type: "button", "aria-label": "Mês anterior", onclick: move |_| ao_mudar.call(antes.clone()), "‹" }
            span { "aria-live": "polite", {extenso(&mes)} }
            button { r#type: "button", "aria-label": "Próximo mês", onclick: move |_| ao_mudar.call(depois.clone()), "›" }
        }
    }
}

/// O mês que vale para todas as páginas, com o caminho de volta para o atual.
#[component]
pub fn PassadorDoMes() -> Element {
    let mut app = usar_app();
    let mes = (app.mes)();
    let atual = mes_atual();
    rsx! {
        Passador { mes: mes.clone(), ao_mudar: move |m| app.mes.set(m) }
        if mes != atual { button { class: "discreto volta-mes", onclick: move |_| app.mes.set(mes_atual()), "Voltar para {extenso(&atual)}" } }
    }
}

/// Senha nova duas vezes, com as exigências à vista e a opção de mostrar o que foi digitado.
#[component]
pub fn SenhaNova(senha: Signal<String>, repetida: Signal<String>, tentou: bool, rotulo: &'static str) -> Element {
    let mut mostrar = use_signal(|| false);
    let tipo = if mostrar() { "text" } else { "password" };
    let regras = nucleo::senha::regras(&senha.read());
    let faltam = tentou && !nucleo::senha::valida(&senha.read());
    let diferentes = (tentou || !repetida.read().is_empty()) && *senha.read() != *repetida.read();
    rsx! {
        Campo { id: "senha-nova", rotulo, valor: senha, tipo, completar: "new-password", erro: faltam.then(|| "A senha ainda não cumpre os itens abaixo.".to_string()) }
        ul { class: "regras",
            for (texto, ok) in regras {
                li { key: "{texto}", class: if ok { "ok" }, span { "aria-hidden": "true", if ok { "✓ " } else { "○ " } } "{texto}" span { class: "so-leitor", if ok { " (cumprido)" } else { " (falta)" } } }
            }
        }
        Campo { id: "senha-repetida", rotulo: "Repita a senha", valor: repetida, tipo, completar: "new-password", erro: diferentes.then(|| "As senhas não são iguais.".to_string()) }
        label { class: "marcar", input { r#type: "checkbox", checked: mostrar(), onchange: move |ev| mostrar.set(ev.checked()) } "Mostrar senha" }
    }
}

#[component]
pub fn Enviar(ocupado: bool, texto: &'static str, durante: &'static str) -> Element {
    rsx! { button { class: "salvar", disabled: ocupado, if ocupado { "{durante}" } else { "{texto}" } } }
}

/// Botão que abre a escolha de um arquivo e entrega nome e conteúdo.
/// `aceita` vazio mostra todos: há celulares que escondem os tipos que não conhecem, como .ofx.
#[component]
pub fn EscolherArquivo(
    #[props(default = "Abrir um arquivo .bgm")] texto: &'static str,
    #[props(default = ".bgm")] aceita: &'static str,
    #[props(default = u64::MAX)] limite: u64,
    #[props(default)] principal: bool,
    ao_ler: EventHandler<Result<(String, Vec<u8>), String>>,
) -> Element {
    rsx! {
        label { class: if principal { "opcao principal" } else { "opcao" },
            "{texto}"
            input { r#type: "file", accept: aceita,
                onchange: move |ev| async move {
                    let Some(f) = ev.files().into_iter().next() else { return };
                    if f.size() > limite {
                        return ao_ler.call(Err(format!("O arquivo tem mais de {} MB.", limite / 1024 / 1024)));
                    }
                    ao_ler.call(f.read_bytes().await.map(|b| (f.name(), b.to_vec())).map_err(|_| "Não foi possível ler o arquivo.".to_string()));
                }
            }
        }
    }
}
