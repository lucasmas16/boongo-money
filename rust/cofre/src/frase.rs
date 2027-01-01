//! Frase de recuperação de 12 palavras (BIP-39 em português), como em src/lib/recovery.ts.
use crate::{sortear, Erro};
use bip39::{Language, Mnemonic};
use unicode_normalization::UnicodeNormalization;

pub fn gerar() -> Result<String, Erro> {
    Mnemonic::from_entropy_in(Language::Portuguese, &sortear::<16>()?)
        .map(|m| m.to_string())
        .map_err(|_| Erro::falha("Não foi possível gerar a frase de recuperação."))
}

pub fn normalizar(frase: &str) -> String {
    let f: String = frase.trim().to_lowercase().nfkd().collect();
    f.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Confere as palavras e o dígito verificador embutido na última.
pub fn valida(frase: &str) -> bool {
    let f = normalizar(frase);
    f.split(' ').count() == 12 && Mnemonic::parse_in_normalized(Language::Portuguese, &f).is_ok()
}
