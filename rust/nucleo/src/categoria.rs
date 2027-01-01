//! Categoria sugerida pelo nome do estabelecimento, com as regras que a pessoa já ensinou.
use unicode_normalization::UnicodeNormalization;

/// Sem acento, em minúsculas e só com letras e números, como em `normMerchant` do app atual.
pub fn padrao(nome: &str) -> String {
    let s: String = nome
        .nfd()
        .filter(|c| !('\u{300}'..='\u{36f}').contains(c))
        .flat_map(char::to_lowercase)
        .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
        .collect();
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Primeiro procura uma regra contida no nome (ou o contrário); depois, uma palavra de 5 letras ou mais em comum.
pub fn sugerir<'a>(regras: &'a [(String, String)], nome: &str) -> Option<&'a str> {
    let alvo = padrao(nome);
    if alvo.is_empty() {
        return None;
    }
    let validas = || regras.iter().filter(|(p, _)| !p.is_empty());
    let inteira = validas().find(|(p, _)| alvo.contains(p.as_str()) || p.contains(&alvo));
    let por_palavra = || validas().find(|(p, _)| p.split(' ').filter(|t| t.len() >= 5).any(|t| alvo.split(' ').any(|a| a.contains(t))));
    inteira.or_else(por_palavra).map(|(_, c)| c.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sugere_pelo_nome() {
        assert_eq!(padrao("  Farmácia São-João #12 "), "farmacia sao joao 12");
        let r = [
            ("nuvem modelo".to_string(), "a".to_string()),
            ("mercado".into(), "m".into()),
            (String::new(), "x".into()),
        ];
        assert_eq!(sugerir(&r, "MERCADO EXEMPLO"), Some("m"));
        assert_eq!(sugerir(&r, "MODELO COM BR"), Some("a"));
        assert_eq!(sugerir(&r, "Padaria"), None);
        assert_eq!(sugerir(&r, "!!"), None);
    }
}
