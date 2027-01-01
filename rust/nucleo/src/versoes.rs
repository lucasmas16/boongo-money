//! Quais versões antigas do cofre continuam guardadas.
use std::collections::HashSet;

/// As mais recentes, e depois a última de cada hora, dia e mês.
const RECENTES: usize = 10;
const HORAS: usize = 24;
const DIAS: usize = 30;
const MESES: usize = 12;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Versao {
    pub nome: String,
    pub seq: u64,
    pub ms: i64,
}

impl Versao {
    pub fn nova(seq: u64, ms: i64) -> Self {
        Self {
            nome: format!("{seq:010}-{ms}.bgm"),
            seq,
            ms,
        }
    }

    pub fn ler(nome: &str) -> Option<Self> {
        let (seq, ms) = nome.strip_suffix(".bgm")?.split_once('-')?;
        Some(Self {
            nome: nome.to_string(),
            seq: seq.parse().ok()?,
            ms: ms.parse().ok()?,
        })
    }
}

/// Da mais nova para a mais antiga. A sequência vale mais que o relógio, que pode ser ajustado.
pub fn ordenar(versoes: &mut [Versao]) {
    versoes.sort_by(|a, b| (b.seq, b.ms).cmp(&(a.seq, a.ms)));
}

/// Dias desde 1970 → ano, mês e dia (algoritmo de Howard Hinnant para o calendário gregoriano).
pub fn civil(dias: i64) -> (i64, i64, i64) {
    let z = dias + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (mes, ajuste) = if mp < 10 { (mp + 3, 0) } else { (mp - 9, 1) };
    (yoe + era * 400 + ajuste, mes, doy - (153 * mp + 2) / 5 + 1)
}

fn mes_civil(dias: i64) -> i64 {
    let (ano, mes, _) = civil(dias);
    ano * 12 + mes - 1
}

/// Nomes que já podem ser apagados. `fuso_min` é o deslocamento local em minutos (Brasília: -180),
/// para o dia virar à meia-noite de quem usa.
pub fn dispensaveis(versoes: &[Versao], fuso_min: i64) -> Vec<String> {
    let mut v = versoes.to_vec();
    ordenar(&mut v);
    let mut ficam: HashSet<usize> = (0..v.len().min(RECENTES)).collect();
    let local = |x: &Versao| x.ms.div_euclid(1000) + fuso_min * 60;
    let grupos: [(&dyn Fn(&Versao) -> i64, usize); 3] = [
        (&|x| local(x).div_euclid(3600), HORAS),
        (&|x| local(x).div_euclid(86_400), DIAS),
        (&|x| mes_civil(local(x).div_euclid(86_400)), MESES),
    ];
    for (grupo, limite) in grupos {
        let mut vistos = HashSet::new();
        for (i, x) in v.iter().enumerate() {
            if vistos.len() == limite {
                break;
            }
            if vistos.insert(grupo(x)) {
                ficam.insert(i);
            }
        }
    }
    v.into_iter()
        .enumerate()
        .filter(|(i, _)| !ficam.contains(i))
        .map(|(_, x)| x.nome)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    const H: i64 = 3_600_000;

    #[test]
    fn nome_ida_e_volta() {
        let v = Versao::nova(42, 1_766_500_000_000);
        assert_eq!(Versao::ler(&v.nome), Some(v));
        for ruim in ["", "x.bgm", "1-2.txt", "a-b.bgm", "0000000001-2.bgm.crswap"] {
            assert!(Versao::ler(ruim).is_none(), "{ruim}");
        }
    }

    #[test]
    fn mes_do_calendario() {
        // 2024-02-29, 2024-03-01 e 2026-12-31
        assert_eq!(mes_civil(19_782), 2024 * 12 + 1);
        assert_eq!(mes_civil(19_783), 2024 * 12 + 2);
        assert_eq!(mes_civil(20_818), 2026 * 12 + 11);
        assert_eq!([civil(0), civil(19_782), civil(20_818)], [(1970, 1, 1), (2024, 2, 29), (2026, 12, 31)]);
    }

    #[test]
    fn um_dia_de_uso_intenso_nao_apaga_o_historico() {
        let base = 1_766_500_000_000;
        // Uma versão por dia durante 400 dias e depois mil gravações na última hora.
        let mut v: Vec<_> = (0..400).map(|d| Versao::nova(d as u64 + 1, base - (400 - d) * 24 * H)).collect();
        v.extend((0..1000).map(|i| Versao::nova(401 + i as u64, base + i * 3_000)));
        let fora = dispensaveis(&v, -180);
        let restam: Vec<_> = v.iter().filter(|x| !fora.contains(&x.nome)).collect();
        assert!(restam.len() <= RECENTES + HORAS + DIAS + MESES);
        assert!(restam.iter().any(|x| x.seq == 1400), "a mais nova fica");
        let dias = |x: &&&Versao| (base - x.ms) / (24 * H);
        assert!(restam.iter().filter(|x| (2..=28).contains(&dias(x))).count() >= 26);
        assert!(restam.iter().any(|x| dias(&x) > 300), "guarda meses antigos");
        // Aplicar de novo não apaga mais nada.
        let restam: Vec<_> = restam.into_iter().cloned().collect();
        assert!(dispensaveis(&restam, -180).is_empty());
    }

    #[test]
    fn dia_vira_a_meia_noite_local() {
        // 20h, 22h e 23h50 de Brasília: em UTC, as duas últimas já são o dia seguinte.
        let meia_noite_utc = 20_000 * 24 * H;
        let mut v = vec![
            Versao::nova(1, meia_noite_utc - H),
            Versao::nova(2, meia_noite_utc + H),
            Versao::nova(3, meia_noite_utc + 2 * H + 50 * 60_000),
        ];
        // Empurra as três para fora das recentes e das últimas 24 horas com uso.
        v.extend((0..40).map(|i| Versao::nova(10 + i, meia_noite_utc + (100 + i as i64) * H)));
        let fora = dispensaveis(&v, -180);
        assert!(fora.contains(&v[0].nome) && fora.contains(&v[1].nome) && !fora.contains(&v[2].nome));
    }
}
