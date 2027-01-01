//! Cofre .bgm em Rust, compatível com o aplicativo atual (src/lib/bgm.ts).
//! O banco aberto existe só na memória; em repouso, só o arquivo cifrado.
pub mod banco;
pub mod bgm;
pub mod busca;
pub mod cartao;
pub mod diferenca;
pub mod entrada;
pub mod fechamento;
pub mod frase;
pub mod importar;
pub mod lancamentos;
pub mod metas;
pub mod passos;
pub mod patrimonio;
pub mod planejamento;
pub mod planilha;
mod sessao;
pub mod simular;

pub use bgm::{Cabecalho, Segredo};
pub use rusqlite::Connection as Conexao;
pub use sessao::{Copia, NovaFrase, Pacote, Sessao};
use std::fmt;

#[derive(Debug, PartialEq)]
pub enum Erro {
    SegredoIncorreto,
    /// Gravado por uma versão mais nova do aplicativo.
    VersaoNova,
    Falha(String),
}

impl Erro {
    pub(crate) fn falha(m: impl Into<String>) -> Self {
        Erro::Falha(m.into())
    }
}

impl fmt::Display for Erro {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Erro::SegredoIncorreto => write!(f, "Senha ou frase de recuperação incorreta."),
            Erro::VersaoNova => write!(
                f,
                "Este cofre foi salvo por uma versão mais nova do BoongoMoney. Atualize o app para abri-lo."
            ),
            Erro::Falha(m) => write!(f, "{m}"),
        }
    }
}
impl std::error::Error for Erro {}

impl From<rusqlite::Error> for Erro {
    fn from(e: rusqlite::Error) -> Self {
        Erro::Falha(format!("Falha no banco do cofre: {e}"))
    }
}

pub(crate) fn sortear<const N: usize>() -> Result<[u8; N], Erro> {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).map_err(|_| Erro::falha("Sem fonte de números aleatórios."))?;
    Ok(b)
}

/// Identificador aleatório no formato UUID v4.
pub fn novo_id() -> Result<String, Erro> {
    let mut b = sortear::<16>()?;
    b[6] = b[6] & 0x0f | 0x40;
    b[8] = b[8] & 0x3f | 0x80;
    let h: String = b.iter().map(|b| format!("{b:02x}")).collect();
    Ok(format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..]))
}
