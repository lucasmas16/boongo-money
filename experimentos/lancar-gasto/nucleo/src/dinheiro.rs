//! Valores sempre em centavos.

/// "R$ 1.234,56" a partir de centavos.
pub fn formatar(centavos: i64) -> String {
    let sinal = if centavos < 0 { "-" } else { "" };
    let abs = centavos.unsigned_abs();
    let reais = (abs / 100).to_string();
    let mut inteiro = String::new();
    for (i, c) in reais.chars().enumerate() {
        if i > 0 && (reais.len() - i) % 3 == 0 {
            inteiro.push('.');
        }
        inteiro.push(c);
    }
    format!("{sinal}R$ {inteiro},{:02}", abs % 100)
}

/// Máscara de digitação: os dígitos entram da direita para a esquerda ("1500" → R$ 15,00).
/// Elimina a ambiguidade de "1.500". Limita a 11 dígitos.
pub fn digitar(texto: &str) -> i64 {
    let digitos: String = texto.chars().filter(char::is_ascii_digit).collect();
    let digitos = digitos.trim_start_matches('0');
    digitos.chars().take(11).collect::<String>().parse().unwrap_or(0)
}

/// Divide em parcelas inteiras; a diferença de centavos vai para a primeira.
pub fn parcelas(total: i64, n: u32) -> (i64, i64) {
    let n = i64::from(n.max(1));
    let demais = total / n;
    (total - demais * (n - 1), demais)
}

/// "1.234,56" impresso numa fatura → centavos.
pub fn ler_impresso(texto: &str) -> Option<i64> {
    let limpo: String = texto.chars().filter(|c| c.is_ascii_digit() || *c == ',').collect();
    let (reais, cent) = limpo.split_once(',')?;
    if cent.len() != 2 {
        return None;
    }
    let v = reais.parse::<i64>().ok()? * 100 + cent.parse::<i64>().ok()?;
    Some(if texto.trim_start().starts_with('-') { -v } else { v })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn formata_e_digita() {
        assert_eq!(formatar(123_456_789), "R$ 1.234.567,89");
        assert_eq!(formatar(5), "R$ 0,05");
        assert_eq!(formatar(-8000), "-R$ 80,00");
        assert_eq!(digitar("R$ 1.500,00"), 150_000);
        assert_eq!(digitar(""), 0);
    }
    #[test]
    fn parcelas_somam_o_total() {
        for (t, n) in [(10_000, 3), (99, 12), (150_000, 1)] {
            let (p, d) = parcelas(t, n);
            assert_eq!(p + d * (i64::from(n) - 1), t);
        }
    }
}
