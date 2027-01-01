//! Cofres guardados neste navegador: uma pasta por cofre, um arquivo cifrado por versão.
use crate::servidor;
use cofre::{bgm, entrada::Chaves, Erro, Pacote, Segredo, Sessao};
use js_sys::{Array, Function, Uint8Array};
use nucleo::{
    arquivo::Formato,
    versoes::{dispensaveis, ordenar, Versao},
};
use std::cell::RefCell;
use wasm_bindgen::prelude::*;

#[wasm_bindgen(module = "/src/navegador.js")]
extern "C" {
    #[wasm_bindgen(catch)]
    async fn listar(caminho: &str, tipo: &str) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(catch)]
    async fn ler(caminho: &str, nome: &str, limite: f64) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(catch, js_name = gravar)]
    async fn gravar_arquivo(caminho: &str, nome: &str, bytes: Uint8Array) -> Result<(), JsValue>;
    #[wasm_bindgen(catch)]
    async fn apagar(caminho: &str, nome: &str, tudo: bool) -> Result<(), JsValue>;
    #[wasm_bindgen(catch, js_name = travar)]
    async fn travar_js(nome: &str) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(js_name = baixar)]
    fn baixar_js(nome: &str, bytes: Uint8Array);
    #[wasm_bindgen(catch)]
    async fn copiar(texto: &str) -> Result<(), JsValue>;
    #[wasm_bindgen(catch, js_name = ler_documento)]
    async fn ler_documento_js(bytes: Uint8Array, senha: Option<&str>) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(js_name = pedir)]
    async fn pedir_js(metodo: &str, caminho: &str, corpo: Option<Uint8Array>, espera: f64) -> JsValue;
    #[wasm_bindgen(catch, js_name = criar_par)]
    async fn criar_par_js() -> Result<JsValue, JsValue>;
    #[wasm_bindgen(js_name = abrir_item)]
    async fn abrir_item_js(publica: Uint8Array, privada: Uint8Array, cofre: &str, item: &str, bytes: Uint8Array) -> JsValue;
    pub fn ocupada() -> bool;
    pub fn versao_nova() -> bool;
    pub fn trocar_versao();
    pub fn entrar_de_novo();
    pub fn instalacao() -> String;
    #[wasm_bindgen(catch)]
    pub async fn instalar() -> Result<(), JsValue>;
    fn lembrar(chave: &str, valor: Option<&str>) -> Option<String>;
    pub fn disponivel() -> bool;
    pub fn manter();
    #[wasm_bindgen(js_name = aoTopo)]
    pub fn ao_topo();
    /// Nova entrada no histórico; o número volta no aviso "voltar:<número>".
    pub fn empilhar(pagina: u32);
    pub fn voltar();
    #[wasm_bindgen(js_name = zerarPilha)]
    pub fn zerar_pilha();
    #[wasm_bindgen(js_name = usarTema)]
    pub fn usar_tema(tema: &str);
    pub fn mostrar(id: &str);
    pub fn esconder(id: &str);
    pub fn data(ms: f64) -> String;
    pub fn observar(aviso: &Closure<dyn FnMut(String) -> bool>);
}

const LIMITE: f64 = 513.0 * 1024.0 * 1024.0;
const LIMITE_CABECALHO: f64 = 1024.0 * 1024.0 + 8.0;

#[derive(Clone, PartialEq)]
pub struct Resumo {
    pub id: String,
    pub nome: String,
    pub salvo_ms: f64,
}

/// Reserva do cofre para esta aba. Soltar o valor libera para as outras.
pub struct Trava(Function);
impl Drop for Trava {
    fn drop(&mut self) {
        let _ = self.0.call0(&JsValue::NULL);
    }
}

fn falha(o_que: &str, e: JsValue) -> Erro {
    let nome = js_sys::Reflect::get(&e, &"name".into())
        .ok()
        .and_then(|n| n.as_string())
        .unwrap_or_default();
    Erro::Falha(if nome == "QuotaExceededError" {
        "Falta espaço neste aparelho para salvar o cofre.".into()
    } else {
        format!("{o_que} ({nome}).")
    })
}

async fn nomes(caminho: &str, tipo: &str) -> Result<Vec<String>, Erro> {
    let l = listar(caminho, tipo)
        .await
        .map_err(|e| falha("Não foi possível ler os cofres deste navegador", e))?;
    Ok(Array::from(&l).iter().filter_map(|n| n.as_string()).collect())
}

async fn ler_bytes(id: &str, nome: &str, limite: f64) -> Result<Vec<u8>, Erro> {
    let b = ler(id, nome, limite).await.map_err(|e| falha("Não foi possível ler o cofre", e))?;
    Ok(Uint8Array::from(b).to_vec())
}

/// Da mais nova para a mais antiga.
pub async fn versoes(id: &str) -> Result<Vec<Versao>, Erro> {
    let mut v: Vec<_> = nomes(id, "file").await?.iter().filter_map(|n| Versao::ler(n)).collect();
    ordenar(&mut v);
    Ok(v)
}

/// Um pedido ao servidor: a situação (0 é sem conexão, e 401, login da Cloudflare vencido) e o corpo da resposta.
pub async fn pedir(metodo: &str, caminho: &str, corpo: Option<&[u8]>, espera: f64) -> (u16, Vec<u8>) {
    let r = Array::from(&pedir_js(metodo, caminho, corpo.map(Uint8Array::from), espera).await);
    (r.get(0).as_f64().unwrap_or(0.0) as u16, Uint8Array::from(r.get(1)).to_vec())
}

/// Par de chaves da caixa de entrada.
pub async fn criar_par() -> Result<Chaves, Erro> {
    let par = criar_par_js().await.map_err(|e| falha("O navegador não conseguiu criar a chave", e))?;
    let par = Array::from(&par);
    Ok(Chaves {
        publica: Uint8Array::from(par.get(0)).to_vec(),
        privada: Uint8Array::from(par.get(1)).to_vec(),
    })
}

/// `None` se o item não foi fechado para esta chave ou foi alterado no caminho.
pub async fn abrir_item(k: &Chaves, cofre: &str, item: &str, bytes: &[u8]) -> Option<Vec<u8>> {
    let r = abrir_item_js(k.publica[..].into(), k.privada[..].into(), cofre, item, bytes.into()).await;
    (!r.is_null()).then(|| Uint8Array::from(r).to_vec())
}

/// Minutos em relação ao horário universal; Brasília é -180.
pub fn fuso() -> i64 {
    -js_sys::Date::new_0().get_timezone_offset() as i64
}

/// Última versão que este aparelho e o servidor tiveram em comum.
pub fn base(id: &str) -> Option<String> {
    lembrar(&format!("base:{id}"), None).filter(|b| !b.is_empty())
}

pub fn marcar_base(id: &str, versao: Option<&str>) {
    lembrar(&format!("base:{id}"), Some(versao.unwrap_or_default()));
}

/// Onde ainda há versões com a senha ou a frase antiga. Fica anotado para valer mesmo depois de fechar o app.
#[derive(Clone, Copy)]
pub enum Atrasadas {
    Aqui,
    NoServidor,
}

fn chave_atrasadas(onde: Atrasadas, id: &str) -> String {
    match onde {
        Atrasadas::Aqui => format!("segredo-aqui:{id}"),
        Atrasadas::NoServidor => format!("segredo-servidor:{id}"),
    }
}

pub fn atrasadas(onde: Atrasadas, id: &str) -> bool {
    lembrar(&chave_atrasadas(onde, id), None).as_deref() == Some("sim")
}

pub fn marcar_atrasadas(onde: Atrasadas, id: &str, sim: bool) {
    lembrar(&chave_atrasadas(onde, id), Some(if sim { "sim" } else { "" }));
}

pub fn por_ultimo(l: &mut Vec<Resumo>) {
    l.sort_by(|a, b| b.salvo_ms.total_cmp(&a.salvo_ms));
    if let Some(i) = lembrar("ultimo", None).and_then(|u| l.iter().position(|c| c.id == u)) {
        let u = l.remove(i);
        l.insert(0, u);
    }
}

/// Cofres guardados neste aparelho. Lê só o começo de cada arquivo.
pub async fn cofres() -> Result<Vec<Resumo>, Erro> {
    let mut r = vec![];
    for id in nomes("", "directory").await? {
        for v in versoes(&id).await? {
            let Ok(b) = ler_bytes(&id, &v.nome, LIMITE_CABECALHO).await else {
                continue;
            };
            if let Ok((cab, _)) = bgm::cabecalho(&b) {
                r.push(Resumo {
                    id,
                    nome: cab.profile_name,
                    salvo_ms: v.ms as f64,
                });
                break;
            }
        }
    }
    Ok(r)
}

pub async fn travar(id: &str) -> Result<Trava, Erro> {
    let t = travar_js(id).await.map_err(|e| falha("Não foi possível reservar o cofre", e))?;
    t.dyn_into::<Function>()
        .map(Trava)
        .map_err(|_| Erro::Falha("Este cofre já está aberto em outra aba. Bloqueie-o lá para abrir aqui.".into()))
}

/// Tenta da versão mais nova para a mais antiga, pulando só arquivos danificados.
/// O segundo valor diz se foi preciso voltar a uma versão anterior.
pub async fn abrir(id: &str, tentar: impl Fn(&[u8]) -> Result<Sessao, Erro>) -> Result<(Sessao, bool), Erro> {
    let lista = versoes(id).await?;
    let mais_nova = lista.first().map_or(0, |v| v.seq);
    let mut ultimo = Erro::Falha("Nenhuma versão deste cofre foi encontrada.".into());
    for (i, v) in lista.iter().enumerate() {
        let mut r = match ler_bytes(id, &v.nome, LIMITE).await {
            Ok(b) => tentar(&b),
            Err(e) => Err(e),
        };
        // Danificada aqui, a mesma versão pode estar inteira no servidor.
        if matches!(r, Err(Erro::Falha(_))) {
            if let Ok(b) = servidor::ler(id, &v.nome).await {
                r = tentar(&b);
                if r.is_ok() {
                    let _ = gravar_conferindo(id, &v.nome, &b).await;
                }
            }
        }
        match r {
            Ok(mut s) => {
                if i > 0 {
                    s.avancar(mais_nova);
                    s.marcar();
                }
                return Ok((s, i > 0));
            }
            // Senha errada não pode abrir em silêncio uma versão antiga.
            Err(e @ (Erro::SegredoIncorreto | Erro::VersaoNova)) => return Err(e),
            Err(e) => ultimo = e,
        }
    }
    Err(ultimo)
}

pub async fn ler_versao(id: &str, v: &Versao) -> Result<Vec<u8>, Erro> {
    ler_bytes(id, &v.nome, LIMITE).await
}

async fn receber_ao_lado(id: &str, versao: &str, bytes: &[u8]) -> Result<(), Erro> {
    if let Some(antes) = versoes(id).await?.first() {
        if ler_versao(id, antes).await.is_ok_and(|b| !bgm::mesmo_segredo(&b, bytes)) {
            marcar_atrasadas(Atrasadas::Aqui, id, true);
        }
    }
    gravar_conferindo(id, versao, bytes).await
}

/// Guarda uma versão que veio do servidor e passa a valer aqui.
pub async fn receber(id: &str, versao: &str, bytes: &[u8]) -> Result<(), Erro> {
    receber_ao_lado(id, versao, bytes).await?;
    marcar_base(id, Some(versao));
    podar(id).await;
    Ok(())
}

/// A pessoa escolheu a versão do servidor: ela entra na frente, e as daqui passam a ser anteriores.
pub async fn ceder(id: &str, versao: &Versao, bytes: &[u8]) -> Result<(), Erro> {
    receber_ao_lado(id, &versao.nome, bytes).await?;
    for v in versoes(id).await? {
        if v.seq >= versao.seq && v.nome != versao.nome {
            let atras = Versao::nova(versao.seq.saturating_sub(1), v.ms);
            gravar_conferindo(id, &atras.nome, &ler_versao(id, &v).await?).await?;
            apagar(id, &v.nome, false)
                .await
                .map_err(|e| falha("Não foi possível guardar a versão deste aparelho", e))?;
        }
    }
    marcar_base(id, Some(&versao.nome));
    podar(id).await;
    Ok(())
}

async fn podar(id: &str) {
    if let Ok(todas) = versoes(id).await {
        for nome in dispensaveis(&todas, fuso()) {
            // Sobrar um arquivo velho não é falha: a próxima gravação tenta de novo.
            let _ = apagar(id, &nome, false).await;
        }
    }
}

/// A senha ou a frase mudou em outro aparelho: as versões daqui não podem continuar abrindo com a antiga.
/// Se a chave também mudou, sai deste aparelho a que o servidor já tem.
pub async fn acompanhar_segredo(id: &str, sessao: &RefCell<Sessao>, no_servidor: &[String]) -> Result<(), Erro> {
    for v in versoes(id).await? {
        let b = ler_versao(id, &v).await?;
        let r = sessao.borrow().reenvelopar(&b);
        match r {
            Ok(Some(b)) => gravar_conferindo(id, &v.nome, &b).await?,
            Err(_) if no_servidor.contains(&v.nome) => {
                let _ = apagar(id, &v.nome, false).await;
            }
            _ => {}
        }
    }
    Ok(())
}

async fn gravar_conferindo(id: &str, nome: &str, bytes: &[u8]) -> Result<(), Erro> {
    gravar_arquivo(id, nome, Uint8Array::from(bytes))
        .await
        .map_err(|e| falha("Não foi possível salvar o cofre", e))?;
    if ler_bytes(id, nome, LIMITE).await? != bytes {
        return Err(Erro::Falha("O arquivo salvo não passou na conferência.".into()));
    }
    Ok(())
}

/// Depois de trocar a senha ou a frase, passa as versões guardadas para as novas.
/// Uma versão danificada fica como está: ela já não abria.
pub async fn reproteger(id: &str, sessao: &RefCell<Sessao>) -> Result<(), Erro> {
    for v in versoes(id).await? {
        let b = ler_versao(id, &v).await?;
        let r = sessao.borrow().reenvelopar(&b);
        if let Ok(Some(b)) = r {
            gravar_conferindo(id, &v.nome, &b).await?;
        }
    }
    Ok(())
}

/// Apaga o cofre e todas as suas versões deste navegador.
pub async fn apagar_cofre(id: &str) -> Result<(), Erro> {
    apagar("", id, true).await.map_err(|e| falha("Não foi possível apagar o cofre", e))?;
    marcar_base(id, None);
    marcar_atrasadas(Atrasadas::Aqui, id, false);
    marcar_atrasadas(Atrasadas::NoServidor, id, false);
    Ok(())
}

/// Grava, relê para conferir e só então apaga versões que sobram.
pub async fn gravar(id: &str, p: &Pacote) -> Result<(), Erro> {
    let agora = js_sys::Date::now();
    let v = Versao::nova(p.seq(), agora as i64);
    gravar_conferindo(id, &v.nome, &p.bytes).await?;
    lembrar("ultimo", Some(id));
    podar(id).await;
    Ok(())
}

pub fn agora_iso() -> String {
    js_sys::Date::new_0().to_iso_string().into()
}

pub fn aparelho() -> String {
    lembrar("aparelho", None)
        .or_else(|| cofre::novo_id().ok().and_then(|id| lembrar("aparelho", Some(&id))))
        .unwrap_or_else(|| "navegador".into())
}

/// "claro", "escuro" ou vazio, quando segue o aparelho.
pub fn tema() -> String {
    lembrar("tema", None).unwrap_or_default()
}

pub fn baixar(nome: &str, bytes: &[u8]) {
    baixar_js(nome, Uint8Array::from(bytes));
}

pub async fn copiar_texto(t: &str) -> bool {
    copiar(t).await.is_ok()
}

/// Uma fatura, um extrato ou uma planilha, já em texto.
pub enum Documento {
    Texto(Formato, String),
    /// `[[nome da aba, linhas], …]` em JSON.
    Planilha(String),
    PedeSenha {
        errada: bool,
    },
}

/// Lido neste aparelho; o arquivo e a senha não são guardados.
pub async fn ler_documento(bytes: &[u8], senha: Option<&str>) -> Result<Documento, Erro> {
    let r = ler_documento_js(Uint8Array::from(bytes), senha)
        .await
        .map_err(|_| Erro::Falha("Não foi possível carregar o leitor deste arquivo. Confira a conexão e tente de novo.".into()))?;
    let r = Array::from(&r);
    let texto = r.get(1).as_string().unwrap_or_default();
    Ok(match r.get(0).as_string().unwrap_or_default().as_str() {
        "ofx" => Documento::Texto(Formato::Ofx, texto),
        "csv" => Documento::Texto(Formato::Csv, texto),
        "pdf" => Documento::Texto(Formato::Pdf, texto),
        "planilha" => Documento::Planilha(texto),
        "senha" => Documento::PedeSenha { errada: false },
        "senha-errada" => Documento::PedeSenha { errada: true },
        _ => return Err(Erro::Falha(texto)),
    })
}

/// Como abrir um cofre.
#[derive(Clone)]
pub enum Como {
    Senha(String),
    Recuperar { frase: String, nova: String },
}

impl Como {
    pub fn aplicar(&self, bytes: &[u8]) -> Result<Sessao, Erro> {
        match self {
            Como::Senha(s) => Sessao::abrir(bytes, Segredo::Senha(s)),
            Como::Recuperar { frase, nova } => Sessao::recuperar(bytes, frase, nova),
        }
    }
}
