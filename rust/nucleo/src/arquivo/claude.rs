//! Fatura que nenhum leitor entendeu, lida com a ajuda do Claude. Ele só aponta o que é cada linha; aqui se confere
//! se cada valor, data e parcela está mesmo no arquivo e se a soma fecha com o total. O que não estiver é recusado.
use super::{
    centavos, data_br,
    fatura::{juntar, mes_abreviado, Fatura, LinhaFatura, Origem, Tipo},
    sem_acento,
};
use crate::dinheiro::formatar;

/// Um lançamento apontado pelo Claude, com os textos como estão impressos.
#[derive(Clone, Debug, PartialEq)]
pub struct Citado {
    /// Linha em que está o valor, a partir de 1.
    pub linha: usize,
    pub tipo: Tipo,
    /// "DD/MM"
    pub data: Option<String>,
    pub descricao: String,
    pub valor: String,
    /// "3/8"
    pub parcela: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Resposta {
    /// "DD/MM/AAAA"
    pub vencimento: String,
    pub total: String,
    pub total_linha: usize,
    /// Total da fatura anterior e a linha dele, quando vem entre os lançamentos.
    pub anterior: Option<(String, usize)>,
    pub lancamentos: Vec<Citado>,
}

/// As mesmas linhas para quem envia e para quem confere, porque a resposta cita o número delas.
fn uteis(texto: &str) -> Vec<&str> {
    texto.lines().filter(|l| !l.trim().is_empty()).collect()
}

/// O texto que sai daqui, com as linhas numeradas.
pub fn preparar(texto: &str, dono: &str) -> Vec<String> {
    cobrir(&uteis(texto), dono)
        .iter()
        .enumerate()
        .map(|(i, l)| format!("{}| {l}", i + 1))
        .collect()
}

/// As linhas sem documento, número de cartão, contato nem endereço. `dono` é o nome do cofre.
fn cobrir(linhas: &[&str], dono: &str) -> Vec<String> {
    let simples = |s: &str| sem_acento(s).to_lowercase();
    let nome: Vec<String> = simples(dono).split_whitespace().filter(|p| p.len() > 2).map(String::from).collect();
    let esconder = |(i, l): (usize, &&str)| {
        let s = simples(l);
        let palavras: Vec<&str> = s.split(|c: char| !c.is_alphanumeric()).collect();
        let do_dono = nome.len() > 1 && nome.iter().all(|n| palavras.contains(&n.as_str()));
        let pessoal = re!(
            r"^\s*(?:ola\b|client|titular|nome\b|sra?\b|prezad|endereco|rua |av\.? |avenida |travessa |alameda |rodovia )|\bcep\b|\b\d{5}-\d{3}\b"
        );
        let util = re!(concat!(
            dinheiro!(),
            r"|\b\d{1,2}[/.]\d{2}\b|\b\d{1,2} (?:de )?[a-z]{3,9} (?:de )?\d{4}\b"
        ))
        .is_match(&s);
        if !util && (do_dono || pessoal.is_match(&s)) {
            // Com o número, o Claude consegue dizer qual linha coberta é o nome da compra.
            return format!("[oculto {}]", i + 1);
        }
        let marcas = [
            (re!(r"[\w.+-]+@[\w-]+\.[\w.-]+"), "[email]"),
            (re!(r"\b\d{2}\.\d{3}\.\d{3}/\d{4}-\d{2}\b"), "[documento]"),
            (re!(r"[\d*xX•]{3}\.[\d*xX•]{3}\.[\d*xX•]{3}-[\d*xX•]{2}"), "[documento]"),
            (re!(r"(?:[\d*xX•]{4}[ .-]?){2,3}[\d*xX•]{3,4}"), "[cartão]"),
            (re!(r"[*•]{2,} ?\d{4}\b"), "[cartão]"),
            (re!(r"(?i)\bfinal \d{4}\b"), "final [cartão]"),
            (re!(r"\(?\b\d{2}\)? ?9?\d{4}-\d{4}\b"), "[telefone]"),
            (re!(r"\d{5}\.\d{5,6}|\d{7,}"), "[número]"),
        ];
        let l = marcas.iter().fold(l.to_string(), |t, (r, por)| r.replace_all(&t, *por).into_owned());
        if !do_dono {
            return l;
        }
        let partes = l.split_inclusive(|c: char| !c.is_alphanumeric()).map(|p| {
            let palavra = p.trim_end_matches(|c: char| !c.is_alphanumeric());
            if nome.contains(&simples(palavra)) {
                p.replacen(palavra, "[nome]", 1)
            } else {
                p.to_string()
            }
        });
        partes.collect()
    };
    linhas.iter().enumerate().map(|l| esconder(l).trim().to_string()).collect()
}

/// A máscara pode cobrir o nome de uma loja, como "RUA DO PAO". O Claude devolve a marca, e o nome sai do texto original.
/// Só vale perto do valor: na mesma linha, nas três de cima ou na de baixo.
fn descobrir(dita: &str, linhas: &[&str], cobertas: &[String], n: usize) -> Option<String> {
    let i = n - 1;
    let perto = (0..=3).filter_map(|x| i.checked_sub(x)).chain([i + 1]);
    for k in perto.filter(|k| *k < linhas.len()) {
        let (real, coberta) = (juntar(linhas[k]), juntar(&cobertas[k]));
        let Some(p) = coberta.find(dita).filter(|_| real != coberta) else {
            continue;
        };
        // O que há antes e depois da marca é igual nos dois textos.
        let nome = real.strip_prefix(&coberta[..p]).and_then(|r| r.strip_suffix(&coberta[p + dita.len()..]));
        if let Some(nome) = nome {
            return Some(juntar(nome));
        }
    }
    None
}

/// Dia e mês impressos, com o número da linha.
fn dias(linhas: &[&str]) -> Vec<(usize, u32, u32)> {
    let mut v = vec![];
    for (i, l) in linhas.iter().enumerate() {
        let l = sem_acento(l).to_lowercase();
        for m in re!(r"\b(\d{1,2})[/.-](\d{1,2})\b").captures_iter(&l) {
            v.push((i + 1, m[1].parse().unwrap_or(0), m[2].parse().unwrap_or(0)));
        }
        for m in re!(r"\b(\d{1,2})[ /-](?:de )?([a-z]{3})").captures_iter(&l) {
            if let Some(mm) = mes_abreviado(&m[2]) {
                v.push((i + 1, m[1].parse().unwrap_or(0), mm.parse().unwrap_or(0)));
            }
        }
    }
    v
}

/// O valor sem o sinal, que cada banco escreve de um jeito: "+ R$ 10,00", "−R$ 10,00", "10,00 C".
fn valor_impresso(s: &str) -> Option<i64> {
    let mut m = re!(dinheiro!()).find_iter(s);
    let v = centavos(m.next()?.as_str())?;
    m.next().is_none().then_some(v.abs())
}

fn dois_numeros(s: &str) -> Option<(u32, u32)> {
    let (a, b) = s.trim().split_once('/')?;
    Some((a.trim().parse().ok()?, b.trim().parse().ok()?))
}

/// Monta a fatura com o que o Claude apontou, usando só o que está escrito em `texto`. O erro é para a pessoa.
pub fn montar(texto: &str, dono: &str, banco: &'static str, r: &Resposta) -> Result<Fatura, String> {
    let linhas = uteis(texto);
    let cobertas = cobrir(&linhas, dono);
    let trecho = |n: usize, antes: usize, depois: usize| linhas[(n - 1).saturating_sub(antes)..(n + depois).min(linhas.len())].join(" ");
    let impresso = |n: usize, v: i64| {
        let l = n.checked_sub(1).and_then(|i| linhas.get(i)).copied().unwrap_or_default();
        let valores = re!(dinheiro!()).find_iter(l).filter_map(|m| centavos(m.as_str()));
        valores.filter(|x| x.abs() == v).count()
    };
    let dias = dias(&linhas);
    let nao = |o_que: &str| format!("O Claude não encontrou {o_que} nesta fatura. Nada foi aproveitado.");

    let total = valor_impresso(&r.total).filter(|v| *v > 0 && impresso(r.total_linha, *v) > 0);
    let rotulo = |n| re!(r"total|fatura|pagar|saldo|valor").is_match(&trecho(n, 2, 0).to_lowercase());
    let total = total.filter(|_| rotulo(r.total_linha)).ok_or_else(|| nao("o total"))?;
    let vencimento = data_br(&r.vencimento)
        .filter(|d| crate::mes::ler(d).is_some_and(|(_, m, d)| dias.iter().any(|x| (x.1, x.2) == (d, m))))
        .ok_or_else(|| nao("o vencimento"))?;
    let mut f = Fatura {
        banco,
        vencimento: Some(vencimento),
        total: Some(total),
        origem: Origem::Claude,
        ..Default::default()
    };
    f.citar_finais(texto);
    let mut usados: Vec<(usize, i64)> = vec![];
    for c in &r.lancamentos {
        let valor = valor_impresso(&c.valor);
        let Some(valor) = valor.filter(|v| usados.iter().filter(|u| **u == (c.linha, *v)).count() < impresso(c.linha, *v)) else {
            return Err("O Claude citou um valor que não está na fatura. Nada foi aproveitado.".into());
        };
        usados.push((c.linha, valor));
        // "Saldo restante R$ 0,00" não é gasto.
        if valor == 0 {
            continue;
        }
        let dia = c.data.as_deref().and_then(dois_numeros);
        let dia = dia.filter(|d| dias.iter().any(|x| x.0 <= c.linha + 1 && (x.1, x.2) == *d));
        let perto = trecho(c.linha, 3, 1);
        // A parcela pode vir abaixo do nome, que vem abaixo do valor.
        let numeros: Vec<u32> = trecho(c.linha, 3, 2)
            .split(|c: char| !c.is_ascii_digit())
            .filter_map(|n| n.parse().ok())
            .collect();
        let parcela = c.parcela.as_deref().and_then(dois_numeros).filter(|p| {
            let vezes = numeros.windows(2).filter(|w| (w[0], w[1]) == *p).count();
            // "10/12" pode ser só a data da compra.
            (1..=p.1).contains(&p.0) && vezes > usize::from(dia == Some(*p))
        });
        let so_letras = |s: &str| sem_acento(s).to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect::<String>();
        let (dita, escrito) = (juntar(&c.descricao), so_letras(&perto));
        let coberto = dita.contains('[').then(|| descobrir(&dita, &linhas, &cobertas, c.linha)).flatten();
        let descricao = if let Some(nome) = coberto {
            nome
        } else if !so_letras(&dita).is_empty() && dita.split_whitespace().all(|p| escrito.contains(&so_letras(p))) {
            dita
        } else {
            juntar(&re!(concat!(r"(?:R\$ ?)?", dinheiro!())).replace_all(linhas[c.linha - 1], ""))
        };
        f.linhas.push(LinhaFatura {
            data: dia.and_then(|(d, m)| f.data(&format!("{d:02}"), &format!("{m:02}"))),
            descricao: if descricao.is_empty() { "Sem descrição".into() } else { descricao },
            valor: if matches!(c.tipo, Tipo::Pagamento | Tipo::Estorno) {
                -valor
            } else {
                valor
            },
            parcela,
            tipo: c.tipo,
            final_: None,
        });
    }
    if f.linhas.iter().all(|l| l.tipo == Tipo::Pagamento) {
        return Err(nao("compras"));
    }
    // O que sobrou da fatura anterior só entra se for o que falta para fechar: em alguns bancos é só informação.
    let anterior = r.anterior.as_ref().and_then(|(v, n)| {
        let v = valor_impresso(v).filter(|v| impresso(*n, *v) > 0)?;
        trecho(*n, 2, 0).to_lowercase().contains("anterior").then_some(v)
    });
    if let Some(v) = anterior.filter(|_| f.soma() != total) {
        let mut com_saldo = f.clone();
        com_saldo.cobrar_saldo(v);
        if com_saldo.soma() == total {
            f = com_saldo;
        }
    }
    if f.soma() != total {
        return Err(format!(
            "O Claude leu {}, mas o total da fatura é {}. Nada foi aproveitado.",
            formatar(f.soma()),
            formatar(total)
        ));
    }
    Ok(f)
}
