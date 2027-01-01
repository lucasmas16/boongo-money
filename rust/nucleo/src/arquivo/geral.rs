//! Fatura de banco que o app não conhece. O Banco Central não define o formato do arquivo, mas obriga toda fatura a
//! trazer total, vencimento e o número de cada parcela (Resolução BCB 96/2021, art. 9º). Este leitor procura esses
//! dados e só aceita a leitura se a soma dos lançamentos for igual ao total impresso.
use super::{
    centavos, data_br,
    fatura::{juntar, mes_abreviado, tipo, tirar_parcela, Fatura, LinhaFatura, Origem, Tipo},
    sem_acento,
};

/// Qual dos valores da linha é o do lançamento: o último, depois do dólar e da cotação, ou o primeiro, antes do saldo.
#[derive(Clone, Copy)]
enum Coluna {
    Ultima,
    Primeira,
}

pub(super) fn ler(linhas: &[&str]) -> Option<Fatura> {
    let simples: Vec<String> = linhas.iter().map(|l| sem_acento(l).to_lowercase()).collect();
    if !simples.iter().any(|l| l.contains("fatura") || l.contains("cartao")) {
        return None;
    }
    let total = total(&simples)?;
    let vencimento = vencimento(&simples)?;
    [Coluna::Ultima, Coluna::Primeira].into_iter().find_map(|coluna| {
        let mut f = Fatura {
            banco: "outro",
            vencimento: Some(vencimento.clone()),
            total: Some(total),
            origem: Origem::Geral,
            ..Default::default()
        };
        f.citar_finais(&simples.join("\n"));
        lancamentos(&mut f, linhas, &simples, coluna);
        (f.linhas.iter().any(|l| l.tipo != Tipo::Pagamento) && f.soma() == total).then_some(f)
    })
}

/// O que vem depois do rótulo, na mesma linha ou nas duas seguintes.
fn depois<T>(simples: &[String], rotulo: &regex_lite::Regex, achar: impl Fn(&str) -> Option<T>) -> Option<T> {
    simples.iter().enumerate().find_map(|(i, l)| {
        rotulo.find_iter(l).find_map(|m| {
            // "Limite total" é outro valor.
            if l[..m.start()].trim_end().ends_with("limite") {
                return None;
            }
            achar(&l[m.end()..]).or_else(|| simples[i + 1..].iter().take(2).find_map(|l| achar(l)))
        })
    })
}

fn total(simples: &[String]) -> Option<i64> {
    let valor = |s: &str| centavos(re!(dinheiro!()).find(s)?.as_str()).filter(|v| *v > 0);
    let certo = re!(r"total (?:da |desta |dessa |de sua |da sua )?fatura|valor (?:total )?(?:da |desta )fatura|total a pagar|saldo devedor");
    depois(simples, certo, valor).or_else(|| {
        // "TOTAL 1.480,07" sozinho, sem dizer do quê.
        let m = simples.iter().find_map(|l| {
            re!(concat!(r"\btotal:? (?:r\$ ?)?(", dinheiro!(), ")"))
                .captures(l)
                .map(|m| m[1].to_string())
        })?;
        valor(&m)
    })
}

fn vencimento(simples: &[String]) -> Option<String> {
    depois(simples, re!(r"\b(?:venc\w*|vcto|vence em)\b"), data).or_else(|| depois(simples, re!(r"\bate\b"), data))
}

/// "12/01/2027", "20.03.2027" ou "05 de fevereiro de 2027".
fn data(s: &str) -> Option<String> {
    if let Some(m) = re!(r"\b(\d{2})[/.-](\d{2})[/.-](\d{4})\b").captures(s) {
        return data_br(&format!("{}/{}/{}", &m[1], &m[2], &m[3]));
    }
    let m = re!(r"\b(\d{1,2}) (?:de )?([a-z]{3})[a-z]*\.? (?:de )?(\d{4})\b").captures(s)?;
    data_br(&format!("{:0>2}/{}/{}", &m[1], mes_abreviado(&m[2])?, &m[3]))
}

fn lancamentos(f: &mut Fatura, linhas: &[&str], simples: &[String], coluna: Coluna) {
    // Dia e mês no começo, às vezes com o dia da semana antes e o ano depois.
    let comeco = re!(r"^(?:\S{3},? )?(\d{2})(?:[/.-](\d{2})| (?:de )?([A-Za-z]{3})[a-z]*\.?)(?:[/.-]\d{4}|[/.-]\d{2}| (?:de )?\d{4})?\s+(\D.*)$");
    let mut desta = true;
    for (l, s) in linhas.iter().zip(simples) {
        let achado = comeco.captures(l).and_then(|m| {
            let mm = m.get(2).map(|x| x.as_str().to_string()).or_else(|| mes_abreviado(&m[3]))?;
            Some((f.data(&m[1], &mm)?, m.get(4)?.as_str()))
        });
        let valores: Vec<_> = achado.as_ref().map(|(_, r)| re!(dinheiro!()).find_iter(r).collect()).unwrap_or_default();
        let (Some((data, resto)), Some(primeiro)) = (achado, valores.first()) else {
            // As parcelas das próximas faturas vêm listadas à parte.
            if s.contains("a vencer") || s.contains("futuras") || s.contains("proximas faturas") {
                desta = false;
            } else if s.contains("lancamentos") || s.contains("transacoes") || s.contains("compras") {
                desta = true;
            }
            continue;
        };
        if !desta {
            continue;
        }
        let v = match coluna {
            Coluna::Ultima => valores[valores.len() - 1],
            Coluna::Primeira => *primeiro,
        };
        let Some(valor) = centavos(v.as_str()).map(i64::abs) else { continue };
        let antes = resto[..v.start()].trim_end().trim_end_matches("R$").trim_end();
        // Crédito: "-10,00", "+ R$ 10,00", "10,00-" ou "10,00 C".
        let credito = v.as_str().starts_with('-') || antes.ends_with(['-', '−', '+']) || re!(r"^ ?(?:-|C\b)").is_match(&resto[v.end()..]);
        let nome = re!(r"(?:\s+(?:R\$|US\$|USD|EUR)|\s*[-−+])*\s*$")
            .replace(&resto[..primeiro.start()], "")
            .to_string();
        let (descricao, parcela) = tirar_parcela(
            &nome,
            re!(r"(?i)(?:^|\s)\(?(?:parc(?:ela)?\.? ?)?(\d{1,2}) ?(?:/|de) ?(\d{1,2})\)?(?:\s|$)"),
        )
        .filter(|(_, p)| p.is_some())
        .unwrap_or_else(|| (juntar(&nome), None));
        if descricao.is_empty() {
            continue;
        }
        let tipo = match tipo(&descricao) {
            Tipo::Pagamento => Tipo::Pagamento,
            _ if credito => Tipo::Estorno,
            t => t,
        };
        f.linhas.push(LinhaFatura {
            data: Some(data),
            descricao,
            valor: if credito || tipo == Tipo::Pagamento { -valor } else { valor },
            parcela,
            tipo,
            final_: None,
        });
    }
}
