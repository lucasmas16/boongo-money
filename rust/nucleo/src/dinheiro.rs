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

/// Valor escrito por extenso numérico, como as pessoas escrevem: "1.500" e "1500" são mil e quinhentos;
/// "15,5" e "15.50" são quinze e cinquenta.
pub fn ler(texto: &str) -> i64 {
    let t: String = texto.chars().filter(|c| c.is_ascii_digit() || matches!(c, '.' | ',')).collect();
    let corte = t.rfind(',').or_else(|| {
        // Ponto só separa centavos quando é único e não tem três dígitos depois.
        t.rfind('.').filter(|i| t.matches('.').count() == 1 && t.len() - i - 1 != 3)
    });
    let (reais, cent) = corte.map_or((t.as_str(), ""), |i| (&t[..i], &t[i + 1..]));
    let so = |s: &str| s.chars().filter(char::is_ascii_digit).collect::<String>();
    digitar(&format!("{}{:0<2.2}", so(reais), so(cent)))
}

/// O que o campo de valor passa a valer. `antes` é o valor que ele mostrava.
/// Tecla por tecla vale a máscara; um texto que chega inteiro (colado ou ditado) é lido como está escrito.
pub fn no_campo(antes: i64, texto: &str) -> i64 {
    let mostrado = formatar(antes);
    let novo = texto.strip_prefix(mostrado.as_str()).unwrap_or(texto);
    let inteiro = novo.len() < texto.len() || !texto.contains("R$");
    if inteiro && novo.chars().count() > 1 {
        ler(novo)
    } else {
        digitar(texto)
    }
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
    fn le_como_se_escreve() {
        for (t, v) in [
            ("1.500", 150_000),
            ("1500", 150_000),
            ("1.500,00", 150_000),
            ("R$ 1.234,5", 123_450),
            ("15.50", 1_550),
            ("15,5", 1_550),
            ("1.234.567", 123_456_700),
            ("0,99", 99),
            (",5", 50),
            ("abc", 0),
        ] {
            assert_eq!(ler(t), v, "{t}");
        }
    }
    #[test]
    fn campo_aceita_teclas_e_texto_colado() {
        let mut v = 0;
        for tecla in "150000".chars() {
            v = no_campo(v, &format!("{}{tecla}", formatar(v)));
        }
        assert_eq!(v, 150_000);
        assert_eq!(no_campo(150_000, "R$ 1.500,0"), 15_000); // apagou um dígito
        assert_eq!(no_campo(0, "R$ 0,001.500"), 150_000); // colou no fim
        assert_eq!(no_campo(990, "1.500"), 150_000); // colou por cima
        assert_eq!(no_campo(990, "R$ 1.500,00"), 150_000);
        assert_eq!(no_campo(990, "7"), 7); // selecionou tudo e digitou
        assert_eq!(no_campo(990, ""), 0);
    }
    #[test]
    fn parcelas_somam_o_total() {
        for (t, n) in [(10_000, 3), (99, 12), (150_000, 1)] {
            let (p, d) = parcelas(t, n);
            assert_eq!(p + d * (i64::from(n) - 1), t);
        }
    }
}
