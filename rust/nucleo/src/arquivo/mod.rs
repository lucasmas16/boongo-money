//! Lê faturas e extratos já transformados em texto: OFX de qualquer banco, CSV e PDF dos bancos conhecidos.
//! Nada aqui abre arquivos nem usa rede. Os formatos são os mesmos do aplicativo atual (src/lib/statements).
macro_rules! re {
    ($p:expr) => {{
        static R: std::sync::LazyLock<regex_lite::Regex> = std::sync::LazyLock::new(|| regex_lite::Regex::new($p).unwrap());
        &*R
    }};
}
/// Um valor impresso, como "1.234,56".
macro_rules! dinheiro {
    () => {
        r"-?\d{1,3}(?:\.\d{3})*,\d{2}"
    };
}

pub mod claude;
mod extrato;
mod fatura;
mod geral;
mod ofx;

pub use extrato::{Extrato, LinhaExtrato};
pub use fatura::{Fatura, LinhaFatura, Origem, Tipo};
use unicode_normalization::UnicodeNormalization;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Formato {
    Ofx,
    Csv,
    /// Uma linha de texto por linha impressa.
    Pdf,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Lido {
    Fatura(Fatura),
    Extrato(Extrato),
}

/// Descobre se o texto é fatura ou extrato e de qual banco.
pub fn ler(formato: Formato, texto: &str) -> Result<Lido, String> {
    let linhas: Vec<&str> = texto.lines().filter(|l| !l.trim().is_empty()).collect();
    match formato {
        Formato::Ofx => {
            let o = ofx::ler(texto).ok_or("Este arquivo OFX não tem fatura nem extrato que o app reconheça.")?;
            Ok(if o.cartao {
                Lido::Fatura(fatura::de_ofx(o))
            } else {
                Lido::Extrato(extrato::de_ofx(o))
            })
        }
        Formato::Csv => fatura::de_csv(&linhas)
            .map(Lido::Fatura)
            .or_else(|| extrato::de_csv(&linhas).map(Lido::Extrato))
            .ok_or_else(|| "O app não conhece este CSV. Se o banco oferecer, baixe o arquivo em OFX.".into()),
        Formato::Pdf => {
            if linhas.is_empty() {
                return Err("Este PDF é uma imagem, sem texto para ler. Baixe a fatura ou o extrato direto no app do banco.".into());
            }
            fatura::de_pdf(&linhas)
                .map(Lido::Fatura)
                .or_else(|| extrato::de_pdf(&linhas).map(Lido::Extrato))
                .ok_or_else(|| "O app não encontrou lançamentos neste PDF. Se o banco oferecer, baixe o arquivo em OFX.".into())
        }
    }
}

/// "1.234,56", "R$ 1234,56" ou "- 12,34" → centavos.
fn centavos(s: &str) -> Option<i64> {
    let t: String = s.chars().filter(|c| !c.is_whitespace() && !matches!(c, 'R' | '$')).collect();
    let m = re!(r"^(-?)(\d{1,3}(?:\.\d{3})*|\d+),(\d{2})$").captures(&t)?;
    let v = m[2].replace('.', "").parse::<i64>().ok()?.checked_mul(100)? + m[3].parse::<i64>().ok()?;
    Some(if m[1].is_empty() { v } else { -v })
}

/// Aceita também ponto decimal: "-50.00".
fn centavos_flexivel(s: &str) -> Option<i64> {
    centavos(s).or_else(|| {
        let t: String = s.chars().filter(|c| !c.is_whitespace() && !matches!(c, 'R' | '$')).collect();
        re!(r"^-?\d{1,12}(\.\d+)?$").is_match(&t).then(|| arredondar(&t)).flatten()
    })
}

fn arredondar(t: &str) -> Option<i64> {
    t.parse::<f64>().ok().filter(|v| v.abs() < 1e12).map(|v| (v * 100.0).round() as i64)
}

/// Primeira data "01/06/2026" do texto, em "2026-06-01".
fn data_br(s: &str) -> Option<String> {
    let m = re!(r"(\d{2})/(\d{2})/(\d{4})").captures(s)?;
    Some(format!("{}-{}-{}", &m[3], &m[2], &m[1])).filter(|d| crate::mes::ler(d).is_some())
}

/// Divide uma linha de CSV respeitando as aspas.
fn campos(linha: &str, separador: char) -> Vec<String> {
    let mut saida = vec![String::new()];
    let mut aspas = false;
    let mut letras = linha.chars().peekable();
    while let Some(c) = letras.next() {
        let atual = saida.last_mut().unwrap();
        match c {
            '"' if aspas && letras.peek() == Some(&'"') => {
                letras.next();
                atual.push('"');
            }
            '"' => aspas = !aspas,
            c if c == separador && !aspas => saida.push(String::new()),
            c => atual.push(c),
        }
    }
    saida
}

fn sem_acento(s: &str) -> String {
    s.nfd().filter(|c| !('\u{300}'..='\u{36f}').contains(c)).collect()
}

/// Tarifa, juros, seguro ou saque: vale conferir se é devido.
fn vale_conferir(descricao: &str) -> bool {
    let d = sem_acento(descricao).to_lowercase();
    // "Seguro" só no começo da palavra: PagSeguro é uma maquininha.
    re!(r"\bseguro|\biof\b|juros|\bmulta\b|\bmora\b|anuidade|tarifa|rotativo|encargo|parcelamento de fatura|\bsaque\b|cartao\s*protegido")
        .is_match(&d)
}
