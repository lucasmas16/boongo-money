//! Leitor de fatura Mercado Pago, portado de src/lib/statements/parsers.ts.
//! Convenção: despesa positiva, pagamento negativo.
use crate::dinheiro::ler_impresso;
use regex_lite::Regex;

#[derive(Debug, PartialEq)]
pub struct Item {
    pub data: String,
    pub descricao: String,
    pub valor: i64,
    pub parcela: Option<(u32, u32)>,
    pub cartao: Option<String>,
    pub pagamento: bool,
}

#[derive(Debug, Default)]
pub struct Fatura {
    pub vencimento: Option<String>,
    pub total: Option<i64>,
    pub itens: Vec<Item>,
}

impl Fatura {
    /// A soma das despesas bate com o total impresso?
    pub fn confere(&self) -> bool {
        let soma: i64 = self.itens.iter().filter(|i| !i.pagamento).map(|i| i.valor).sum();
        self.total == Some(soma)
    }
}

pub fn mercado_pago(texto: &str) -> Fatura {
    let re = |s: &str| Regex::new(s).expect("expressão fixa");
    let venc = re(r"(?:Vencimento:|Vence em)[\s\S]{0,80}?(\d{2})/(\d{2})/(\d{4})");
    let total = re(r"(?m)^\s*Total R\$ ?(\d{1,3}(?:\.\d{3})*,\d{2})");
    let secao = re(r"\[\*+(\d{4})\]");
    let linha_re = re(r"^(\d{2})/(\d{2}) (.+?)\s*(-?) ?R\$ ?(\d{1,3}(?:\.\d{3})*,\d{2})$");
    let parcela_re = re(r"(?i)\s*Parcela\s+(\d{1,2}) de (\d{1,2})$");

    let mut f = Fatura::default();
    let mut ref_ano_mes = None;
    if let Some(c) = venc.captures(texto) {
        f.vencimento = Some(format!("{}-{}-{}", &c[3], &c[2], &c[1]));
        ref_ano_mes = Some((c[3].parse::<i32>().unwrap_or(0), c[2].parse::<u32>().unwrap_or(0)));
    }
    f.total = total.captures(texto).and_then(|c| ler_impresso(&c[1]));

    let (mut dentro, mut cartao) = (false, None::<String>);
    for bruta in texto.lines() {
        let linha = bruta.split_whitespace().collect::<Vec<_>>().join(" ");
        if linha.contains("Movimentações na fatura") || linha.contains("Detalhes de consumo") {
            dentro = true;
            continue;
        }
        if !dentro {
            continue;
        }
        if let Some(c) = secao.captures(&linha) {
            cartao = Some(c[1].to_string());
            continue;
        }
        let Some(c) = linha_re.captures(&linha) else { continue };
        let Some(mut valor) = ler_impresso(&c[5]) else { continue };
        if &c[4] == "-" {
            valor = -valor;
        }
        let mut descricao = c[3].trim().to_string();
        let parcela = parcela_re.captures(&descricao).and_then(|p| Some((p[1].parse().ok()?, p[2].parse().ok()?)));
        if parcela.is_some() {
            descricao = parcela_re.replace(&descricao, "").into_owned();
        }
        let pagamento = descricao.to_lowercase().starts_with("pagamento da fatura");
        // Compra em mês posterior ao da fatura é do ano anterior.
        let ano = ref_ano_mes.map_or(0, |(a, m)| if c[2].parse::<u32>().unwrap_or(0) > m { a - 1 } else { a });
        f.itens.push(Item {
            data: format!("{ano}-{}-{}", &c[2], &c[1]),
            descricao,
            valor: if pagamento { -valor.abs() } else { valor },
            parcela,
            cartao: cartao.clone(),
            pagamento,
        });
    }
    f
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Mesmos dados fictícios de tools/test-mercadopago.mjs.
    #[test]
    fn layouts_antigo_e_novo() {
        for titulo in ["Movimentações na fatura", "Detalhes de consumo"] {
            let f = mercado_pago(&format!(
                "Mercado Pago\nVencimento: 20/10/2099\nTotal R$ 125,50\n{titulo}\nCartão Visa [************1234]\n\
                 12/09 LOJA EXEMPLO Parcela 2 de 27 R$ 100,00\n20/09 MERCADO EXEMPLO R$ 25,50\nTotal R$ 125,50\n\
                 {titulo}\nCartão Visa [************5678]\n21/09 Pagamento da fatura - R$ 80,00"
            ));
            assert_eq!(f.vencimento.as_deref(), Some("2099-10-20"));
            assert_eq!(f.itens.len(), 3);
            assert_eq!(
                f.itens[0],
                Item {
                    data: "2099-09-12".into(),
                    descricao: "LOJA EXEMPLO".into(),
                    valor: 10_000,
                    parcela: Some((2, 27)),
                    cartao: Some("1234".into()),
                    pagamento: false,
                }
            );
            assert_eq!((f.itens[2].valor, f.itens[2].cartao.as_deref()), (-8_000, Some("5678")));
            assert!(f.confere());
        }
    }
}
