//! Datas simples (ano, mês, dia), sem fuso.
const NOMES: [&str; 12] = [
    "janeiro",
    "fevereiro",
    "março",
    "abril",
    "maio",
    "junho",
    "julho",
    "agosto",
    "setembro",
    "outubro",
    "novembro",
    "dezembro",
];

/// Recebe "AAAA-MM-DD".
pub fn ler(iso: &str) -> Option<(i32, u32, u32)> {
    let mut p = iso.split('-');
    let r = (p.next()?.parse().ok()?, p.next()?.parse().ok()?, p.next()?.parse().ok()?);
    (iso.len() == 10 && p.next().is_none() && (1..=12).contains(&r.1) && (1..=31).contains(&r.2)).then_some(r)
}

/// Mês ("AAAA-MM") em que vence a fatura de uma compra. Quando o vencimento cai antes do
/// fechamento no calendário, a fatura só vence no mês seguinte ao que fechou.
pub fn fatura(iso: &str, fechamento: Option<u32>, vencimento: Option<u32>) -> Option<String> {
    let (_, _, dia) = ler(iso)?;
    let Some(fecha) = fechamento else { return Some(iso[..7].into()) };
    let vira = i32::from(dia > fecha) + i32::from(vencimento.is_some_and(|v| v <= fecha));
    Some(somar(&iso[..7], vira))
}

pub fn curta(iso: &str) -> String {
    ler(iso).map_or_else(String::new, |(_, m, d)| format!("{d:02}/{m:02}"))
}

/// "09/12/2026".
pub fn com_ano(iso: &str) -> String {
    ler(iso).map_or_else(String::new, |(a, m, d)| format!("{d:02}/{m:02}/{a}"))
}

fn contar(mes: &str) -> i32 {
    let (a, m) = mes
        .split_once('-')
        .and_then(|(a, m)| Some((a.parse::<i32>().ok()?, m.parse::<i32>().ok()?)))
        .unwrap_or((1970, 1));
    a * 12 + m.clamp(1, 12) - 1
}

/// Soma (ou tira) meses de um "AAAA-MM".
pub fn somar(mes: &str, n: i32) -> String {
    let t = contar(mes) + n;
    format!("{:04}-{:02}", t.div_euclid(12), t.rem_euclid(12) + 1)
}

/// Quantos meses vão de `de` até `ate`.
pub fn distancia(de: &str, ate: &str) -> i32 {
    contar(ate) - contar(de)
}

/// Dias desde 1970 (algoritmo de Howard Hinnant para o calendário gregoriano).
fn contar_dias(iso: &str) -> Option<i64> {
    let (a, m, d) = ler(iso)?;
    let a = i64::from(a) - i64::from(m <= 2);
    let era = a.div_euclid(400);
    let ano = a.rem_euclid(400);
    let dia = (153 * i64::from((m + 9) % 12) + 2) / 5 + i64::from(d) - 1;
    Some(era * 146_097 + ano * 365 + ano / 4 - ano / 100 + dia - 719_468)
}

/// Dias de `de` até `ate`; negativo se já passou.
pub fn dias(de: &str, ate: &str) -> Option<i64> {
    Some(contar_dias(ate)? - contar_dias(de)?)
}

/// Data do dia `dia` no mês, ou o último dia se o mês for mais curto.
pub fn no_dia(mes: &str, dia: u32) -> String {
    let ultimo = dias(&format!("{mes}-01"), &format!("{}-01", somar(mes, 1))).unwrap_or(31) as u32;
    format!("{mes}-{:02}", dia.clamp(1, ultimo))
}

/// O dia seguinte (1) ou o anterior (-1).
pub fn vizinho(iso: &str, n: i32) -> String {
    let Some((_, _, dia)) = ler(iso) else { return iso.into() };
    let mes = &iso[..7];
    match dia as i32 + n {
        0 => no_dia(&somar(mes, -1), 31),
        d if no_dia(mes, d as u32).ends_with(&format!("{d:02}")) => no_dia(mes, d as u32),
        _ => no_dia(&somar(mes, 1), 1),
    }
}

/// "venceu ontem", "vence em 3 dias"… para uma data a `falta` dias de hoje.
pub fn quando(falta: i64, iso: &str) -> String {
    match falta {
        ..-1 => format!("venceu em {}", curta(iso)),
        -1 => "venceu ontem".into(),
        0 => "vence hoje".into(),
        1 => "vence amanhã".into(),
        n => format!("vence em {n} dias"),
    }
}

/// "dezembro de 2026".
pub fn extenso(mes: &str) -> String {
    format!("{} de {}", nome(mes), mes.get(..4).unwrap_or_default())
}

/// "dez/2026".
pub fn abreviado(mes: &str) -> String {
    // Os três primeiros caracteres são sempre ASCII ("mar" vem antes do "ç").
    format!("{}/{}", &nome(mes)[..3], mes.get(..4).unwrap_or_default())
}

/// Nome do mês de um "AAAA-MM", por extenso.
pub fn nome(mes: &str) -> &'static str {
    let n: usize = mes.get(5..7).and_then(|m| m.parse().ok()).unwrap_or(1);
    NOMES[(n.clamp(1, 12)) - 1]
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mes_da_fatura() {
        let f = |d, fecha, vence| fatura(d, Some(fecha), Some(vence)).unwrap();
        assert_eq!(f("2026-06-10", 25, 5), "2026-07");
        assert_eq!(f("2026-06-26", 25, 5), "2026-08");
        assert_eq!(f("2026-12-26", 25, 5), "2027-02");
        assert_eq!(f("2026-12-23", 3, 10), "2027-01");
        assert_eq!(f("2026-12-02", 3, 10), "2026-12");
        assert_eq!(fatura("2026-12-23", None, Some(10)).unwrap(), "2026-12");
        assert_eq!(fatura("2026-12-23", Some(20), None).unwrap(), "2027-01");
        assert!(fatura("2026-13-02", Some(3), Some(10)).is_none());
        assert!(fatura("", Some(3), Some(10)).is_none());
    }
    #[test]
    fn dias_e_vencimento() {
        assert_eq!(dias("2026-12-30", "2027-01-02"), Some(3));
        assert_eq!(dias("2028-03-01", "2028-02-28"), Some(-2));
        assert_eq!(dias("2026-03-01", "2026-02-28"), Some(-1));
        assert_eq!(dias("2000-01-01", "2026-12-23"), Some(9_853));
        assert_eq!(dias("", "2026-12-23"), None);
        assert_eq!(no_dia("2027-02", 31), "2027-02-28");
        assert_eq!(no_dia("2028-02", 31), "2028-02-29");
        assert_eq!(no_dia("2026-12", 31), "2026-12-31");
        assert_eq!(vizinho("2027-02-28", 1), "2027-03-01");
        assert_eq!(vizinho("2027-01-01", -1), "2026-12-31");
        assert_eq!(vizinho("2026-12-10", 1), "2026-12-11");
        assert_eq!(quando(-13, "2026-12-10"), "venceu em 10/12");
        assert_eq!(quando(1, "2026-12-24"), "vence amanhã");
    }
    #[test]
    fn soma_e_nome() {
        assert_eq!(somar("2026-12", 1), "2027-01");
        assert_eq!(somar("2026-01", 23), "2027-12");
        assert_eq!(somar("2026-01", -1), "2025-12");
        assert_eq!(distancia("2026-11", "2027-02"), 3);
        assert_eq!(nome("2026-03"), "março");
        assert_eq!(extenso("2026-03"), "março de 2026");
        assert_eq!(abreviado("2026-03"), "mar/2026");
        assert_eq!((com_ano("2026-03-09").as_str(), com_ano("")), ("09/03/2026", String::new()));
    }
}
