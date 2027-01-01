//! Estado do aplicativo: qual cofre está aberto, quando gravar e quando bloquear.
use crate::{
    busca::Pedido,
    cofre_tela::Aba,
    conferir::{self, Chegou, Trazido},
    guarda::{self, Atrasadas, Trava},
    lancar::Folha,
    servidor::{self, Escolha},
};
use cofre::{Conexao, Erro, Sessao};
use dioxus::prelude::*;
use futures_channel::mpsc::{unbounded, UnboundedReceiver};
use futures_util::{future::select, StreamExt};
use gloo_timers::future::TimeoutFuture;
use nucleo::sincronia::Passo;
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
};
use wasm_bindgen::prelude::Closure;

/// Espera depois da última mudança, para juntar várias numa gravação só.
const ESPERA_SALVAR: f64 = 1_500.0;
const ESPERA_REPETIR: f64 = 10_000.0;
/// De quanto em quanto tempo o app olha se outro aparelho mudou o cofre.
const ESPERA_SERVIDOR: f64 = 15_000.0;
const INATIVIDADE: f64 = 5.0 * 60_000.0;

pub struct Aberto {
    pub id: String,
    pub sessao: RefCell<Sessao>,
    /// Solta ao bloquear, mesmo que um envio ao servidor ainda esteja terminando.
    trava: Cell<Option<Trava>>,
}

#[derive(Clone)]
pub enum Tela {
    Carregando,
    Entrada,
    Aberto(Rc<Aberto>),
}

#[derive(Clone, PartialEq)]
pub enum Ligacao {
    /// Não há servidor neste endereço.
    Sem,
    /// `copia`: a pasta fora do Docker também está em dia.
    Certa {
        copia: bool,
    },
    Fora,
    /// O login que a Cloudflare pede antes do servidor venceu.
    Vencida,
    Recusou(String),
    Conflito(Escolha),
    /// O cofre já esteve no servidor e não está mais.
    Sumiu,
}

#[derive(Clone, Copy, PartialEq)]
pub struct App {
    pub tela: Signal<Tela>,
    /// Muda a cada alteração nos dados; quem lê refaz suas consultas.
    pub revisao: Signal<u32>,
    pub salvando: Signal<bool>,
    pub ligacao: Signal<Ligacao>,
    sincronizando: Signal<bool>,
    pub falha: Signal<Option<String>>,
    pub aviso: Signal<Option<String>>,
    /// Mês que todas as páginas mostram.
    pub mes: Signal<String>,
    pub busca: Signal<Pedido>,
    pub aba: Signal<Aba>,
    /// Conta bancária da página de extrato.
    pub conta: Signal<String>,
    /// Cartão da página de cartões. Vazio, o primeiro.
    pub cartao: Signal<String>,
    /// Aumenta a cada "voltar" do navegador com o cofre fechado.
    pub voltas: Signal<u32>,
    /// Folha aberta sobre a tela, para lançar ou editar.
    pub folha: Signal<Option<Folha>>,
    /// Última ação que ainda pode ser desfeita: um número só dela e o que dizer.
    pub volta: Signal<Option<(u32, String)>>,
    /// O que chegou pelo WhatsApp, já aberto. Só existe com o cofre aberto.
    pub caixa: Signal<Vec<Chegou>>,
    pub conferindo: Signal<bool>,
    /// O servidor diz que há uma ponte do WhatsApp. Sem ela, a página só confundiria.
    pub whatsapp: Signal<bool>,
    /// Arquivo da caixa de entrada que a pessoa mandou abrir na importação.
    pub trazido: Signal<Option<Trazido>>,
}

// Lidos pelos eventos do navegador, que chegam fora do Dioxus.
thread_local! {
    static PENDENTE: Cell<bool> = const { Cell::new(false) };
    static USO: Cell<f64> = const { Cell::new(0.0) };
    static MUDANCA: Cell<f64> = const { Cell::new(0.0) };
}

pub fn usar_app() -> App {
    use_context()
}

/// Data local, "AAAA-MM-DD", de hoje ou de alguns dias atrás.
pub fn dia(atras: i32) -> String {
    let d = js_sys::Date::new_0();
    let d = js_sys::Date::new_with_year_month_day(d.get_full_year(), d.get_month() as i32, d.get_date() as i32 - atras);
    format!("{:04}-{:02}-{:02}", d.get_full_year(), d.get_month() + 1, d.get_date())
}

pub fn mes_atual() -> String {
    dia(0)[..7].into()
}

fn agora() -> f64 {
    js_sys::Date::now()
}

pub fn iniciar() -> App {
    let app = App {
        tela: use_signal(|| Tela::Carregando),
        revisao: use_signal(|| 0),
        salvando: use_signal(|| false),
        ligacao: use_signal(|| Ligacao::Sem),
        sincronizando: use_signal(|| false),
        falha: use_signal(|| None),
        aviso: use_signal(|| None),
        mes: use_signal(mes_atual),
        busca: use_signal(Pedido::default),
        aba: use_signal(|| Aba::Inicio),
        conta: use_signal(String::new),
        cartao: use_signal(String::new),
        voltas: use_signal(|| 0),
        folha: use_signal(|| None),
        volta: use_signal(|| None),
        caixa: use_signal(Vec::new),
        conferindo: use_signal(|| false),
        whatsapp: use_signal(|| false),
        trazido: use_signal(|| None),
    };
    use_context_provider(|| app);
    use_future(move || app.vigiar());
    app
}

/// Se a aba foi escondida ou voltou a aparecer, e a página de cada "voltar".
fn eventos() -> (UnboundedReceiver<bool>, UnboundedReceiver<usize>) {
    let (envia, recebe) = unbounded();
    let (volta, voltas) = unbounded();
    let c = Closure::new(move |e: String| {
        match e.as_str() {
            "uso" => USO.set(agora()),
            "sair" => return PENDENTE.get(),
            e if e.starts_with("voltar:") => drop(volta.unbounded_send(e[7..].parse().unwrap_or(0))),
            // Celulares podem congelar a aba escondida: grava sem esperar.
            e => drop(envia.unbounded_send(e == "oculta")),
        }
        false
    });
    guarda::observar(&c);
    c.forget(); // Vale enquanto a página existir.
    (recebe, voltas)
}

impl App {
    pub fn aberto(&self) -> Option<Rc<Aberto>> {
        match &*self.tela.peek() {
            Tela::Aberto(a) => Some(a.clone()),
            _ => None,
        }
    }

    pub fn ir(mut self, a: Aba) {
        if *self.aba.peek() == a {
            return guarda::ao_topo();
        }
        guarda::empilhar(a as u32);
        self.aba.set(a);
    }

    fn voltou(mut self, pagina: usize) {
        if self.aberto().is_some() {
            self.aba.set(Aba::TODAS.get(pagina).copied().unwrap_or(Aba::Inicio));
        } else {
            self.voltas += 1;
        }
    }

    /// Altera o cofre aberto e agenda a gravação.
    pub fn alterar<T>(mut self, f: impl FnOnce(&mut Sessao) -> Result<T, Erro>) -> Result<T, Erro> {
        let a = self.aberto().ok_or(Erro::Falha("O cofre está bloqueado.".into()))?;
        let r = f(&mut a.sessao.borrow_mut())?;
        self.mudou(&a);
        Ok(r)
    }

    /// Altera e oferece "Desfazer".
    pub fn registrar<T>(mut self, texto: String, f: impl FnOnce(&Conexao) -> Result<T, Erro>) -> Result<T, Erro> {
        let r = self.alterar(|s| s.alterar_com_volta(f))?;
        self.volta.set(Some((*self.revisao.peek(), texto)));
        Ok(r)
    }

    pub fn desfazer(mut self) {
        self.volta.set(None);
        let texto = match self.alterar(|s| s.desfazer()) {
            Ok(true) => return,
            Ok(false) => "Não dá mais para desfazer: o cofre já mudou depois disso.".to_string(),
            Err(e) => format!("Não foi possível desfazer: {e}"),
        };
        self.aviso.set(Some(texto));
    }

    /// Consulta o cofre aberto; quem chama é refeito quando os dados mudam.
    pub fn consultar<T>(&self, f: impl FnOnce(&Conexao) -> Result<T, Erro>) -> Result<T, Erro> {
        self.revisao.read();
        let a = self.aberto().ok_or(Erro::Falha("O cofre está bloqueado.".into()))?;
        let s = a.sessao.borrow();
        f(s.banco().conexao())
    }

    pub fn nome_do_cofre(&self) -> String {
        self.aberto().map(|a| a.sessao.borrow().nome().to_string()).unwrap_or_default()
    }

    fn mudou(&mut self, a: &Aberto) {
        PENDENTE.set(a.sessao.borrow().pendente());
        MUDANCA.set(agora());
        *self.revisao.write() += 1;
    }

    /// Publica o cofre na tela. Se há algo novo nele, grava antes: criar, importar e recuperar
    /// só dão certo quando o arquivo já está guardado.
    pub async fn entrar(mut self, id: String, sessao: Sessao, trava: Trava) -> Result<(), Erro> {
        let a = Rc::new(Aberto {
            id,
            sessao: RefCell::new(sessao),
            trava: Cell::new(Some(trava)),
        });
        if a.sessao.borrow().pendente() {
            self.gravar(&a).await?;
            guarda::manter();
        }
        USO.set(agora());
        self.mes.set(mes_atual());
        self.falha.set(None);
        self.aviso.set(None);
        self.aba.set(Aba::Inicio);
        guarda::zerar_pilha();
        self.tela.set(Tela::Aberto(a));
        self.sincronizar_depois();
        Ok(())
    }

    /// Grava até não sobrar nada pendente.
    pub async fn salvar(mut self) -> bool {
        let Some(a) = self.aberto() else { return true };
        let mut certo = true;
        let _vez = self.esperar_vez().await;
        while certo && a.sessao.borrow().pendente() {
            match self.gravar(&a).await {
                Ok(()) => self.falha.set(None),
                Err(e) => {
                    self.falha.set(Some(e.to_string()));
                    certo = false;
                }
            }
        }
        PENDENTE.set(a.sessao.borrow().pendente());
        if certo {
            self.sincronizar_depois();
        }
        certo
    }

    async fn gravar(&self, a: &Aberto) -> Result<(), Erro> {
        let p = a.sessao.borrow_mut().preparar(&guarda::agora_iso(), &guarda::aparelho())?;
        guarda::gravar(&a.id, &p).await?;
        a.sessao.borrow_mut().confirmar(p);
        // A mudança já está salva; se isto falhar, a próxima gravação tenta de novo.
        let falta = a.sessao.borrow().falta_reproteger();
        if falta {
            let com_servidor = *self.ligacao.peek() != Ligacao::Sem;
            if com_servidor {
                guarda::marcar_atrasadas(Atrasadas::NoServidor, &a.id, true);
            }
            if guarda::reproteger(&a.id, &a.sessao).await.is_ok() && !com_servidor {
                a.sessao.borrow_mut().reprotegido();
            }
        }
        Ok(())
    }

    /// Sem segurar quem chamou: o cofre já está salvo neste aparelho.
    fn sincronizar_depois(&self) {
        if let (Some(a), true) = (self.aberto(), *self.ligacao.peek() != Ligacao::Sem) {
            dioxus::core::spawn_forever(self.sincronizar_este(a));
        }
    }

    /// Deixa o aparelho e o servidor iguais, ou descobre por que não dá.
    pub async fn sincronizar(self) {
        if let Some(a) = self.aberto() {
            self.sincronizar_este(a).await;
        }
    }

    /// O envio termina mesmo que a pessoa bloqueie o cofre no meio.
    async fn sincronizar_este(mut self, a: Rc<Aberto>) {
        if *self.ligacao.peek() == Ligacao::Sem {
            return;
        }
        while *self.sincronizando.peek() {
            TimeoutFuture::new(30).await;
        }
        let _vez = Vez::pegar(self.sincronizando);
        let nova = match self.acertar(&a).await {
            Ok(l) => l,
            Err(e) if servidor::fora(&e) => Ligacao::Fora,
            Err(e) if servidor::vencida(&e) => Ligacao::Vencida,
            Err(e) => Ligacao::Recusou(e.to_string()),
        };
        if self.e_este(&a) && *self.ligacao.peek() != nova {
            self.ligacao.set(nova);
        }
    }

    pub fn e_este(&self, a: &Rc<Aberto>) -> bool {
        self.aberto().is_some_and(|b| Rc::ptr_eq(a, &b))
    }

    async fn acertar(&mut self, a: &Rc<Aberto>) -> Result<Ligacao, Erro> {
        // Quase sempre só este aparelho mudou: manda direto, sem perguntar antes.
        let mut direto = matches!(*self.ligacao.peek(), Ligacao::Certa { .. });
        for _ in 0..4 {
            let aqui = guarda::versoes(&a.id).await?;
            let base = guarda::base(&a.id);
            let ultima = aqui
                .first()
                .ok_or(Erro::Falha("Nenhuma versão deste cofre foi encontrada.".into()))?
                .clone();
            let (passo, la, mut copia) = if std::mem::take(&mut direto) && base.as_ref().is_some_and(|b| *b != ultima.nome) {
                (Passo::Enviar, vec![], true)
            } else {
                let (la, copia) = servidor::versoes(&a.id).await?;
                (servidor::decidir(&aqui, &a.id, &la), la, copia)
            };
            match passo {
                Passo::Igual => guarda::marcar_base(&a.id, Some(&ultima.nome)),
                Passo::Enviar => {
                    let b = guarda::ler_versao(&a.id, &ultima).await?;
                    // Na primeira vez sem anotação, a base é a última que os dois têm.
                    let base = base.or_else(|| la.first().cloned()).unwrap_or_default();
                    match servidor::enviar(&a.id, &ultima.nome, &base, &b).await? {
                        Some(c) => copia = c,
                        None => continue,
                    }
                    guarda::marcar_base(&a.id, Some(&ultima.nome));
                }
                Passo::Trazer(v) => {
                    // Não troca os dados debaixo de quem está no meio de alguma coisa; fica para a próxima vez.
                    let no_meio = || a.sessao.borrow().pendente() || guarda::ocupada() || *self.aba.peek() == Aba::Importar;
                    if no_meio() {
                        return Ok(Ligacao::Certa { copia });
                    }
                    let nova = servidor::ler(&a.id, &v).await?;
                    let _vez = self.esperar_vez().await;
                    if no_meio() || !self.e_este(a) {
                        return Ok(Ligacao::Certa { copia });
                    }
                    guarda::receber(&a.id, &v, &nova).await?;
                    if !self.adotar(a, &nova) {
                        return Ok(Ligacao::Certa { copia });
                    }
                }
                Passo::Conflito(v) => {
                    if let Ligacao::Conflito(c) = &*self.ligacao.peek() {
                        if c.versao.nome == v {
                            return Ok(Ligacao::Conflito(c.clone()));
                        }
                    }
                    let b = servidor::ler(&a.id, &v).await?;
                    let v = nucleo::versoes::Versao::ler(&v).ok_or(Erro::Falha("O servidor devolveu uma versão inválida.".into()))?;
                    return Ok(Ligacao::Conflito(servidor::escolha(v, &a.sessao.borrow(), ultima.ms as f64, &b)));
                }
                Passo::Sumiu => return Ok(Ligacao::Sumiu),
            }
            if guarda::atrasadas(Atrasadas::NoServidor, &a.id) {
                servidor::reproteger(&a.id, &a.sessao).await?;
                guarda::marcar_atrasadas(Atrasadas::NoServidor, &a.id, false);
                a.sessao.borrow_mut().reprotegido();
            }
            if guarda::atrasadas(Atrasadas::Aqui, &a.id) {
                let la = if la.is_empty() { servidor::versoes(&a.id).await?.0 } else { la };
                guarda::acompanhar_segredo(&a.id, &a.sessao, &la).await?;
                guarda::marcar_atrasadas(Atrasadas::Aqui, &a.id, false);
            }
            if self.e_este(a) {
                conferir::buscar(*self, a.clone());
            }
            return Ok(Ligacao::Certa { copia });
        }
        Err(Erro::Falha("O servidor está recebendo mudanças de outro aparelho.".into()))
    }

    /// Mostra a versão que veio do servidor, já gravada aqui. Se a chave mudou lá, bloqueia e pede a senha de novo.
    fn adotar(&mut self, a: &Rc<Aberto>, bytes: &[u8]) -> bool {
        let r = a.sessao.borrow_mut().atualizar(bytes);
        if let Err(e) = r {
            PENDENTE.set(false);
            self.sair();
            self.aviso.set(Some(if e == Erro::SegredoIncorreto {
                "A frase deste cofre foi trocada em outro aparelho. Abra de novo com a senha.".into()
            } else {
                e.to_string()
            }));
            return false;
        }
        self.volta.set(None);
        self.mudou(a);
        true
    }

    /// Fica a versão do servidor; a deste aparelho passa a ser uma das guardadas.
    pub async fn usar_do_servidor(mut self, c: Escolha) {
        let Some(a) = self.aberto() else { return };
        if !self.salvar().await {
            return;
        }
        let r = async {
            let nova = servidor::ler(&a.id, &c.versao.nome).await?;
            let _vez = self.esperar_vez().await;
            guarda::ceder(&a.id, &c.versao, &nova).await?;
            self.adotar(&a, &nova);
            Ok::<_, Erro>(())
        }
        .await;
        self.resolvido(r).await;
    }

    /// Ficam os dados deste aparelho, em uma versão nova; a do servidor continua guardada lá.
    pub async fn usar_deste_aparelho(mut self, c: Escolha) {
        let Some(a) = self.aberto() else { return };
        let r = async {
            let outra = servidor::ler(&a.id, &c.versao.nome).await?;
            a.sessao.borrow_mut().passar_a_frente(&outra)?;
            guarda::marcar_atrasadas(Atrasadas::Aqui, &a.id, true); // A senha pode ter mudado lá.
            self.mudou(&a);
            if self.salvar().await {
                guarda::marcar_base(&a.id, Some(&c.versao.nome));
            }
            Ok::<_, Erro>(())
        }
        .await;
        self.resolvido(r).await;
    }

    async fn resolvido(mut self, r: Result<(), Erro>) {
        match r {
            // Se o servidor mudou enquanto isso, a pergunta volta com a versão nova.
            Ok(()) => self.sincronizar().await,
            Err(e) => self.aviso.set(Some(e.to_string())),
        }
    }

    pub async fn devolver_ao_servidor(self) {
        if let Some(a) = self.aberto() {
            guarda::marcar_base(&a.id, None);
            self.sincronizar().await;
        }
    }

    /// Senha e frase só mudam com o servidor à mão: as versões de lá precisam mudar junto.
    pub async fn exigir_servidor(self) -> Result<(), Erro> {
        self.sincronizar().await;
        match &*self.ligacao.peek() {
            Ligacao::Sem | Ligacao::Certa { .. } => Ok(()),
            Ligacao::Vencida => Err(Erro::Falha(
                "Sua entrada pela internet venceu. Feche esta janela e entre de novo antes de continuar.".into(),
            )),
            Ligacao::Fora | Ligacao::Recusou(_) => Err(Erro::Falha(
                "Sem conexão com o servidor. Tente quando ela voltar, para as versões guardadas lá também mudarem.".into(),
            )),
            _ => Err(Erro::Falha("Antes, feche esta janela e resolva o aviso sobre o servidor.".into())),
        }
    }

    /// Tira o cofre do servidor e deste aparelho.
    pub async fn apagar_de_tudo(&self, id: &str) -> Result<(), Erro> {
        if *self.ligacao.peek() != Ligacao::Sem {
            servidor::apagar(id).await?;
        }
        guarda::apagar_cofre(id).await
    }

    /// Grava e troca para a versão nova do app, que já foi baixada. A página recarrega e pede a senha.
    pub async fn atualizar_app(self) {
        if self.salvar().await {
            guarda::trocar_versao();
        }
    }

    /// Só bloqueia depois de gravar; se a gravação falhar, o cofre continua aberto com o aviso.
    pub async fn bloquear(mut self) {
        if self.salvar().await {
            self.sair();
        }
    }

    fn sair(&mut self) {
        if let Some(a) = self.aberto() {
            a.trava.take();
        }
        self.aviso.set(None);
        self.falha.set(None);
        self.folha.set(None);
        self.busca.set(Pedido::default());
        self.conta.set(String::new());
        self.cartao.set(String::new());
        self.volta.set(None);
        self.caixa.set(vec![]);
        self.trazido.set(None);
        self.tela.set(Tela::Entrada); // A entrada zera o histórico.
    }

    /// Apaga o cofre aberto e volta para a entrada.
    pub async fn apagar(mut self) -> Result<(), Erro> {
        let Some(a) = self.aberto() else { return Ok(()) };
        // Nenhuma gravação pode correr junto: ela traria o cofre de volta.
        while *self.sincronizando.peek() {
            TimeoutFuture::new(30).await;
        }
        let _servidor = Vez::pegar(self.sincronizando);
        let _vez = self.esperar_vez().await;
        if let Err(e) = self.apagar_de_tudo(&a.id).await {
            // Parte pode já ter sido apagada: grava de novo o que está aberto.
            a.sessao.borrow_mut().marcar();
            self.mudou(&a);
            return Err(e);
        }
        PENDENTE.set(false);
        self.sair();
        Ok(())
    }

    async fn esperar_vez(&self) -> Vez {
        while *self.salvando.peek() {
            TimeoutFuture::new(30).await;
        }
        Vez::pegar(self.salvando)
    }

    async fn vigiar(self) {
        let (mut eventos, mut voltas) = eventos();
        // À parte, para o "voltar" não esperar uma gravação.
        spawn(async move {
            while let Some(pagina) = voltas.next().await {
                self.voltou(pagina);
            }
        });
        let (mut repetir_em, mut conferir_em, mut a_vista) = (0.0, 0.0, true);
        loop {
            let oculta = match select(eventos.next(), TimeoutFuture::new(1_000)).await {
                futures_util::future::Either::Left((e, _)) => {
                    a_vista = e == Some(false);
                    if a_vista {
                        conferir_em = 0.0; // Pode ter mudado em outro aparelho enquanto estava escondida.
                    }
                    !a_vista
                }
                _ => false,
            };
            if self.aberto().is_none() {
                continue;
            }
            let t = agora();
            if t - USO.get() > INATIVIDADE && (t >= repetir_em || oculta) {
                self.bloquear().await;
                repetir_em = agora() + ESPERA_REPETIR;
            } else if PENDENTE.get() && (oculta || (t - MUDANCA.get() >= ESPERA_SALVAR && t >= repetir_em)) && !self.salvar().await {
                repetir_em = agora() + ESPERA_REPETIR;
            } else if a_vista && t >= conferir_em {
                conferir_em = t + ESPERA_SERVIDOR;
                if !*self.sincronizando.peek() {
                    self.sincronizar_depois();
                }
            }
        }
    }
}

/// Marca "salvando" e desmarca ao sair, inclusive se a tela que pediu for fechada no meio.
struct Vez(Signal<bool>);
impl Vez {
    fn pegar(mut s: Signal<bool>) -> Self {
        s.set(true);
        Self(s)
    }
}
impl Drop for Vez {
    fn drop(&mut self) {
        self.0.set(false);
    }
}
