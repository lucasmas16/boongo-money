//! Mesma exigência do aplicativo atual (src/lib/passwordPolicy.ts).

pub fn regras(senha: &str) -> [(&'static str, bool); 4] {
    let letra = |c: char| c.is_ascii_alphabetic() || ('À'..='ÿ').contains(&c);
    [
        // Conta como o JavaScript, para as duas versões aceitarem as mesmas senhas.
        ("Pelo menos 8 caracteres", senha.encode_utf16().count() >= 8),
        ("Uma letra", senha.chars().any(letra)),
        ("Um número", senha.chars().any(|c| c.is_ascii_digit())),
        ("Um símbolo, como ! ou #", senha.chars().any(|c| !letra(c) && !c.is_ascii_digit())),
    ]
}

pub fn valida(senha: &str) -> bool {
    regras(senha).iter().all(|r| r.1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exige_os_quatro_itens() {
        assert!(valida("abc123!x"));
        assert!(valida("ação 2026"));
        for fraca in ["", "ab1!", "abcdefg!", "12345678!", "abcd1234"] {
            assert!(!valida(fraca), "{fraca}");
        }
    }
}
