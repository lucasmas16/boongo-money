//! "BGM1" + tamanho do cabeçalho (u32 LE) + cabeçalho JSON + AES-256-GCM(deflate(SQLite)).
use aes_gcm::{aead::Aead, Aes256Gcm, KeyInit, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fmt;
use unicode_normalization::UnicodeNormalization;
use zeroize::Zeroizing;

const MAX_ARQUIVO: usize = 512 << 20;
const MAX_CABECALHO: usize = 1 << 20;

pub type Chave = Zeroizing<[u8; 32]>;

#[derive(Debug, PartialEq)]
pub enum Erro {
    SegredoIncorreto,
    Invalido(&'static str),
}

impl fmt::Display for Erro {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Erro::SegredoIncorreto => write!(f, "Senha ou frase de recuperação incorreta."),
            Erro::Invalido(m) => write!(f, "{m}"),
        }
    }
}
impl std::error::Error for Erro {}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Kdf {
    pub alg: String,
    pub ops: u32,
    /// memória em bytes
    pub mem: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Envelope {
    pub salt: String,
    pub nonce: String,
    pub data: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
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

pub struct Aberto {
    pub cabecalho: Cabecalho,
    pub chave: Chave,
    pub banco: Vec<u8>,
}

fn hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn b64<const N: usize>(s: &str) -> Result<[u8; N], Erro> {
    B64.decode(s).ok().and_then(|v| v.try_into().ok()).ok_or(Erro::Invalido("Cabeçalho .bgm inválido."))
}

/// Estrutura, limites e hash, tudo antes de derivar qualquer chave.
pub fn validar(bytes: &[u8]) -> Result<(Cabecalho, &[u8]), Erro> {
    if bytes.len() > MAX_ARQUIVO {
        return Err(Erro::Invalido("Arquivo .bgm excede o limite de 512 MiB."));
    }
    let resto = bytes.strip_prefix(b"BGM1").ok_or(Erro::Invalido("Arquivo inválido: não é um cofre BoongoMoney (.bgm)."))?;
    let truncado = Erro::Invalido("Arquivo .bgm truncado ou corrompido.");
    let Some((tam, resto)) = resto.split_first_chunk::<4>() else { return Err(truncado) };
    let tam = u32::from_le_bytes(*tam) as usize;
    if tam == 0 || tam > MAX_CABECALHO || tam >= resto.len() {
        return Err(truncado);
    }
    let (cab, corpo) = resto.split_at(tam);
    let cab: Cabecalho = serde_json::from_slice(cab).map_err(|_| Erro::Invalido("Cabeçalho .bgm inválido ou corrompido."))?;
    if cab.app != "boongomoney" || cab.v != 1 {
        return Err(Erro::Invalido("Versão de arquivo .bgm não suportada."));
    }
    let kdf_ok = cab.kdf.alg == "argon2id13" && (1..=10).contains(&cab.kdf.ops) && (8 << 20..=512 << 20).contains(&cab.kdf.mem);
    if !kdf_ok || cab.cipher.alg != "aes-256-gcm" || cab.compression != "deflate" {
        return Err(Erro::Invalido("Cabeçalho .bgm com parâmetros não suportados."));
    }
    if hash(corpo) != cab.payload_hash {
        return Err(Erro::Invalido("Arquivo .bgm corrompido: hash do payload divergente."));
    }
    Ok((cab, corpo))
}

fn derivar(segredo: &str, sal: &[u8; 16], kdf: &Kdf) -> Result<Chave, Erro> {
    // Mesmos parâmetros do crypto_pwhash do libsodium: Argon2id v1.3 com uma via.
    let p = Params::new(kdf.mem / 1024, kdf.ops, 1, Some(32)).map_err(|_| Erro::Invalido("Parâmetros de senha inválidos."))?;
    let mut chave = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, p)
        .hash_password_into(segredo.as_bytes(), sal, chave.as_mut())
        .map_err(|_| Erro::Invalido("Não foi possível processar a senha."))?;
    Ok(chave)
}

fn cifra(chave: &[u8; 32]) -> Aes256Gcm {
    Aes256Gcm::new(&(*chave).into())
}

pub fn normalizar_frase(frase: &str) -> String {
    let f: String = frase.trim().to_lowercase().nfkd().collect();
    f.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn abrir(bytes: &[u8], segredo: Segredo) -> Result<Aberto, Erro> {
    let (cabecalho, corpo) = validar(bytes)?;
    let (env, texto) = match segredo {
        Segredo::Senha(s) => (&cabecalho.keys.pw, Zeroizing::new(s.to_string())),
        Segredo::Frase(f) => (cabecalho.keys.phrase.as_ref().ok_or(Erro::SegredoIncorreto)?, Zeroizing::new(normalizar_frase(f))),
    };
    let kek = derivar(&texto, &b64::<16>(&env.salt)?, &cabecalho.kdf)?;
    let aberta = Zeroizing::new(
        cifra(&kek)
            .decrypt(&Nonce::from(b64::<12>(&env.nonce)?), b64::<48>(&env.data)?.as_ref())
            .map_err(|_| Erro::SegredoIncorreto)?,
    );
    let mut chave: Chave = Zeroizing::new([0; 32]);
    chave.copy_from_slice(&aberta);
    let comprimido = cifra(&chave)
        .decrypt(&Nonce::from(b64::<12>(&cabecalho.cipher.nonce)?), corpo)
        .map_err(|_| Erro::Invalido("Conteúdo do cofre corrompido."))?;
    let banco = miniz_oxide::inflate::decompress_to_vec_with_limit(&comprimido, MAX_ARQUIVO)
        .map_err(|_| Erro::Invalido("Banco do cofre corrompido."))?;
    Ok(Aberto { cabecalho, chave, banco })
}

/// Grava a próxima versão, encadeada à anterior. Senha e frase continuam as mesmas.
pub fn selar(anterior: &Cabecalho, chave: &Chave, banco: &[u8], schema: u32, agora_iso: &str) -> Result<Vec<u8>, Erro> {
    let mut nonce = [0u8; 12];
    getrandom::fill(&mut nonce).map_err(|_| Erro::Invalido("Sem fonte de números aleatórios."))?;
    let corpo = cifra(chave)
        .encrypt(&Nonce::from(nonce), miniz_oxide::deflate::compress_to_vec(banco, 6).as_ref())
        .map_err(|_| Erro::Invalido("Falha ao cifrar o cofre."))?;
    let cab = Cabecalho {
        schema_version: schema,
        created_at: agora_iso.to_string(),
        backup_seq: anterior.backup_seq + 1,
        parent_hash: Some(anterior.payload_hash.clone()),
        payload_hash: hash(&corpo),
        cipher: Cifra { alg: "aes-256-gcm".into(), nonce: B64.encode(nonce) },
        ..anterior.clone()
    };
    let cab = serde_json::to_vec(&cab).map_err(|_| Erro::Invalido("Falha ao gravar o cabeçalho."))?;
    let mut saida = Vec::with_capacity(8 + cab.len() + corpo.len());
    saida.extend_from_slice(b"BGM1");
    saida.extend_from_slice(&(cab.len() as u32).to_le_bytes());
    saida.extend_from_slice(&cab);
    saida.extend_from_slice(&corpo);
    Ok(saida)
}
