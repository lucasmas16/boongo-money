//! Extrato de conta: OFX de qualquer banco, CSV do Nubank e do Inter e PDF com uma data por linha.
use super::{campos, centavos, centavos_flexivel, data_br, ofx::Ofx, sem_acento, vale_conferir};
use std::collections::HashMap;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Extrato {
    /// "ofx", "csv" ou "pdf".
    pub origem: &'static str,
    /// Código do banco, quando o arquivo diz.
    pub banco: Option<&'static str>,
    /// Período que o arquivo cobre.
    pub inicio: Option<String>,
    pub fim: Option<String>,
    pub saldo: Option<i64>,
    pub saldo_em: Option<String>,
    pub linhas: Vec<LinhaExtrato>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LinhaExtrato {
    pub data: Option<String>,
    pub descricao: String,
    /// Negativo é saída.
    pub valor: i64,
    pub tipo: Option<String>,
    pub fitid: Option<String>,
    pub saldo: Option<i64>,
    pub conferir: bool,
    /// Identifica o lançamento na conta, para um extrato que se repete não duplicar nada.
    pub chave: String,
}

impl LinhaExtrato {
    fn nova(data: Option<String>, descricao: &str, valor: i64, fitid: Option<String>) -> Self {
        let descricao = match descricao.trim() {
            "" => "Lançamento".to_string(),
            d => d.to_string(),
        };
        Self {
            chave: match &fitid {
                Some(f) => format!("ofx:{f}:{valor}"),
                None => format!("h:{}", resumo(&format!("{}|{valor}|{descricao}", data.as_deref().unwrap_or_default()))),
            },
            conferir: vale_conferir(&descricao),
            tipo: None,
            saldo: None,
            data,
            descricao,
            valor,
            fitid,
        }
    }
}

/// O mesmo resumo (djb2, em base 36) do aplicativo atual, para os dois reconhecerem os lançamentos um do outro.
fn resumo(s: &str) -> String {
    let mut h = s.encode_utf16().fold(5381u32, |h, c| h.wrapping_mul(33).wrapping_add(u32::from(c)));
    let mut saida = Vec::new();
    loop {
        saida.push(char::from_digit(h % 36, 36).unwrap());
        h /= 36;
        if h == 0 {
            return saida.iter().rev().collect();
        }
    }
}

/// Completa o período e separa lançamentos iguais: dois cafés de mesmo valor no mesmo dia são dois.
fn montar(origem: &'static str, banco: Option<&'static str>, mut linhas: Vec<LinhaExtrato>) -> Extrato {
    let mut vistas: HashMap<String, u32> = HashMap::new();
    for l in linhas.iter_mut().filter(|l| l.fitid.is_none()) {
        let n = vistas.entry(l.chave.clone()).or_default();
        *n += 1;
        if *n > 1 {
            l.chave = format!("{}#{n}", l.chave);
        }
    }
    let datas = || linhas.iter().filter_map(|l| l.data.clone());
    Extrato {
        origem,
        banco,
        inicio: datas().min(),
        fim: datas().max(),
        linhas,
        ..Default::default()
    }
}

pub(super) fn de_ofx(o: Ofx) -> Extrato {
    let linhas = o
        .linhas
        .into_iter()
        .map(|l| LinhaExtrato {
            tipo: l.tipo,
            ..LinhaExtrato::nova(l.data, l.descricao.as_deref().unwrap_or_default(), l.valor, l.fitid)
        })
        .collect();
    Extrato {
        inicio: o.inicio,
        fim: o.fim,
        saldo: o.saldo,
        saldo_em: o.saldo_em,
        ..montar("ofx", o.banco, linhas)
    }
}

fn data(s: &str) -> Option<String> {
    let t = s.trim();
    t.get(..10)
        .filter(|d| crate::mes::ler(d).is_some())
        .map(String::from)
        .or_else(|| data_br(t))
}

pub(super) fn de_csv(linhas: &[&str]) -> Option<Extrato> {
    let simples = |l: &str| sem_acento(l).to_lowercase();
    if re!(r"^data\s*,\s*valor\s*,\s*identificador").is_match(&simples(linhas.first()?)) {
        return Some(nubank(&linhas[1..]));
    }
    let cabecalho = linhas.iter().position(|l| re!(r"data\s*lancamento\s*;").is_match(&simples(l)))?;
    Some(inter(&linhas[..cabecalho], &linhas[cabecalho + 1..]))
}

/// "Data,Valor,Identificador,Descrição".
fn nubank(linhas: &[&str]) -> Extrato {
    let lidas = linhas.iter().filter_map(|l| {
        let c = campos(l, ',');
        let valor = centavos_flexivel(c.get(1)?)?;
        let id = c.get(2).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        Some(LinhaExtrato::nova(data(&c[0]), &c.get(3..).unwrap_or_default().join(","), valor, id))
    });
    montar("csv", Some("nubank"), lidas.collect())
}

/// Algumas linhas com período e saldo e depois "Data Lançamento;Histórico;Descrição;Valor;Saldo".
fn inter(antes: &[&str], linhas: &[&str]) -> Extrato {
    let lidas = linhas.iter().filter_map(|l| {
        let c = campos(l, ';');
        let valor = centavos_flexivel(c.get(3)?)?;
        let historico = c[1].trim();
        let partes: Vec<&str> = [historico, c[2].trim()].into_iter().filter(|p| !p.is_empty()).collect();
        Some(LinhaExtrato {
            tipo: Some(historico.to_string()).filter(|h| !h.is_empty()),
            saldo: c.get(4).and_then(|s| centavos_flexivel(s)),
            ..LinhaExtrato::nova(Some(data(&c[0])?), &partes.join(" — "), valor, None)
        })
    });
    let mut e = montar("csv", Some("inter"), lidas.collect());
    for l in antes {
        if let Some(m) = re!(r"(\d{2}/\d{2}/\d{4})\s*a\s*(\d{2}/\d{2}/\d{4})").captures(l) {
            e.inicio = data_br(&m[1]).or(e.inicio);
            e.fim = data_br(&m[2]).or(e.fim);
        }
        let c = campos(l, ';');
        if c[0].trim().eq_ignore_ascii_case("saldo") {
            e.saldo = c.get(1).and_then(|s| centavos_flexivel(s));
        }
    }
    e.saldo_em = e.saldo.and(e.fim.clone());
    e
}

/// Linhas "DD/MM/AAAA descrição valor [saldo]".
pub(super) fn de_pdf(linhas: &[&str]) -> Option<Extrato> {
    let lidas: Vec<_> = linhas
        .iter()
        .filter_map(|l| {
            let m = re!(r"^(\d{2}/\d{2}/\d{4})\s+(.+)$").captures(l)?;
            let resto = m.get(2)?.as_str();
            let valores: Vec<_> = re!(dinheiro!()).find_iter(resto).collect();
            let primeiro = valores.first()?;
            // O aplicativo atual deixa os valores dentro da descrição; a chave segue a dele, para um reconhecer o outro.
            let valor = centavos(primeiro.as_str())?;
            let chave = LinhaExtrato::nova(Some(data_br(&m[1])?), resto, valor, None).chave;
            Some(LinhaExtrato {
                chave,
                saldo: valores.get(1..)?.last().and_then(|v| centavos(v.as_str())),
                ..LinhaExtrato::nova(data_br(&m[1]), &resto[..primeiro.start()], valor, None)
            })
        })
        .collect();
    (!lidas.is_empty()).then(|| montar("pdf", None, lidas))
}
