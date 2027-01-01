//! Datas simples (ano, mês, dia), sem fuso.
const NOMES: [&str; 12] = [
    "janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro",
    "outubro", "novembro", "dezembro",
];

/// Recebe "AAAA-MM-DD".
pub fn ler(iso: &str) -> Option<(i32, u32, u32)> {
    let mut p = iso.split('-');
    let r = (p.next()?.parse().ok()?, p.next()?.parse().ok()?, p.next()?.parse().ok()?);
    (p.next().is_none() && (1..=12).contains(&r.1) && (1..=31).contains(&r.2)).then_some(r)
}

/// Mês em que a fatura vence. Conta o fechamento e também o vencimento no mês seguinte,
/// caso que a sugestão atual do app ainda não trata.
pub fn fatura(iso: &str, fechamento: u32, vencimento: u32) -> Option<String> {
    let (ano, mes, dia) = ler(iso)?;
    let mut total = ano * 12 + mes as i32 - 1;
    if dia > fechamento {
        total += 1;
    }
    if vencimento <= fechamento {
        total += 1;
    }
    Some(format!("{} de {}", NOMES[(total % 12) as usize], total / 12))
}

pub fn curta(iso: &str) -> String {
    ler(iso).map_or_else(String::new, |(_, m, d)| format!("{d:02}/{m:02}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mes_da_fatura() {
        assert_eq!(fatura("2026-06-10", 25, 5).unwrap(), "julho de 2026");
        assert_eq!(fatura("2026-06-26", 25, 5).unwrap(), "agosto de 2026");
        assert_eq!(fatura("2026-12-23", 3, 10).unwrap(), "janeiro de 2027");
        assert_eq!(fatura("2026-12-02", 3, 10).unwrap(), "dezembro de 2026");
        assert!(fatura("2026-13-02", 3, 10).is_none());
    }
}
