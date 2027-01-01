//! Senha, frase de recuperação, restauração de cópia e exclusão do cofre.
use crate::{
    app::{usar_app, Ligacao},
    guarda::{self, copiar_texto},
    lancar::{fechar, Janela},
    pecas::*,
};
use cofre::{Copia, Erro, NovaFrase, Segredo};
use dioxus::prelude::*;
use std::rc::Rc;

fn senha_errada(e: Erro, texto: &str) -> String {
    if e == Erro::SegredoIncorreto {
        texto.into()
    } else {
        e.to_string()
    }
}

/// O que dizer depois de gravar. Sem gravação, a faixa de erro já avisa.
async fn concluir(mut app: crate::app::App, o_que: &str, antiga: &str) {
    if app.salvar().await {
        app.sincronizar().await;
        let faltou = app.aberto().is_some_and(|a| a.sessao.borrow().falta_reproteger());
        app.aviso.set(Some(if faltou {
            format!("{o_que} Algumas versões guardadas aqui ainda abrem com {antiga}; o app tenta de novo na próxima vez que salvar.")
        } else {
            format!("{o_que} Cópias que você baixou antes continuam com {antiga}.")
        }));
    }
}

#[component]
pub fn FormSenha() -> Element {
    let app = usar_app();
    let (atual, senha, repetida) = (use_signal(String::new), use_signal(String::new), use_signal(String::new));
    let mut tentou = use_signal(|| false);
    let mut erro = use_signal(|| None::<String>);
    let mut ocupado = use_signal(|| false);
    let enviar = move |_| {
        spawn(async move {
            tentou.set(true);
            erro.set(None);
            if ocupado() || !nucleo::senha::valida(&senha.peek()) || *senha.peek() != *repetida.peek() {
                return;
            }
            ocupado.set(true);
            respirar().await;
            if let Err(e) = app.exigir_servidor().await {
                erro.set(Some(e.to_string()));
                ocupado.set(false);
                return;
            }
            match app.alterar(|s| s.trocar_senha(&atual.peek(), &senha.peek())) {
                Ok(()) => {
                    fechar(app);
                    // Fora da folha, que deixa de existir aqui.
                    dioxus::core::spawn_forever(concluir(app, "Senha trocada.", "a senha antiga"));
                }
                Err(e) => {
                    erro.set(Some(senha_errada(e, "Senha atual incorreta.")));
                    ocupado.set(false);
                }
            }
        });
    };
    let mudou = !atual.read().is_empty() || !senha.read().is_empty();
    rsx! {
        Janela { titulo: "Trocar senha", mudou, ao_enviar: enviar,
            Campo { id: "senha", rotulo: "Senha atual", valor: atual, tipo: "password", completar: "current-password", foco: true, erro: erro() }
            SenhaNova { senha, repetida, tentou: tentou(), rotulo: "Senha nova" }
            p { class: "nota", "A frase de recuperação continua a mesma." }
            Enviar { ocupado: ocupado(), texto: "Trocar senha", durante: "Trocando…" }
        }
    }
}

/// As 12 palavras, com o botão de copiar.
#[component]
pub fn Palavras(frase: String) -> Element {
    let mut copiada = use_signal(|| None::<bool>);
    let texto = frase.clone();
    rsx! {
        ol { class: "palavras", for (i, p) in frase.split(' ').enumerate() { li { key: "{i}", span { "{i + 1}" } "{p}" } } }
        button { class: "opcao", r#type: "button", onclick: move |_| { let t = texto.clone(); async move { copiada.set(Some(copiar_texto(&t).await)) } },
            match copiada() { Some(true) => "Frase copiada", Some(false) => "Não deu para copiar; anote à mão", None => "Copiar frase" }
        }
        p { class: "nota", "Quem tiver a frase abre o cofre. Guarde em papel ou num gerenciador de senhas." }
    }
}

#[component]
pub fn FormFrase() -> Element {
    let app = usar_app();
    let senha = use_signal(String::new);
    let mut nova = use_signal(|| None::<NovaFrase>);
    let mut guardei = use_signal(|| false);
    let mut erro = use_signal(|| None::<String>);
    let mut ocupado = use_signal(|| false);
    let enviar = move |_| {
        spawn(async move {
            if ocupado() {
                return;
            }
            erro.set(None);
            if nova.peek().is_some() {
                if !guardei() {
                    erro.set(Some("Marque que você guardou a frase para continuar.".into()));
                    return;
                }
                if let Err(e) = app.exigir_servidor().await {
                    erro.set(Some(e.to_string()));
                    return;
                }
                let Some(n) = nova.write().take() else { return };
                let r = app.alterar(|s| {
                    s.usar_frase(n);
                    Ok(())
                });
                match r {
                    Ok(()) => {
                        fechar(app);
                        dioxus::core::spawn_forever(concluir(app, "Frase trocada.", "a frase antiga"));
                    }
                    Err(e) => erro.set(Some(e.to_string())),
                }
                return;
            }
            ocupado.set(true);
            respirar().await;
            let r = app
                .aberto()
                .ok_or(Erro::Falha("O cofre está bloqueado.".into()))
                .and_then(|a| a.sessao.borrow().nova_frase(&senha.peek()));
            match r {
                Ok(f) => nova.set(Some(f)),
                Err(e) => erro.set(Some(senha_errada(e, "Senha incorreta."))),
            }
            ocupado.set(false);
        });
    };
    let frase = nova.read().as_ref().map(|n| n.frase.clone());
    rsx! {
        Janela { titulo: "Nova frase de recuperação", mudou: frase.is_some(), ao_enviar: enviar,
            if let Some(frase) = frase {
                p { "A frase antiga só deixa de valer quando você tocar em “Usar esta frase”." }
                Palavras { frase }
                label { class: "marcar", input { r#type: "checkbox", checked: guardei(), onchange: move |ev| { guardei.set(ev.checked()); erro.set(None); } } "Guardei a frase em lugar seguro" }
                p { class: "erro", role: "alert", {erro().unwrap_or_default()} }
                Enviar { ocupado: false, texto: "Usar esta frase", durante: "" }
            } else {
                p { class: "nota", "Use se você perdeu a frase ou se alguém pode ter visto. A senha continua a mesma; se ela também vazou, troque-a antes." }
                Campo { id: "senha", rotulo: "Senha do cofre", valor: senha, tipo: "password", completar: "current-password", foco: true, erro: erro() }
                Enviar { ocupado: ocupado(), texto: "Gerar nova frase", durante: "Gerando…" }
            }
        }
    }
}

#[derive(Clone, PartialEq)]
enum Leitura {
    Lendo,
    PedeSenha,
    Pronta,
    Recusada(String),
}

fn quantos(n: i64) -> String {
    if n == 1 {
        "1 lançamento".into()
    } else {
        format!("{n} lançamentos")
    }
}

/// Troca os dados do cofre pelos de um arquivo, depois de mostrar o que há em cada um.
#[component]
pub fn FormRestaurar(nome: String, bytes: Rc<Vec<u8>>) -> Element {
    let mut app = usar_app();
    let senha = use_signal(String::new);
    let mut erro = use_signal(|| None::<String>);
    let mut ocupado = use_signal(|| false);
    let mut copia = use_signal(|| None::<Copia>);
    let mut leitura = use_signal(|| Leitura::Lendo);
    let ler = {
        let bytes = bytes.clone();
        move |segredo: Option<Segredo>| {
            let a = app.aberto().ok_or(Erro::Falha("O cofre está bloqueado.".into()))?;
            let c = a.sessao.borrow().ler_copia(&bytes, segredo)?;
            copia.set(Some(c));
            leitura.set(Leitura::Pronta);
            Ok::<_, Erro>(())
        }
    };
    let mut primeira = ler.clone();
    use_effect(move || match primeira(None) {
        Ok(()) => {}
        Err(Erro::SegredoIncorreto) => leitura.set(Leitura::PedeSenha),
        Err(e) => leitura.set(Leitura::Recusada(e.to_string())),
    });
    let enviar = move |_| {
        let mut ler = ler.clone();
        spawn(async move {
            if ocupado() {
                return;
            }
            erro.set(None);
            ocupado.set(true);
            respirar().await;
            if leitura() == Leitura::PedeSenha {
                let digitada = senha.peek().clone();
                if let Err(e) = ler(Some(Segredo::Senha(&digitada))) {
                    erro.set(Some(senha_errada(e, "Esta não é a senha do arquivo.")));
                }
                ocupado.set(false);
                return;
            }
            // Grava antes o que falta: é essa versão que permite voltar atrás.
            if !app.salvar().await {
                erro.set(Some("Não foi possível salvar o cofre antes de trocar os dados. Nada foi mudado.".into()));
                ocupado.set(false);
                return;
            }
            let Some(c) = copia.write().take() else { return };
            match app.alterar(|s| s.restaurar(c)) {
                Ok(()) => {
                    fechar(app);
                    dioxus::core::spawn_forever(async move {
                        if app.salvar().await {
                            app.aviso
                                .set(Some("Dados do arquivo restaurados. Os de antes continuam em “Versões guardadas”.".into()));
                        }
                    });
                }
                Err(e) => {
                    leitura.set(Leitura::Recusada(e.to_string()));
                    ocupado.set(false);
                }
            }
        });
    };
    let hoje = app
        .aberto()
        .and_then(|a| a.sessao.borrow().lancamentos().ok())
        .map(quantos)
        .unwrap_or_default();
    rsx! {
        Janela { titulo: "Restaurar uma cópia", mudou: false, ao_enviar: enviar,
            p { class: "nota", style: "overflow-wrap: anywhere", "{nome}" }
            match leitura() {
                Leitura::Lendo => rsx! { p { role: "status", "Lendo o arquivo…" } },
                Leitura::Recusada(e) => rsx! { p { class: "erro", role: "alert", "{e}" } },
                Leitura::PedeSenha => rsx! {
                    p { "Este arquivo tem outra senha. Digite a que valia quando ele foi salvo." }
                    Campo { id: "senha", rotulo: "Senha do arquivo", valor: senha, tipo: "password", foco: true, erro: erro() }
                    Enviar { ocupado: ocupado(), texto: "Abrir arquivo", durante: "Abrindo…" }
                },
                Leitura::Pronta => rsx! {
                    if let Some(c) = copia.read().as_ref() {
                        dl { class: "detalhe",
                            dt { "Cofre do arquivo" } dd { "{c.nome}" }
                            dt { "Salvo em" } dd { {guarda::data(js_sys::Date::parse(&c.salvo_iso))} }
                            dt { "No arquivo" } dd { {quantos(c.lancamentos)} }
                            dt { "Hoje neste cofre" } dd { "{hoje}" }
                        }
                    }
                    p { "Os dados do arquivo entram no lugar dos atuais. A senha e a frase deste cofre não mudam, e os dados de agora ficam em “Versões guardadas”." }
                    p { class: "erro", role: "alert", {erro().unwrap_or_default()} }
                    Enviar { ocupado: ocupado(), texto: "Substituir os dados", durante: "Substituindo…" }
                },
            }
        }
    }
}

/// Apaga um cofre deste aparelho. Pede a palavra "apagar" porque não há volta.
#[component]
pub fn ApagarCofre(id: String, nome: String, #[props(default)] ao_apagar: EventHandler<()>) -> Element {
    let app = usar_app();
    let palavra = use_signal(String::new);
    let mut erro = use_signal(|| None::<String>);
    let mut ocupado = use_signal(|| false);
    let apagar = move |ev: FormEvent| {
        ev.prevent_default();
        let id = id.clone();
        async move {
            if ocupado() {
                return;
            }
            if palavra.peek().trim().to_lowercase() != "apagar" {
                erro.set(Some("Digite apagar para confirmar.".into()));
                return;
            }
            ocupado.set(true);
            let r = if app.aberto().is_some() {
                app.apagar().await
            } else {
                async {
                    let _trava = guarda::travar(&id).await?;
                    app.apagar_de_tudo(&id).await
                }
                .await
            };
            match r {
                Ok(()) => ao_apagar.call(()),
                Err(e) => {
                    erro.set(Some(e.to_string()));
                    ocupado.set(false);
                }
            }
        }
    };
    rsx! {
        details { class: "apagar",
            summary { "Apagar este cofre" }
            form { novalidate: true, onsubmit: apagar,
                if (app.ligacao)() == Ligacao::Sem {
                    p { "Apaga deste aparelho os dados e todas as versões guardadas de {nome}. Não dá para desfazer. Arquivos que você baixou continuam com você." }
                } else {
                    p { "Apaga do servidor e deste aparelho os dados e todas as versões guardadas de {nome}. Não dá para desfazer pelo app. Continuam existindo os arquivos que você baixou e as cópias na pasta do computador." }
                }
                Campo { id: "apagar", rotulo: "Digite apagar para confirmar", valor: palavra, erro: erro() }
                button { class: "opcao perigo", disabled: ocupado(), if ocupado() { "Apagando…" } else { "Apagar para sempre" } }
            }
        }
    }
}
