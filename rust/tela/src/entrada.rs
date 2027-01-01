//! Antes de abrir: primeiro acesso, senha, recuperação, arquivo e criação do cofre.
use crate::{
    app::{usar_app, Ligacao},
    guarda::{self, Como, Resumo},
    pecas::*,
    seguranca::{ApagarCofre, Palavras},
    servidor,
};
use cofre::{Erro, Sessao};
use dioxus::prelude::*;
use std::{cell::RefCell, rc::Rc};

#[derive(Clone)]
enum Origem {
    Guardado(Resumo),
    Arquivo(String, Rc<Vec<u8>>),
}

#[derive(Clone)]
enum Passo {
    Inicio,
    Escolher,
    Senha(Origem),
    Recuperar(Origem),
    Criar,
    /// O cofre já existe na memória, mas só é gravado depois que a pessoa guarda a frase.
    Frase(Rc<RefCell<Option<Sessao>>>, Rc<String>),
}

#[component]
pub fn Entrada() -> Element {
    let mut app = usar_app();
    let mut cofres = use_signal(Vec::<Resumo>::new);
    let mut passo = use_signal(|| None::<Passo>);
    // Os passos por onde a pessoa veio, um para cada entrada no histórico.
    let mut antes = use_signal(Vec::<Passo>::new);
    let mut erro = use_signal(|| None::<String>);

    let carregar = move || async move {
        antes.set(vec![]);
        guarda::zerar_pilha();
        if !guarda::disponivel() {
            erro.set(Some(
                "Este navegador não consegue guardar o cofre. Use uma versão atual do Chrome, Edge, Firefox ou Safari, em endereço seguro.".into(),
            ));
            passo.set(Some(Passo::Inicio));
            return;
        }
        let (ligacao, la, whatsapp) = servidor::cofres().await;
        app.whatsapp.set(whatsapp);
        // Um "não achei" passageiro não pode desligar um servidor que já respondeu.
        app.ligacao.set(ligacao);
        match guarda::cofres().await {
            Ok(l) => cofres.set(servidor::juntar(l, la)),
            Err(e) => erro.set(Some(e.to_string())),
        }
        passo.set(Some(
            cofres.peek().first().map_or(Passo::Inicio, |c| Passo::Senha(Origem::Guardado(c.clone()))),
        ));
    };
    use_future(carregar);

    let mut avancar = move |p: Passo| {
        antes.write().extend(passo.peek().clone());
        guarda::empilhar(0);
        passo.set(Some(p));
    };
    let voltar = move |_| guarda::voltar();
    let ja = use_hook(|| *app.voltas.peek());
    use_effect(move || {
        if (app.voltas)() == ja {
            return;
        }
        if let Some(p) = antes.write().pop() {
            erro.set(None);
            passo.set(Some(p));
        }
    });
    let ao_ler = move |r: Result<(String, Vec<u8>), String>| match r {
        Ok((nome, bytes)) => {
            erro.set(None);
            avancar(Passo::Senha(Origem::Arquivo(nome, Rc::new(bytes))));
        }
        Err(e) => erro.set(Some(e)),
    };
    let Some(atual) = passo() else {
        return rsx! { p { class: "carregando", role: "status", "Carregando…" } };
    };

    // Nestas telas, com os campos vazios, uma versão nova do app pode entrar sem atrapalhar ninguém (index.html).
    let parado = antes.read().is_empty() && matches!(atual, Passo::Inicio | Passo::Senha(Origem::Guardado(_)));
    rsx! {
        main { class: "app entrada", "data-parado": if parado { "" },
            Topo {}
            if let Some(e) = erro() { p { class: "erro caixa", role: "alert", "{e}" } }
            if let Some(a) = (app.aviso)() { p { class: "caixa", role: "status", "{a}" } }
            if (app.ligacao)() == Ligacao::Fora { p { class: "ligacao", role: "status", "Sem conexão com o servidor. Dá para abrir os cofres guardados neste aparelho." } }
            if (app.ligacao)() == Ligacao::Vencida { servidor::EntradaVencida {} }
            match atual {
                Passo::Inicio => rsx! {
                    section { class: "cartao",
                        h2 { "Suas finanças, só com você" }
                        p { class: "nota", if (app.ligacao)() == Ligacao::Sem { "Os dados ficam cifrados neste aparelho. Só a sua senha abre." } else { "Os dados ficam cifrados neste aparelho e no seu servidor. Só a sua senha abre." } }
                        button { class: "salvar", onclick: move |_| avancar(Passo::Criar), "Criar meu cofre" }
                        EscolherArquivo { ao_ler }
                    }
                },
                Passo::Escolher => rsx! {
                    section { class: "cartao",
                        h2 { "Escolha o cofre" }
                        for c in cofres() {
                            button { key: "{c.id}", class: "opcao cofre", onclick: { let c = c.clone(); move |_| avancar(Passo::Senha(Origem::Guardado(c.clone()))) },
                                strong { "{c.nome}" } small { "salvo em {guarda::data(c.salvo_ms)}" }
                            }
                        }
                        button { class: "opcao", onclick: voltar, "Voltar" }
                    }
                },
                Passo::Senha(origem) => {
                    let chave = match &origem { Origem::Guardado(c) => c.id.clone(), Origem::Arquivo(n, _) => n.clone() };
                    let guardado = matches!(origem, Origem::Guardado(_));
                    let de = origem.clone();
                    rsx! {
                        ComSenha { key: "{chave}", origem: Def(origem) }
                        nav { class: "outras", "aria-label": "Outras opções",
                            button { class: "opcao", onclick: move |_| avancar(Passo::Recuperar(de.clone())), "Esqueci a senha" }
                            if guardado {
                                if cofres.read().len() > 1 { button { class: "opcao", onclick: move |_| avancar(Passo::Escolher), "Trocar de cofre" } }
                                button { class: "opcao", onclick: move |_| avancar(Passo::Criar), "Criar outro cofre" }
                                EscolherArquivo { ao_ler }
                            } else {
                                button { class: "opcao", onclick: voltar, "Voltar" }
                            }
                        }
                    }
                }
                Passo::Recuperar(origem) => {
                    let guardado = match &origem { Origem::Guardado(c) => Some(c.clone()), Origem::Arquivo(..) => None };
                    rsx! {
                        Recuperar { origem: Def(origem) }
                        nav { class: "outras", button { class: "opcao", onclick: voltar, "Voltar" } }
                        // Sem senha nem frase, só resta tirar o cofre do aparelho.
                        if let Some(c) = guardado { ApagarCofre { id: c.id, nome: c.nome, ao_apagar: move |_| { spawn(carregar()); } } }
                    }
                }
                Passo::Criar => rsx! {
                    Criar { ao_criar: move |(s, f): (Sessao, String)| passo.set(Some(Passo::Frase(Rc::new(RefCell::new(Some(s))), Rc::new(f)))) }
                    nav { class: "outras", button { class: "opcao", onclick: voltar, "Voltar" } }
                },
                Passo::Frase(sessao, frase) => rsx! { Frase { sessao: Def(sessao), frase: frase.to_string() } },
            }
        }
    }
}

async fn abrir(app: crate::app::App, origem: Origem, como: Como) -> Result<(), Erro> {
    let mut app = app;
    match origem {
        Origem::Guardado(c) => {
            let trava = guarda::travar(&c.id).await?;
            if *app.ligacao.peek() != Ligacao::Sem {
                servidor::antes_de_abrir(&c.id).await?;
            }
            let (s, voltou) = guarda::abrir(&c.id, |b| como.aplicar(b)).await?;
            app.entrar(c.id, s, trava).await?;

            if voltou {
                app.aviso.set(Some(
                    "A última versão do cofre estava danificada. Abrimos a anterior e salvamos uma nova cópia.".into(),
                ));
            }
        }
        Origem::Arquivo(_, bytes) => {
            let mut s = como.aplicar(&bytes)?;
            s.marcar();
            let id = cofre::novo_id()?;
            let trava = guarda::travar(&id).await?;
            app.entrar(id, s, trava).await?;
        }
    }
    Ok(())
}

#[component]
fn ComSenha(origem: Def<Origem>) -> Element {
    let app = usar_app();
    let senha = use_signal(String::new);
    let mut erro = use_signal(|| None::<String>);
    let mut ocupado = use_signal(|| false);
    let (titulo, detalhe) = match &origem.0 {
        Origem::Guardado(c) => (format!("Cofre de {}", c.nome), format!("Salvo em {}", guarda::data(c.salvo_ms))),
        Origem::Arquivo(n, _) => ("Abrir arquivo".into(), n.clone()),
    };
    let enviar = move |ev: FormEvent| {
        ev.prevent_default();
        let origem = origem.0.clone();
        async move {
            if ocupado() {
                return;
            }
            if senha.read().is_empty() {
                erro.set(Some("Digite a senha.".into()));
                return;
            }
            ocupado.set(true);
            erro.set(None);
            respirar().await;
            let digitada = senha.peek().clone();
            if let Err(e) = abrir(app, origem, Como::Senha(digitada)).await {
                erro.set(Some(if e == Erro::SegredoIncorreto {
                    "Senha incorreta.".into()
                } else {
                    e.to_string()
                }));
                ocupado.set(false);
            }
        }
    };
    rsx! {
        form { class: "cartao", onsubmit: enviar, novalidate: true,
            h2 { "{titulo}" }
            p { class: "nota", "{detalhe}" }
            Campo { id: "senha", rotulo: "Senha", valor: senha, tipo: "password", completar: "current-password", foco: true, erro: erro() }
            Enviar { ocupado: ocupado(), texto: "Abrir", durante: "Abrindo…" }
        }
    }
}

#[component]
fn Recuperar(origem: Def<Origem>) -> Element {
    let app = usar_app();
    let mut frase = use_signal(String::new);
    let (senha, repetida) = (use_signal(String::new), use_signal(String::new));
    let mut tentou = use_signal(|| false);
    let mut erro = use_signal(|| None::<String>);
    let mut ocupado = use_signal(|| false);
    let frase_ruim = tentou() && !cofre::frase::valida(&frase.read());
    let enviar = move |ev: FormEvent| {
        ev.prevent_default();
        let origem = origem.0.clone();
        async move {
            tentou.set(true);
            let ok = cofre::frase::valida(&frase.peek()) && nucleo::senha::valida(&senha.peek()) && *senha.peek() == *repetida.peek();
            if ocupado() || !ok {
                return;
            }
            ocupado.set(true);
            erro.set(None);
            respirar().await;
            let como = Como::Recuperar {
                frase: frase.peek().clone(),
                nova: senha.peek().clone(),
            };
            if let Err(e) = abrir(app, origem, como).await {
                erro.set(Some(if e == Erro::SegredoIncorreto {
                    "Esta frase não é deste cofre.".into()
                } else {
                    e.to_string()
                }));
                ocupado.set(false);
            }
        }
    };
    rsx! {
        form { class: "cartao", onsubmit: enviar, novalidate: true,
            h2 { "Recuperar com a frase" }
            div { class: "campo",
                label { r#for: "frase", "As 12 palavras, na ordem" }
                textarea { id: "frase", rows: "3", autocomplete: "off", autocapitalize: "none", spellcheck: "false", value: "{frase}",
                    "aria-invalid": frase_ruim, "aria-describedby": "frase-erro", onmounted: focar, oninput: move |ev| frase.set(ev.value()) }
                p { id: "frase-erro", class: "erro", if frase_ruim { "Confira as 12 palavras: alguma está faltando, trocada ou fora de ordem." } }
            }
            SenhaNova { senha, repetida, tentou: tentou(), rotulo: "Nova senha" }
            p { class: "erro", role: "alert", {erro().unwrap_or_default()} }
            Enviar { ocupado: ocupado(), texto: "Trocar senha e abrir", durante: "Recuperando…" }
        }
    }
}

#[component]
fn Criar(ao_criar: EventHandler<(Sessao, String)>) -> Element {
    let nome = use_signal(String::new);
    let (senha, repetida) = (use_signal(String::new), use_signal(String::new));
    let mut tentou = use_signal(|| false);
    let mut erro = use_signal(|| None::<String>);
    let mut ocupado = use_signal(|| false);
    let sem_nome = tentou() && nome.read().trim().is_empty();
    let enviar = move |ev: FormEvent| {
        // Fora do trecho assíncrono: depois dele, o navegador já teria recarregado a página.
        ev.prevent_default();
        async move {
            tentou.set(true);
            if ocupado() || nome.peek().trim().is_empty() || !nucleo::senha::valida(&senha.peek()) || *senha.peek() != *repetida.peek() {
                return;
            }
            ocupado.set(true);
            respirar().await;
            let r = Sessao::criar(nome.peek().trim(), &senha.peek());
            match r {
                Ok(r) => ao_criar.call(r),
                Err(e) => {
                    erro.set(Some(e.to_string()));
                    ocupado.set(false);
                }
            }
        }
    };
    rsx! {
        form { class: "cartao", onsubmit: enviar, novalidate: true,
            h2 { "Criar cofre" }
            Campo { id: "nome", rotulo: "Seu nome", valor: nome, completar: "name", foco: true, erro: sem_nome.then(|| "Informe um nome.".to_string()) }
            SenhaNova { senha, repetida, tentou: tentou(), rotulo: "Senha do cofre" }
            p { class: "erro", role: "alert", {erro().unwrap_or_default()} }
            Enviar { ocupado: ocupado(), texto: "Continuar", durante: "Criando…" }
        }
    }
}

#[component]
fn Frase(sessao: Def<Rc<RefCell<Option<Sessao>>>>, frase: String) -> Element {
    let app = usar_app();
    let mut guardei = use_signal(|| false);
    let mut erro = use_signal(|| None::<String>);
    let mut ocupado = use_signal(|| false);
    let entrar = move |_| {
        let sessao = sessao.0.clone();
        async move {
            if ocupado() {
                return;
            }
            if !guardei() {
                erro.set(Some("Marque que você guardou a frase para continuar.".into()));
                return;
            }
            let Some(s) = sessao.borrow_mut().take() else {
                erro.set(Some(
                    "O cofre não pôde ser salvo. Volte ao início e crie de novo; nada foi perdido.".into(),
                ));
                return;
            };
            ocupado.set(true);
            let r = async {
                let id = cofre::novo_id()?;
                let trava = guarda::travar(&id).await?;
                app.entrar(id, s, trava).await
            };
            if let Err(e) = r.await {
                erro.set(Some(format!("{e} Recarregue a página e crie o cofre de novo.")));
                ocupado.set(false);
            }
        }
    };
    rsx! {
        section { class: "cartao",
            h2 { "Guarde sua frase de recuperação" }
            p { "Se você esquecer a senha, estas 12 palavras são o único jeito de abrir o cofre. Ninguém mais consegue recuperá-lo." }
            Palavras { frase }
            label { class: "marcar", input { r#type: "checkbox", checked: guardei(), onchange: move |ev| { guardei.set(ev.checked()); erro.set(None); } } "Guardei a frase em lugar seguro" }
            p { class: "erro", role: "alert", {erro().unwrap_or_default()} }
            button { class: "salvar", disabled: ocupado(), onclick: entrar, if ocupado() { "Salvando…" } else { "Entrar" } }
        }
    }
}
