//! OFX, o formato padrão de extratos e faturas (SGML 1.x e XML 2.x). Serve para qualquer banco.
use super::arredondar;

#[derive(Debug, Default)]
pub(super) struct Ofx {
    /// Fatura de cartão; se não, extrato de conta.
    pub cartao: bool,
    pub banco: Option<&'static str>,
    pub inicio: Option<String>,
    pub fim: Option<String>,
    pub saldo: Option<i64>,
    pub saldo_em: Option<String>,
    pub linhas: Vec<Linha>,
}

#[derive(Debug)]
pub(super) struct Linha {
    pub data: Option<String>,
    /// Negativo é saída.
    pub valor: i64,
    /// Identificador que o banco dá a cada lançamento.
    pub fitid: Option<String>,
    pub descricao: Option<String>,
    pub tipo: Option<String>,
}

/// Texto com uma cópia em maiúsculas, para procurar etiquetas sem depender da caixa.
#[derive(Clone, Copy)]
struct Trecho<'a> {
    texto: &'a str,
    alto: &'a str,
}

impl<'a> Trecho<'a> {
    fn corte(self, de: usize, ate: usize) -> Self {
        Self {
            texto: &self.texto[de..ate],
            alto: &self.alto[de..ate],
        }
    }
    /// Conteúdo do primeiro bloco `<NOME>…</NOME>` e o que vem depois dele.
    fn bloco(self, nome: &str) -> Option<(Self, Self)> {
        let (abre, fecha) = (format!("<{nome}>"), format!("</{nome}>"));
        let de = self.alto.find(&abre)? + abre.len();
        let ate = de + self.alto[de..].find(&fecha)?;
        Some((self.corte(de, ate), self.corte(ate + fecha.len(), self.alto.len())))
    }
    /// Valor de `<NOME>valor`, com ou sem etiqueta de fechamento.
    fn valor(self, nome: &str) -> Option<String> {
        let abre = format!("<{nome}>");
        let resto = self.texto[self.alto.find(&abre)? + abre.len()..].trim_start();
        let v = resto[..resto.find(['<', '\r', '\n']).unwrap_or(resto.len())].trim();
        (!v.is_empty()).then(|| {
            [("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&apos;", "'"), ("&amp;", "&")]
                .iter()
                .fold(v.to_string(), |t, (de, para)| t.replace(de, para))
        })
    }
}

/// "20261205120000.000[-3:BRT]" → "2026-12-05".
fn data(s: Option<String>) -> Option<String> {
    let s = s?;
    let m = re!(r"(\d{4})(\d{2})(\d{2})").captures(&s)?;
    Some(format!("{}-{}-{}", &m[1], &m[2], &m[3])).filter(|d| crate::mes::ler(d).is_some())
}

/// O padrão é ponto decimal, mas há bancos que usam vírgula.
fn valor(s: Option<String>) -> Option<i64> {
    let mut t: String = s?.chars().filter(|c| !c.is_whitespace()).collect();
    if t.contains(',') {
        t = t.replace('.', "").replace(',', ".");
    }
    arredondar(&t)
}

fn banco(org: Option<String>, codigo: Option<String>) -> Option<&'static str> {
    let org = super::sem_acento(&org.unwrap_or_default()).to_lowercase();
    if re!(r"nu\s*pagamentos|nubank").is_match(&org) {
        Some("nubank")
    } else if re!(r"intermedium|banco\s*inter\b").is_match(&org) {
        Some("inter")
    } else if org.contains("caixa") {
        Some("caixa")
    } else if re!(r"mercado\s*pago").is_match(&org) {
        Some("mercadopago")
    } else if org.contains("itau") {
        Some("itau")
    } else {
        match codigo?.trim_start_matches('0') {
            "260" => Some("nubank"),
            "77" => Some("inter"),
            "104" => Some("caixa"),
            "341" => Some("itau"),
            "323" => Some("mercadopago"),
            _ => None,
        }
    }
}

pub(super) fn ler(texto: &str) -> Option<Ofx> {
    let alto = texto.to_ascii_uppercase();
    let todo = Trecho { texto, alto: &alto };
    let corpo = todo.corte(alto.find("<OFX>")?, alto.len());
    let tem = |a: &str| corpo.alto.contains(a);
    let cartao = tem("<CREDITCARDMSGSRSV1") || tem("<CCSTMTRS");
    if !cartao && !tem("<BANKMSGSRSV1") && !tem("<STMTRS") {
        return None;
    }
    let quem = corpo.bloco("SONRS").map_or(corpo, |b| b.0);
    let mut o = Ofx {
        cartao,
        banco: banco(quem.valor("ORG"), quem.valor("FID")),
        ..Default::default()
    };
    if let Some((s, _)) = corpo.bloco("LEDGERBAL") {
        o.saldo = valor(s.valor("BALAMT"));
        o.saldo_em = data(s.valor("DTASOF"));
    }
    if let Some((mut lista, _)) = corpo.bloco("BANKTRANLIST") {
        o.inicio = data(lista.valor("DTSTART"));
        o.fim = data(lista.valor("DTEND"));
        while let Some((l, resto)) = lista.bloco("STMTTRN") {
            lista = resto;
            let Some(valor) = valor(l.valor("TRNAMT")) else { continue };
            o.linhas.push(Linha {
                data: data(l.valor("DTPOSTED")),
                valor,
                fitid: l.valor("FITID"),
                descricao: l.valor("MEMO").or_else(|| l.valor("NAME")),
                tipo: l.valor("TRNTYPE").map(|t| t.to_uppercase()),
            });
        }
    }
    Some(o)
}
