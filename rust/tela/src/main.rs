//! BoongoMoney em Rust: telas em Dioxus sobre o cofre cifrado.
mod app;
mod busca;
mod cartoes;
mod cofre_tela;
mod comprar;
mod conferir;
mod contas;
mod entrada;
mod fechamento;
mod grafico;
mod guarda;
mod importar;
mod lancamentos;
mod lancar;
mod menu;
mod metas;
mod patrimonio;
mod pecas;
mod planejamento;
mod seguranca;
mod servidor;

use app::Tela;
use dioxus::prelude::*;

fn main() {
    dioxus::launch(Raiz);
}

#[component]
fn Raiz() -> Element {
    let mut app = app::iniciar();
    use_future(move || async move {
        app.tela.set(Tela::Entrada);
    });
    let tela = app.tela.read().clone();
    rsx! {
        match tela {
            Tela::Carregando => rsx! { p { class: "carregando", role: "status", "Carregando…" } },
            Tela::Entrada => rsx! { entrada::Entrada {} },
            Tela::Aberto(_) => rsx! { cofre_tela::Principal {} },
        }
    }
}
