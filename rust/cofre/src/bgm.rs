//! Formato do arquivo: "BGM1" + tamanho do cabeçalho (u32 LE) + cabeçalho JSON + AES-256-GCM(deflate(SQLite)).
use aes_gcm::{aead::Aead, Aes256Gcm, KeyInit, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::{frase, sortear, Erro};

const MAX_ARQUIVO: usize = 512 << 20;
const MAX_CABECALHO: usize = 1 << 20;

pub type Chave = Zeroizing<[u8; 32]>;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Kdf {
    pub alg: String,
    pub ops: u32,
    /// memória em bytes
    pub mem: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Envelope {
    pub salt: String,
    pub nonce: String,
    pub data: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Chaves {
    pub pw: Envelope,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub phrase: Option<Envelope>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Cifra {
    pub alg: String,
    pub nonce: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Cabecalho {
    pub v: u32,
    pub app: String,
    pub app_version: String,
    pub schema_version: u32,
    pub profile_name: String,
    pub created_at: String,
    pub device_id: String,
    pub backup_seq: u64,
    pub parent_hash: Option<String>,
    pub payload_hash: String,
    pub compression: String,
    pub kdf: Kdf,
    pub cipher: Cifra,
    pub keys: Chaves,
}

pub enum Segredo<'a> {
    Senha(&'a str),
    Frase(&'a str),
}

impl Kdf {
    /// Mesmo custo usado pelo aplicativo atual.
    pub fn padrao() -> Self {
        Kdf {
            alg: "argon2id13".into(),
            ops: 3,
            mem: 64 << 20,
        }
    }
}

pub struct Aberto {
    pub cabecalho: Cabecalho,
    pub chave: Chave,
    pub banco: Vec<u8>,
}

fn hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn b64<const N: usize>(s: &str) -> Result<[u8; N], Erro> {
    B64.decode(s)
        .ok()
        .and_then(|v| v.try_into().ok())
        .ok_or(Erro::falha("Cabeçalho .bgm inválido."))
}

/// Lê só o cabeçalho em claro. `bytes` pode ser apenas o começo do arquivo.
pub fn cabecalho(bytes: &[u8]) -> Result<(Cabecalho, &[u8]), Erro> {
    if bytes.len() > MAX_ARQUIVO {
        return Err(Erro::falha("Arquivo .bgm excede o limite de 512 MiB."));
    }
    let resto = bytes
        .strip_prefix(b"BGM1")
        .ok_or(Erro::falha("Arquivo inválido: não é um cofre BoongoMoney (.bgm)."))?;
    let truncado = Erro::falha("Arquivo .bgm truncado ou corrompido.");
    let Some((tam, resto)) = resto.split_first_chunk::<4>() else {
        return Err(truncado);
    };
    let tam = u32::from_le_bytes(*tam) as usize;
    if tam == 0 || tam > MAX_CABECALHO || tam > resto.len() {
        return Err(truncado);
    }
    let (cab, corpo) = resto.split_at(tam);
    let cab: Cabecalho = serde_json::from_slice(cab).map_err(|_| Erro::falha("Cabeçalho .bgm inválido ou corrompido."))?;
    if cab.app != "boongomoney" || cab.v != 1 {
        return Err(Erro::falha("Versão de arquivo .bgm não suportada."));
    }
    let kdf_ok = cab.kdf.alg == "argon2id13" && (1..=10).contains(&cab.kdf.ops) && (8 << 20..=512 << 20).contains(&cab.kdf.mem);
    if !kdf_ok || cab.cipher.alg != "aes-256-gcm" || cab.compression != "deflate" {
        return Err(Erro::falha("Cabeçalho .bgm com parâmetros não suportados."));
    }
    Ok((cab, corpo))
}

/// Os dois arquivos abrem com a mesma senha e a mesma frase.
pub fn mesmo_segredo(a: &[u8], b: &[u8]) -> bool {
    matches!((cabecalho(a), cabecalho(b)), (Ok(a), Ok(b)) if a.0.keys == b.0.keys)
}

/// Estrutura, limites e hash, tudo antes de derivar qualquer chave.
pub fn validar(bytes: &[u8]) -> Result<(Cabecalho, &[u8]), Erro> {
    let (cab, corpo) = cabecalho(bytes)?;
    if corpo.is_empty() || hash(corpo) != cab.payload_hash {
        return Err(Erro::falha("Arquivo .bgm corrompido: hash do payload divergente."));
    }
    Ok((cab, corpo))
}

fn derivar(segredo: &str, sal: &[u8; 16], kdf: &Kdf) -> Result<Chave, Erro> {
    // Mesmos parâmetros do crypto_pwhash do libsodium: Argon2id v1.3 com uma via.
    let p = Params::new(kdf.mem / 1024, kdf.ops, 1, Some(32)).map_err(|_| Erro::falha("Parâmetros de senha inválidos."))?;
    let mut chave = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, p)
        .hash_password_into(segredo.as_bytes(), sal, chave.as_mut())
        .map_err(|_| Erro::falha("Não foi possível processar a senha."))?;
    Ok(chave)
}

fn cifra(chave: &[u8; 32]) -> Aes256Gcm {
    Aes256Gcm::new(&(*chave).into())
}

pub fn abrir(bytes: &[u8], segredo: Segredo) -> Result<Aberto, Erro> {
    let (cabecalho, corpo) = validar(bytes)?;
    let (env, texto) = match segredo {
        Segredo::Senha(s) => (&cabecalho.keys.pw, Zeroizing::new(s.to_string())),
        Segredo::Frase(f) => (
            cabecalho.keys.phrase.as_ref().ok_or(Erro::SegredoIncorreto)?,
            Zeroizing::new(frase::normalizar(f)),
        ),
    };
    let chave = desenvelopar(env, &texto, &cabecalho.kdf)?;
    let banco = decifrar(&chave, &cabecalho, corpo)?;
    Ok(Aberto { cabecalho, chave, banco })
}

/// O contrário de `envelopar`: a senha ou a frase devolve a chave-mestra.
pub fn desenvelopar(env: &Envelope, segredo: &str, kdf: &Kdf) -> Result<Chave, Erro> {
    let kek = derivar(segredo, &b64::<16>(&env.salt)?, kdf)?;
    let aberta = Zeroizing::new(
        cifra(&kek)
            .decrypt(&Nonce::from(b64::<12>(&env.nonce)?), b64::<48>(&env.data)?.as_ref())
            .map_err(|_| Erro::SegredoIncorreto)?,
    );
    let mut chave: Chave = Zeroizing::new([0; 32]);
    chave.copy_from_slice(&aberta);
    Ok(chave)
}

fn decifrar_corpo(chave: &Chave, cab: &Cabecalho, corpo: &[u8]) -> Result<Vec<u8>, Erro> {
    cifra(chave)
        .decrypt(&Nonce::from(b64::<12>(&cab.cipher.nonce)?), corpo)
        .map_err(|_| Erro::falha("Conteúdo do cofre corrompido."))
}

fn decifrar(chave: &Chave, cab: &Cabecalho, corpo: &[u8]) -> Result<Vec<u8>, Erro> {
    let comprimido = decifrar_corpo(chave, cab, corpo)?;
    miniz_oxide::inflate::decompress_to_vec_with_limit(&comprimido, MAX_ARQUIVO).map_err(|_| Erro::falha("Banco do cofre corrompido."))
}

/// Abre outra versão do mesmo cofre, com a chave que já está na memória.
pub fn abrir_com_chave(bytes: &[u8], chave: &Chave) -> Result<Vec<u8>, Erro> {
    let (cab, corpo) = validar(bytes)?;
    decifrar(chave, &cab, corpo)
}

/// Protege a chave-mestra com uma senha ou com a frase já normalizada.
pub fn envelopar(chave: &Chave, segredo: &str, kdf: &Kdf) -> Result<Envelope, Erro> {
    let sal = sortear::<16>()?;
    let nonce = sortear::<12>()?;
    let data = cifra(&*derivar(segredo, &sal, kdf)?)
        .encrypt(&Nonce::from(nonce), chave.as_ref())
        .map_err(|_| Erro::falha("Falha ao proteger a chave do cofre."))?;
    Ok(Envelope {
        salt: B64.encode(sal),
        nonce: B64.encode(nonce),
        data: B64.encode(data),
    })
}

/// Cifra o banco. Quem chama preenche sequência, versão anterior e datas em `cab`.
pub fn selar(cab: Cabecalho, chave: &Chave, banco: &[u8]) -> Result<(Vec<u8>, Cabecalho), Erro> {
    cifrar(cab, chave, &miniz_oxide::deflate::compress_to_vec(banco, 6))
}

fn cifrar(mut cab: Cabecalho, chave: &Chave, comprimido: &[u8]) -> Result<(Vec<u8>, Cabecalho), Erro> {
    let nonce = sortear::<12>()?;
    let corpo = cifra(chave)
        .encrypt(&Nonce::from(nonce), comprimido)
        .map_err(|_| Erro::falha("Falha ao cifrar o cofre."))?;
    cab.payload_hash = hash(&corpo);
    cab.cipher = Cifra {
        alg: "aes-256-gcm".into(),
        nonce: B64.encode(nonce),
    };
    Ok((montar(&cab, &corpo)?, cab))
}

fn montar(cab: &Cabecalho, corpo: &[u8]) -> Result<Vec<u8>, Erro> {
    let json = serde_json::to_vec(cab).map_err(|_| Erro::falha("Falha ao gravar o cabeçalho."))?;
    let mut saida = Vec::with_capacity(8 + json.len() + corpo.len());
    saida.extend_from_slice(b"BGM1");
    saida.extend_from_slice(&(json.len() as u32).to_le_bytes());
    saida.extend_from_slice(&json);
    saida.extend_from_slice(corpo);
    Ok(saida)
}

/// Uma versão guardada passa a abrir com a senha e a frase de `atual`, sem mexer nos dados dela.
/// Se ela usa uma das chaves `antigas`, é cifrada de novo com a atual.
/// `None` se já estiver em dia. Recusa arquivo danificado ou de outro cofre.
pub fn reenvelopar(bytes: &[u8], atual: &Cabecalho, chave: &Chave, antigas: &[Chave]) -> Result<Option<Vec<u8>>, Erro> {
    let (mut cab, corpo) = validar(bytes)?;
    if cab.keys == atual.keys {
        return Ok(None);
    }
    let com_a_atual = decifrar_corpo(chave, &cab, corpo);
    let comprimido = antigas.iter().find_map(|k| decifrar_corpo(k, &cab, corpo).ok());
    cab.keys = atual.keys.clone();
    cab.kdf = atual.kdf.clone();
    match (com_a_atual, comprimido) {
        (Ok(_), _) => montar(&cab, corpo).map(Some),
        (_, Some(c)) => cifrar(cab, chave, &c).map(|r| Some(r.0)),
        (Err(e), None) => Err(e),
    }
}
