//! Fatura de cartão. Despesa é positiva; pagamento, estorno e crédito são negativos.
use super::{campos, centavos, centavos_flexivel, data_br, ofx::Ofx, sem_acento, vale_conferir};
use crate::mes;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Tipo {
    Compra,
    /// Pagamento da fatura anterior: fica fora da soma.
    Pagamento,
    Encargo,
    Estorno,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LinhaFatura {
    pub data: Option<String>,
    pub descricao: String,
    pub valor: i64,
    /// (número, total)
    pub parcela: Option<(u32, u32)>,
    pub tipo: Tipo,
    /// Final do cartão físico ou virtual, quando a fatura separa.
    pub final_: Option<String>,
}

impl LinhaFatura {
    /// Juros, tarifa, seguro ou saque.
    pub fn conferir(&self) -> bool {
        self.valor != 0 && (self.tipo == Tipo::Encargo || vale_conferir(&self.descricao))
    }
}

/// Quem entendeu o arquivo.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Origem {
    /// O leitor do banco, ou um OFX ou CSV.
    #[default]
    Banco,
    /// Banco desconhecido, lido pelo que toda fatura traz.
    Geral,
    Claude,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Fatura {
    pub banco: &'static str,
    /// Finais de cartão citados.
    pub finais: Vec<String>,
    pub vencimento: Option<String>,
    pub total: Option<i64>,
    pub limite: Option<i64>,
    pub disponivel: Option<i64>,
    pub melhor_dia: Option<u32>,
    pub fechamento: Option<u32>,
    pub linhas: Vec<LinhaFatura>,
    pub origem: Origem,
}

impl Fatura {
    fn nova(banco: &'static str) -> Self {
        Self { banco, ..Default::default() }
    }
    /// Mês do vencimento, se o arquivo trouxer.
    pub fn mes(&self) -> Option<&str> {
        self.vencimento.as_deref().map(|v| &v[..7])
    }
    /// Tudo o que foi cobrado, sem os pagamentos.
    pub fn soma(&self) -> i64 {
        self.linhas.iter().filter(|l| l.tipo != Tipo::Pagamento).map(|l| l.valor).sum()
    }
    /// O que ficou da fatura anterior depois dos pagamentos também é cobrado nesta. Pago a mais, vira crédito.
    pub(super) fn cobrar_saldo(&mut self, anterior: i64) {
        let pagos: i64 = self.linhas.iter().filter(|l| l.tipo == Tipo::Pagamento).map(|l| l.valor).sum();
        let valor = anterior + pagos;
        if valor != 0 {
            self.linhas.push(LinhaFatura {
                data: None,
                descricao: "Saldo da fatura anterior".into(),
                valor,
                parcela: None,
                tipo: if valor < 0 { Tipo::Estorno } else { Tipo::Compra },
                final_: None,
            });
        }
    }
    /// O final do cartão, quando só há um.
    pub fn final_unico(&self) -> Option<&str> {
        match self.finais.as_slice() {
            [f] => Some(f),
            _ => None,
        }
    }
    pub(super) fn citar(&mut self, final_: &str) {
        if !self.finais.iter().any(|f| f == final_) {
            self.finais.push(final_.into());
        }
    }
    /// Todo "final 1234" ou "**** 1234" do texto.
    pub(super) fn citar_finais(&mut self, texto: &str) {
        for m in re!(r"(?i)(?:final |\*{4} ?)(\d{4})\b").captures_iter(texto) {
            self.citar(&m[1]);
        }
    }
    /// "DD/MM" sem ano: mês maior que o da fatura é do ano anterior.
    pub(super) fn data(&self, dia: &str, mm: &str) -> Option<String> {
        let referencia = self.mes()?;
        let ano: i32 = referencia[..4].parse().ok()?;
        Some(format!("{:04}-{mm}-{dia}", if mm > &referencia[5..] { ano - 1 } else { ano })).filter(|d| mes::ler(d).is_some())
    }
    /// Dia em que a fatura fecha; a partir do dia seguinte, a compra cai na próxima.
    fn fecha_em(&mut self, data: &str) {
        self.fechamento = mes::ler(data).map(|d| d.2);
        self.melhor_dia = mes::ler(&mes::vizinho(data, 1)).map(|d| d.2);
    }
}

pub(super) fn tipo(descricao: &str) -> Tipo {
    let limpo = sem_acento(descricao).to_uppercase();
    let d: String = limpo.split_whitespace().collect();
    // "PGTO BOLETO" é um boleto pago com o cartão: despesa, e não pagamento da fatura.
    let pgto = d.match_indices("PGTO").any(|(i, _)| !d[i + 4..].starts_with("BOLETO"));
    if (d.contains("PAGAMENTO") || pgto) && !d.contains("PAGAMENTOS*") {
        return Tipo::Pagamento;
    }
    if d.starts_with("ESTORNO") || d.contains("AJUSTECRED") {
        return Tipo::Estorno;
    }
    let palavra = limpo.split(|c: char| !c.is_alphanumeric()).any(|p| matches!(p, "MORA" | "MULTA"));
    let encargo = ["JUROS", "IOFDE", "ANUIDADE", "TARIFA", "ENCARGO", "ROTATIVO"]
        .iter()
        .any(|t| d.contains(t));
    if d == "IOF" || encargo || palavra {
        Tipo::Encargo
    } else {
        Tipo::Compra
    }
}

/// No Nubank, no Itaú e no Mercado Pago, o crédito que não é pagamento vem escrito como estorno.
fn pelo_comeco(descricao: &str) -> Tipo {
    let d = descricao.to_lowercase();
    if d.starts_with("pagamento") {
        Tipo::Pagamento
    } else if d.starts_with("estorno") {
        Tipo::Estorno
    } else {
        tipo(descricao)
    }
}

type Parcela = Option<(u32, u32)>;

/// Tira da descrição o trecho que casa com `r`, cujos dois grupos são o número e o total.
pub(super) fn tirar_parcela(descricao: &str, r: &regex_lite::Regex) -> Option<(String, Parcela)> {
    let m = r.captures(descricao)?;
    let (num, total) = (m[1].parse().ok()?, m[2].parse().ok()?);
    let todo = m.get(0)?;
    let resto = format!("{} {}", &descricao[..todo.start()], &descricao[todo.end()..]);
    Some((juntar(&resto), (1..=total).contains(&num).then_some((num, total))))
}

pub(super) fn juntar(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// "- Parcela 1/6" ou "- 02/10" no fim.
fn parcela_no_fim(descricao: &str) -> (String, Parcela) {
    tirar_parcela(descricao, re!(r"(?i)\s*-?\s*Parcela\s+(\d{1,2})/(\d{1,2})\s*$"))
        .or_else(|| tirar_parcela(descricao, re!(r"\s*-\s*(\d{1,2})/(\d{1,2})\s*$")))
        .unwrap_or_else(|| (descricao.trim().to_string(), None))
}

pub(super) fn de_ofx(o: Ofx) -> Fatura {
    let mut f = Fatura::nova(o.banco.unwrap_or("outro"));
    for l in o.linhas {
        let (descricao, parcela) = parcela_no_fim(l.descricao.as_deref().unwrap_or("Lançamento"));
        let tipo = match l.valor > 0 {
            true if descricao.to_lowercase().contains("pagamento") => Tipo::Pagamento,
            true => Tipo::Estorno,
            // Débito nunca é pagamento da fatura.
            false => Some(tipo(&descricao)).filter(|t| *t != Tipo::Pagamento).unwrap_or(Tipo::Compra),
        };
        f.linhas.push(LinhaFatura {
            data: l.data,
            descricao,
            // No OFX, a compra vem negativa.
            valor: -l.valor,
            parcela,
            tipo,
            final_: None,
        });
    }
    f.total = Some(f.soma());
    f
}

/// CSV do Nubank: "date,title,amount", às vezes com "category".
pub(super) fn de_csv(linhas: &[&str]) -> Option<Fatura> {
    let cabecalho: Vec<String> = campos(linhas.first()?, ',').iter().map(|c| c.trim().to_lowercase()).collect();
    let coluna = |nome: &str| cabecalho.iter().position(|c| c == nome);
    let (data, titulo, quanto) = (coluna("date")?, coluna("title")?, coluna("amount")?);
    let mut f = Fatura::nova("nubank");
    for l in &linhas[1..] {
        let c = campos(l, ',');
        let (Some(data), Some(titulo), Some(valor)) = (c.get(data), c.get(titulo), c.get(quanto).and_then(|v| centavos_flexivel(v))) else {
            continue;
        };
        let (descricao, parcela) = parcela_no_fim(titulo);
        f.linhas.push(LinhaFatura {
            data: Some(data.trim().to_string()).filter(|d| mes::ler(d).is_some()),
            tipo: pelo_comeco(&descricao),
            descricao,
            valor,
            parcela,
            final_: None,
        });
    }
    f.total = Some(f.soma());
    Some(f)
}

pub(super) fn de_pdf(linhas: &[&str]) -> Option<Fatura> {
    let texto = linhas.join("\n");
    let t = texto.to_lowercase();
    let tem = |p: &str| t.contains(p);
    let data_do_nubank = re!(r"fatura \d{2} (jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez) \d{4}").is_match(&t);
    let leitores: [(bool, fn(&[&str], &str) -> Fatura); 5] = [
        (tem("cartões caixa") || tem("cartoes caixa"), caixa),
        (tem("pontos loop") || tem("bancointer") || tem("banco inter"), inter),
        (tem("mercado pago"), mercado_pago),
        (tem("nubank") || data_do_nubank, nubank),
        (tem("itaú") || tem("itau unibanco"), itau),
    ];
    // Uma compra pode citar outro banco ("Mercado Pago *Loja"): vale o leitor cuja soma bate com o total.
    let mut lidas: Vec<Fatura> = leitores
        .iter()
        .filter(|(citado, _)| *citado)
        .map(|(_, ler)| {
            let mut f = ler(linhas, &texto);
            f.linhas.retain(|l| !l.descricao.is_empty());
            f
        })
        .filter(|f| !f.linhas.is_empty())
        .collect();
    let certa = lidas.iter().position(|f| f.total.is_some_and(|t| (t - f.soma()).abs() <= 1));
    if certa.is_none() {
        if let Some(f) = super::geral::ler(linhas) {
            return Some(f);
        }
    }
    (!lidas.is_empty()).then(|| lidas.swap_remove(certa.unwrap_or(0)))
}

// ---------- Peças dos PDFs ----------

/// Primeiro "R$ valor" na linha que contém `rotulo` ou nas `depois` seguintes.
fn perto(linhas: &[&str], rotulo: &str, depois: usize) -> Option<i64> {
    let i = linhas.iter().position(|l| l.contains(rotulo))?;
    linhas[i..].iter().take(depois + 1).find_map(|l| em_reais(l))
}

fn em_reais(l: &str) -> Option<i64> {
    centavos(&re!(concat!(r"R\$ ?(", dinheiro!(), ")")).captures(l)?[1])
}

/// "R$ 12,34" no fim da linha e o texto até ele. `credito` são os sinais que, naquele banco, tiram do total.
fn valor_no_fim<'a>(resto: &'a str, credito: &str) -> Option<(&'a str, i64)> {
    let m = re!(concat!(r"([−+-]?) ?R\$ ?(", dinheiro!(), r")\s*$")).captures(resto)?;
    let v = centavos(&m[2])?;
    Some((
        resto[..m.get(0)?.start()].trim(),
        if !m[1].is_empty() && credito.contains(&m[1]) { -v.abs() } else { v },
    ))
}

pub(super) fn mes_abreviado(m: &str) -> Option<String> {
    let nomes = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
    let m = m.to_lowercase();
    nomes.iter().position(|n| *n == m).map(|i| format!("{:02}", i + 1))
}

fn nubank(linhas: &[&str], texto: &str) -> Fatura {
    let mut f = Fatura::nova("nubank");
    if let Some(m) = re!(r"FATURA (\d{2}) ([A-Z]{3}) (\d{4})").captures(texto) {
        f.vencimento = mes_abreviado(&m[2])
            .map(|mm| format!("{}-{mm}-{}", &m[3], &m[1]))
            .filter(|d| mes::ler(d).is_some());
    }
    f.total = perto(linhas, "Pagamento total da fatura", 2);
    if let Some(m) = re!(concat!(r"Limite total R\$ ?(", dinheiro!(), r") R\$ ?(", dinheiro!(), ")")).captures(texto) {
        f.disponivel = centavos(&m[2]);
        f.limite = centavos(&m[1]).zip(f.disponivel).map(|(usado, livre)| usado + livre);
    }
    for l in linhas.iter().skip_while(|l| !l.starts_with("TRANSAÇÕES DE ")) {
        let Some(m) = re!(r"^(\d{2}) ([A-Z]{3})\b(.*)$").captures(l) else {
            continue;
        };
        let Some(mm) = mes_abreviado(&m[2]) else { continue };
        let mut resto = m.get(3).unwrap().as_str().trim();
        let final_ = re!(r"^•+ ?(\d{4})\s+")
            .captures(resto)
            .map(|c| (c[1].to_string(), c.get(0).unwrap().end()));
        if let Some((n, fim)) = &final_ {
            f.citar(n);
            resto = &resto[*fim..];
        }
        let Some((descricao, valor)) = valor_no_fim(resto, "−-") else {
            continue;
        };
        let (descricao, parcela) = parcela_no_fim(descricao);
        if valor == 0 && descricao.to_lowercase().starts_with("saldo restante") {
            continue;
        }
        f.linhas.push(LinhaFatura {
            data: f.data(&m[1], &mm),
            tipo: pelo_comeco(&descricao),
            descricao,
            valor,
            parcela,
            final_: final_.map(|c| c.0),
        });
    }
    f
}

fn caixa(linhas: &[&str], texto: &str) -> Fatura {
    let mut f = Fatura::nova("caixa");
    if let Some(i) = linhas.iter().position(|l| l.trim() == "VENCIMENTO") {
        f.vencimento = linhas[i + 1..].iter().take(3).find_map(|l| data_br(l));
    }
    f.total = perto(linhas, "VALOR TOTAL DESTA FATURA", 3);
    f.limite = re!(concat!(r"(?m)^TOTAL R\$ ?(", dinheiro!(), ")"))
        .captures(texto)
        .and_then(|m| centavos(&m[1]));
    f.disponivel = re!(concat!(r"DISPONIVEL R\$ ?(", dinheiro!(), ")"))
        .captures(texto)
        .and_then(|m| centavos(&m[1]));
    if let Some(d) = texto.split("Melhor data para compra: ").nth(1).and_then(|t| data_br(t.get(..10)?)) {
        f.fecha_em(&mes::vizinho(&d, -1));
    }
    let mut final_ = None;
    let mut anterior = None;
    for l in linhas {
        if let Some(m) = re!(r"\(Cartão (\d{4})\)").captures(l) {
            f.citar(&m[1]);
            final_ = Some(m[1].to_string());
        }
        // A coluna da esquerda vem grudada na mesma linha: a compra pode começar no meio.
        // O valor termina em D (débito) ou C (crédito).
        let com_valor = re!(concat!("(", dinheiro!(), r")([DC])\b"));
        let achado = re!(r"(\d{2})/(\d{2}) ").captures_iter(l).find_map(|d| {
            let resto = &l[d.get(0)?.end()..];
            com_valor.captures(resto).map(|v| (f.data(&d[1], &d[2]), resto, v))
        });
        // A anuidade vem sem data: "ANUIDADE DIFERENCIADA TIT 02/ 12 84,00D".
        let sem_data = achado.is_none();
        let achado = achado.or_else(|| {
            let resto = &l[l.find("ANUIDADE")?..];
            com_valor.captures(resto).map(|v| (None, resto, v))
        });
        let Some((data, resto, v)) = achado else { continue };
        let Some(mut valor) = centavos(&v[1]) else { continue };
        if &v[2] == "C" {
            valor = -valor;
        }
        // Cartão isento traz "ANUIDADE 0,00D".
        if sem_data && valor == 0 {
            continue;
        }
        let descricao = resto[..v.get(0).unwrap().start()].trim();
        if descricao.to_uppercase().contains("TOTAL DA FATURA ANTERIOR") {
            anterior = Some(valor);
            continue;
        }
        let parcela = if sem_data {
            re!(r"\b(\d{2})/ ?(\d{2})$")
        } else {
            re!(r"\b(\d{2}) DE (\d{2})\b")
        };
        let (descricao, parcela) = tirar_parcela(descricao, parcela).unwrap_or_else(|| (descricao.to_string(), None));
        let tipo = match valor < 0 {
            true if descricao.to_uppercase().contains("PAGAMENTO") => Tipo::Pagamento,
            true => Tipo::Estorno,
            false => tipo(&descricao),
        };
        f.linhas.push(LinhaFatura {
            data,
            descricao,
            valor,
            parcela,
            tipo,
            final_: final_.clone(),
        });
    }
    if let Some(v) = anterior {
        f.cobrar_saldo(v);
    }
    f
}

fn inter(linhas: &[&str], texto: &str) -> Fatura {
    let mut f = Fatura::nova("inter");
    let colado = texto.replace(' ', "");
    // O rodapé repete número do cartão, vencimento e total: "0000****0000 01/01/2099 R$ 1.234,56".
    if let Some(m) = re!(concat!(r"\d{4}\*{4}\d{4}(\d{2}/\d{2}/\d{4})R\$?(", dinheiro!(), ")")).captures(&colado) {
        f.vencimento = data_br(&m[1]);
        f.total = centavos(&m[2]);
    }
    if f.vencimento.is_none() {
        if let Some(i) = linhas.iter().position(|l| l.contains("Data de Vencimento")) {
            f.vencimento = linhas[i..].iter().take(3).find_map(|l| data_br(l));
        }
    }
    f.limite = perto(linhas, "Limite de crédito total", 3);
    // O primeiro par "Utilizado: Disponível:" é o do cartão todo.
    if let Some(i) = linhas.iter().position(|l| l.contains("Utilizado:") && l.contains("Disponível:")) {
        let par = re!(concat!(r"R\$ ?", dinheiro!(), r"\s+R\$ ?(", dinheiro!(), ")"));
        f.disponivel = linhas[i + 1..].iter().take(3).find_map(|l| centavos(&par.captures(l)?[1]));
    }
    if let Some(d) = re!(r"Data de corte:\s*(\d{2}/\d{2}/\d{4})").captures(texto).and_then(|m| data_br(&m[1])) {
        f.fecha_em(&d);
    }
    for m in re!(r"\d{4}\*{4}(\d{4})").captures_iter(&colado) {
        f.citar(&m[1]);
    }
    let mut final_ = None;
    for l in linhas {
        let junto: String = l.split_whitespace().collect();
        if let Some(m) = re!(r"^CARTÃO\d{4}\*{4}(\d{4})$").captures(&junto) {
            final_ = Some(m[1].to_string());
            continue;
        }
        let Some(m) = re!(r"^(\d{2}) de (\w{3})\.? (?:de )?(\d{4})\s+(.+)$").captures(l) else {
            continue;
        };
        let Some(mm) = mes_abreviado(&m[2]) else { continue };
        // No Inter, o "-" só separa o texto do valor; crédito vem com "+".
        let Some((descricao, valor)) = valor_no_fim(m.get(4).unwrap().as_str(), "+") else {
            continue;
        };
        let descricao = descricao.trim_end_matches(['-', '–']);
        let (descricao, parcela) =
            tirar_parcela(descricao, re!(r"(?i)\(Parcela\s+(\d{1,2}) de (\d{1,2})\)")).unwrap_or_else(|| (juntar(descricao), None));
        // Crédito não abate o total desta fatura no Inter: o banco soma os débitos e tira só o valor antecipado.
        let tipo = if valor < 0 { Tipo::Pagamento } else { tipo(&descricao) };
        f.linhas.push(LinhaFatura {
            data: Some(format!("{}-{mm}-{}", &m[3], &m[1])).filter(|d| mes::ler(d).is_some()),
            descricao,
            valor: if tipo == Tipo::Pagamento { -valor.abs() } else { valor },
            parcela,
            tipo,
            final_: final_.clone(),
        });
    }
    let antecipado = re!(concat!(r"Valor antecipado\s+R\$ ?(", dinheiro!(), ")"))
        .captures(texto)
        .and_then(|m| centavos(&m[1]));
    if let Some(v) = antecipado.filter(|v| *v > 0) {
        f.linhas.push(LinhaFatura {
            data: None,
            descricao: "Valor antecipado (desconto da fatura)".into(),
            valor: -v,
            parcela: None,
            tipo: Tipo::Estorno,
            final_: None,
        });
    }
    f
}

fn mercado_pago(linhas: &[&str], texto: &str) -> Fatura {
    let mut f = Fatura::nova("mercadopago");
    f.vencimento = re!(r"Vencimento: (\d{2}/\d{2}/\d{4})")
        .captures(texto)
        .or_else(|| re!(r"Vence em\b[\s\S]{0,80}?(\d{2}/\d{2}/\d{4})").captures(texto))
        .and_then(|m| data_br(&m[1]));
    f.total = re!(concat!(r"(?m)^Total R\$ ?(", dinheiro!(), ")"))
        .captures(texto)
        .and_then(|m| centavos(&m[1]));
    // "Total a pagar Vence em Limite total" e, embaixo, "01/01/2099 R$ 10.000,00".
    if let Some(i) = linhas.iter().position(|l| l.contains("Limite total")) {
        f.limite = linhas[i + 1..].iter().take(2).filter(|l| l.contains('/')).find_map(|l| em_reais(l));
    }
    let secao = |l: &str| {
        let l = l.to_lowercase();
        l.contains("movimentações na fatura") || l.contains("detalhes de consumo")
    };
    let cartao = re!(r"\[\*+(\d{4})\]");
    for m in cartao.captures_iter(texto) {
        f.citar(&m[1]);
    }
    let mut final_ = None;
    for l in linhas.iter().skip_while(|l| !secao(l)) {
        if let Some(m) = cartao.captures(l) {
            final_ = Some(m[1].to_string());
            continue;
        }
        let Some(m) = re!(r"^(\d{2})/(\d{2}) (.+)$").captures(l) else { continue };
        let Some((descricao, valor)) = valor_no_fim(m.get(3).unwrap().as_str(), "−-") else {
            continue;
        };
        let (descricao, parcela) =
            tirar_parcela(descricao, re!(r"(?i)Parcela\s+(\d{1,2}) de (\d{1,2})\s*$")).unwrap_or_else(|| (descricao.to_string(), None));
        let tipo = pelo_comeco(&descricao);
        f.linhas.push(LinhaFatura {
            data: f.data(&m[1], &m[2]),
            descricao,
            valor: if tipo == Tipo::Pagamento { -valor.abs() } else { valor },
            parcela,
            tipo,
            final_: final_.clone(),
        });
    }
    f
}

fn itau(linhas: &[&str], texto: &str) -> Fatura {
    let mut f = Fatura::nova("itau");
    f.vencimento = re!(r"(?i)Vencimento\s*(\d{2}/\d{2}/\d{4})")
        .captures(texto)
        .and_then(|m| data_br(&m[1]))
        .or_else(|| data_br(texto));
    f.total = re!(concat!(r"Lançamentos no cartão\s+(", dinheiro!(), ")"))
        .captures(texto)
        .or_else(|| re!(concat!(r"Valor do Documento[\s\S]{0,60}?R\$ ?(", dinheiro!(), ")")).captures(texto))
        .and_then(|m| centavos(&m[1]));
    if let Some(d) = re!(r"próximo fechamento:\s*(\d{2}/\d{2}/\d{4})")
        .captures(texto)
        .and_then(|m| data_br(&m[1]))
    {
        f.fecha_em(&d);
    }
    f.limite = re!(concat!(r"Limite de crédito\s+(", dinheiro!(), ")"))
        .captures(texto)
        .and_then(|m| centavos(&m[1]));
    let mut dentro = false;
    for l in linhas {
        if l.contains("Lançamentos: compras e saques") || l.contains("Pagamentos efetuados") {
            dentro = true;
        } else if l.contains("Compras parceladas - próximas faturas") {
            // Estas parcelas são das próximas faturas.
            dentro = false;
        }
        let Some(m) = re!(r"^(\d{2})/(\d{2}) (.+)$").captures(l).filter(|_| dentro) else {
            continue;
        };
        let resto = m.get(3).unwrap().as_str();
        let Some(v) = re!(dinheiro!()).find(resto) else { continue };
        let Some(valor) = centavos(v.as_str()) else { continue };
        // O sinal pode vir separado do número: "- 80,00".
        let antes = resto[..v.start()].trim();
        let texto = antes.trim_end_matches(['-', '–']).trim();
        let valor = if texto.len() < antes.len() { -valor.abs() } else { valor };
        if texto.to_lowercase().starts_with("total dos pagamentos") {
            continue;
        }
        let (descricao, parcela) = tirar_parcela(texto, re!(r"(?i)\(?Parcela\s+(\d{1,2})\s+de\s+(\d{1,2})\)?\s*$"))
            .or_else(|| tirar_parcela(texto, re!(r"\b(\d{2})\s+DE\s+(\d{2})\b")))
            .or_else(|| tirar_parcela(texto, re!(r"\s(\d{2})/(\d{2})\s*$")))
            .unwrap_or_else(|| (texto.to_string(), None));
        let tipo = if descricao.to_uppercase().contains("PAGAMENTO") {
            Tipo::Pagamento
        } else {
            pelo_comeco(&descricao)
        };
        f.linhas.push(LinhaFatura {
            data: f.data(&m[1], &m[2]),
            descricao,
            valor: if tipo == Tipo::Pagamento { -valor.abs() } else { valor },
            parcela,
            tipo,
            final_: None,
        });
    }
    f
}
