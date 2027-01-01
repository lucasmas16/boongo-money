//! Lançar, editar e excluir gastos e cartões, nas mesmas tabelas do aplicativo atual.
use crate::{novo_id, Erro};
use nucleo::{
    categoria::{padrao, sugerir},
    mes::{distancia, ler, somar},
};
use rusqlite::{params, types::Value, Connection, OptionalExtension, Row};
use std::collections::HashMap;

/// Quantos meses à frente uma assinatura já entra lançada.
const MESES_ASSINATURA: u32 = 12;
const CATEGORIAS: [&str; 10] = [
    "Mercado",
    "Alimentação",
    "Transporte",
    "Saúde",
    "Casa",
    "Assinaturas",
    "Lazer",
    "Vestuário",
    "Educação",
    "Outros",
];
/// Bancos cuja fatura o app sabe ler, com os mesmos códigos do aplicativo atual.
pub const EMISSORES: [(&str, &str); 6] = [
    ("nubank", "Nubank"),
    ("caixa", "Caixa"),
    ("inter", "Inter"),
    ("mercadopago", "Mercado Pago"),
    ("itau", "Itaú"),
    ("outro", "Outro banco"),
];
/// Cores da etiqueta do cartão. A coluna `cor` já existia no aplicativo atual, sem uso.
pub const CORES: [(&str, &str); 8] = [
    ("roxo", "Roxo"),
    ("laranja", "Laranja"),
    ("azul", "Azul"),
    ("verde", "Verde"),
    ("rosa", "Rosa"),
    ("amarelo", "Amarelo"),
    ("turquesa", "Turquesa"),
    ("vermelho", "Vermelho"),
];
const AGORA: &str = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Cartao {
    pub id: String,
    pub nome: String,
    pub emissor: Option<String>,
    pub final_: Option<String>,
    pub limite: Option<i64>,
    pub vencimento: Option<u32>,
    pub fechamento: Option<u32>,
    pub arquivado: bool,
    /// Uma das `CORES`. Ao ler, vem sempre preenchida; vazia ao salvar, o app escolhe.
    pub cor: String,
}

/// Uma linha de fatura.
#[derive(Clone, Debug, PartialEq)]
pub struct Gasto {
    pub id: String,
    pub cartao: String,
    pub fatura: String,
    pub onde: String,
    pub descricao: Option<String>,
    pub data: Option<String>,
    pub valor: i64,
    /// (número, total)
    pub parcela: Option<(u32, u32)>,
    pub grupo: Option<String>,
    pub recorrente: bool,
    /// Veio de uma fatura importada ou já foi conferido com uma.
    pub conferido: bool,
    pub categoria: Option<String>,
}

/// O que a pessoa preencheu, ao lançar ou ao editar.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Compra {
    pub cartao: String,
    /// Fatura da primeira linha (ao editar, da linha aberta).
    pub fatura: String,
    pub onde: String,
    pub descricao: Option<String>,
    pub data: Option<String>,
    /// Valor da primeira parcela (ao editar, da linha aberta) e das outras.
    pub valor: i64,
    pub demais: i64,
    /// Primeira parcela a lançar, para compra que já começou. À vista: 1 de 1.
    pub inicio: u32,
    pub total: u32,
    pub recorrente: bool,
    /// Ausente ao lançar: usa a sugestão das regras.
    pub categoria: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Alcance {
    SoEste,
    /// Este e os meses seguintes da mesma compra ou assinatura.
    Seguintes,
}

/// Gasto fora do cartão: Pix, boleto ou dinheiro.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Avulso {
    pub id: String,
    pub mes: String,
    pub data: Option<String>,
    pub onde: String,
    pub valor: i64,
    pub pago: bool,
    pub categoria: Option<String>,
}

pub(crate) fn anotar(c: &Connection, entidade: &str, id: Option<&str>, acao: &str, dados: serde_json::Value) -> Result<(), Erro> {
    c.execute(
        &format!("INSERT INTO audit_log (ts, entidade, entidade_id, acao, payload) VALUES ({AGORA}, ?1, ?2, ?3, ?4)"),
        params![entidade, id, acao, dados.to_string()],
    )?;
    Ok(())
}

pub(crate) fn exigir(certo: bool, erro: &str) -> Result<(), Erro> {
    certo.then_some(()).ok_or_else(|| Erro::falha(erro))
}

pub(crate) fn conferir_data(data: &Option<String>) -> Result<(), Erro> {
    exigir(data.as_deref().is_none_or(|d| ler(d).is_some()), "A data não é válida.")
}

pub(crate) fn conferir_mes(mes: &str) -> Result<(), Erro> {
    exigir(mes.len() == 7 && ler(&format!("{mes}-01")).is_some(), "O mês não é válido.")
}

// ---------- Categorias ----------

/// Cria as categorias padrão se não houver nenhuma. Devolve se criou.
pub(crate) fn criar_categorias(c: &Connection) -> Result<bool, Erro> {
    if c.query_row("SELECT EXISTS (SELECT 1 FROM categories)", [], |l| l.get(0))? {
        return Ok(false);
    }
    for nome in CATEGORIAS {
        c.execute("INSERT INTO categories (id, nome) VALUES (?1, ?2)", [&novo_id()?, nome])?;
    }
    Ok(true)
}

/// (id, nome)
pub fn categorias(c: &Connection) -> Result<Vec<(String, String)>, Erro> {
    pares(c, "SELECT id, nome FROM categories ORDER BY nome")
}

/// (padrão, id da categoria)
pub fn regras(c: &Connection) -> Result<Vec<(String, String)>, Erro> {
    pares(c, "SELECT padrao, categoria_id FROM merchant_rules ORDER BY rowid")
}

fn pares(c: &Connection, sql: &str) -> Result<Vec<(String, String)>, Erro> {
    Ok(c.prepare(sql)?.query_map([], |l| Ok((l.get(0)?, l.get(1)?)))?.collect::<Result<_, _>>()?)
}

/// A categoria escolhida ou, sem escolha, a que as regras sugerem para o nome.
pub(crate) fn sugerida(c: &Connection, escolhida: &Option<String>, nome: &str) -> Result<Option<String>, Erro> {
    Ok(match escolhida {
        Some(id) => Some(id.clone()),
        None => sugerir(&regras(c)?, nome).map(String::from),
    })
}

/// Guarda a escolha como regra do estabelecimento e a aplica aos lançamentos ainda sem categoria.
fn aprender(c: &Connection, onde: &str, categoria: Option<&str>) -> Result<(), Erro> {
    let p = padrao(onde);
    if p.is_empty() {
        return Ok(());
    }
    c.execute("DELETE FROM merchant_rules WHERE padrao = ?1", [&p])?;
    let Some(categoria) = categoria else { return Ok(()) };
    c.execute(
        "INSERT INTO merchant_rules (id, padrao, categoria_id) VALUES (?1, ?2, ?3)",
        [&novo_id()?, &p, categoria],
    )?;
    let regras = regras(c)?;
    for (id, onde) in pares(c, "SELECT id, estabelecimento FROM card_expenses WHERE categoria_id IS NULL")? {
        if let Some(cat) = sugerir(&regras, &onde) {
            c.execute("UPDATE card_expenses SET categoria_id = ?2 WHERE id = ?1", [&id, cat])?;
        }
    }
    Ok(())
}

// ---------- Cartões ----------

/// (id, nome) de todos, com os arquivados no fim.
pub fn nomes_dos_cartoes(c: &Connection) -> Result<Vec<(String, String)>, Erro> {
    pares(c, "SELECT id, nome FROM cards ORDER BY arquivado, nome")
}

/// Cartões em uso, por nome, mais os arquivados que têm gastos na fatura do mês.
pub fn cartoes(c: &Connection, mes: &str) -> Result<Vec<Cartao>, Erro> {
    ler_cartoes(c, Some(mes))
}

/// Sem mês, traz os arquivados com gastos em qualquer fatura.
pub(crate) fn ler_cartoes(c: &Connection, mes: Option<&str>) -> Result<Vec<Cartao>, Erro> {
    let mut cores = cores(c)?;
    Ok(c.prepare(
        "SELECT id, nome, emissor, final, limite_total, dia_vencimento, dia_fechamento, arquivado FROM cards k
         WHERE arquivado = 0 OR EXISTS (SELECT 1 FROM card_expenses e WHERE e.card_id = k.id AND (?1 IS NULL OR e.invoice_mes = ?1))
         ORDER BY arquivado, nome",
    )?
    .query_map([mes], |l| {
        let id: String = l.get(0)?;
        Ok(Cartao {
            cor: cores.remove(&id).unwrap_or_default().into(),
            id,
            nome: l.get(1)?,
            emissor: l.get(2)?,
            final_: l.get(3)?,
            limite: l.get(4)?,
            vencimento: l.get(5)?,
            fechamento: l.get(6)?,
            arquivado: l.get(7)?,
        })
    })?
    .collect::<Result<_, _>>()?)
}

/// A cor de cada cartão: a escolhida ou, sem escolha, a do banco dele. Se outra já usa essa, vem a primeira livre.
fn cores(c: &Connection) -> Result<HashMap<String, &'static str>, Erro> {
    type Linha = (String, Option<String>, Option<String>);
    let todos: Vec<Linha> = c
        .prepare("SELECT id, emissor, cor FROM cards ORDER BY rowid")?
        .query_map([], |l| Ok((l.get(0)?, l.get(1)?, l.get(2)?)))?
        .collect::<Result<_, _>>()?;
    let mut r: HashMap<String, &str> = HashMap::new();
    let mut livres: Vec<&str> = CORES.iter().map(|k| k.0).collect();
    for (id, _, cor) in &todos {
        if let Some((k, _)) = CORES.iter().find(|k| Some(k.0) == cor.as_deref()) {
            r.insert(id.clone(), k);
            livres.retain(|l| l != k);
        }
    }
    for (n, (id, emissor, _)) in todos.iter().enumerate() {
        if r.contains_key(id) {
            continue;
        }
        let do_banco = match emissor.as_deref() {
            Some("nubank") => "roxo",
            Some("inter" | "itau") => "laranja",
            Some("caixa" | "mercadopago") => "azul",
            _ => "",
        };
        let cor = livres
            .iter()
            .find(|l| **l == do_banco)
            .or(livres.first())
            .copied()
            .unwrap_or(CORES[n % CORES.len()].0);
        r.insert(id.clone(), cor);
        livres.retain(|l| *l != cor);
    }
    Ok(r)
}

/// Cartão do último gasto lançado à mão, para já vir escolhido.
pub fn ultimo_cartao(c: &Connection) -> Result<Option<String>, Erro> {
    Ok(c.query_row(
        "SELECT e.card_id FROM card_expenses e JOIN cards k ON k.id = e.card_id AND k.arquivado = 0
         WHERE e.origem = 'manual' ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1",
        [],
        |l| l.get(0),
    )
    .optional()?)
}

/// Cria (sem id) ou atualiza. Bandeira e melhor dia de compra, que esta tela não mostra, são preservados.
pub fn salvar_cartao(c: &Connection, k: &Cartao) -> Result<String, Erro> {
    exigir(!k.nome.trim().is_empty(), "Informe o nome do cartão.")?;
    exigir(
        [k.vencimento, k.fechamento].iter().flatten().all(|d| (1..=31).contains(d)),
        "O dia precisa estar entre 1 e 31.",
    )?;
    let novo = k.id.is_empty();
    let id = if novo { novo_id()? } else { k.id.clone() };
    let sql = if novo {
        "INSERT INTO cards (id, nome, emissor, final, limite_total, dia_vencimento, dia_fechamento, arquivado) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0)"
    } else {
        "UPDATE cards SET nome = ?2, emissor = ?3, final = ?4, limite_total = ?5, dia_vencimento = ?6, dia_fechamento = ?7 WHERE id = ?1"
    };
    c.execute(sql, params![id, k.nome.trim(), k.emissor, k.final_, k.limite, k.vencimento, k.fechamento])?;
    if CORES.iter().any(|x| x.0 == k.cor) {
        c.execute("UPDATE cards SET cor = ?2 WHERE id = ?1", [&id, &k.cor])?;
    }
    anotar(
        c,
        "cards",
        Some(&id),
        if novo { "insert" } else { "update" },
        serde_json::json!({ "nome": k.nome.trim() }),
    )?;
    Ok(id)
}

/// Tira o cartão de uso, e os gastos continuam nos meses. Para apagar tudo, veja `cartao::apagar`.
pub fn arquivar_cartao(c: &Connection, id: &str) -> Result<(), Erro> {
    c.execute("UPDATE cards SET arquivado = 1 WHERE id = ?1", [id])?;
    anotar(c, "cards", Some(id), "update", serde_json::json!({ "arquivado": true }))
}

/// A fatura já foi fechada pelo arquivo do banco ou paga.
pub fn fatura_encerrada(c: &Connection, cartao: &str, mes: &str) -> Result<bool, Erro> {
    Ok(c.query_row(
        "SELECT EXISTS (SELECT 1 FROM invoices WHERE card_id = ?1 AND mes_ref = ?2 AND status IN ('fechada', 'paga'))",
        [cartao, mes],
        |l| l.get(0),
    )?)
}

// ---------- Gastos no cartão ----------

const GASTO: &str = "SELECT id, card_id, invoice_mes, estabelecimento, descricao, data_compra, valor_parcela, parcela_num, parcela_total,
    grupo_parcelamento_id, recorrente, origem = 'import' OR status_conciliacao = 'conciliado', categoria_id FROM card_expenses";

fn ler_gasto(l: &Row) -> rusqlite::Result<Gasto> {
    Ok(Gasto {
        id: l.get(0)?,
        cartao: l.get(1)?,
        fatura: l.get(2)?,
        onde: l.get(3)?,
        descricao: l.get(4)?,
        data: l.get(5)?,
        valor: l.get(6)?,
        parcela: l.get::<_, Option<u32>>(7)?.zip(l.get(8)?),
        grupo: l.get(9)?,
        recorrente: l.get(10)?,
        conferido: l.get(11)?,
        categoria: l.get(12)?,
    })
}

/// Gastos das faturas de um mês, em todos os cartões, na ordem do aplicativo atual.
pub fn gastos(c: &Connection, mes: &str) -> Result<Vec<Gasto>, Erro> {
    Ok(c.prepare(&format!(
        "{GASTO} WHERE invoice_mes = ?1 ORDER BY data_compra IS NULL, data_compra, estabelecimento"
    ))?
    .query_map([mes], ler_gasto)?
    .collect::<Result<_, _>>()?)
}

pub(crate) fn todos_os_gastos(c: &Connection) -> Result<Vec<Gasto>, Erro> {
    Ok(c.prepare(GASTO)?.query_map([], ler_gasto)?.collect::<Result<_, _>>()?)
}

pub fn gasto(c: &Connection, id: &str) -> Result<Option<Gasto>, Erro> {
    Ok(c.query_row(&format!("{GASTO} WHERE id = ?1"), [id], ler_gasto).optional()?)
}

fn aberto(c: &Connection, id: &str) -> Result<Gasto, Erro> {
    gasto(c, id)?.ok_or_else(|| Erro::falha("Este lançamento não existe mais."))
}

impl Compra {
    fn conferir(&self) -> Result<(), Erro> {
        exigir(self.valor != 0, "Informe o valor.")?;
        exigir(!self.onde.trim().is_empty(), "Informe o lugar.")?;
        exigir(!self.cartao.is_empty(), "Escolha o cartão.")?;
        exigir(
            self.inicio >= 1 && self.inicio <= self.total && self.total <= 99,
            "As parcelas não são válidas.",
        )?;
        conferir_mes(&self.fatura)?;
        conferir_data(&self.data)
    }
}

/// À vista vira uma linha; parcelado, uma por parcela; assinatura, uma por mês em 12 meses.
pub fn lancar(c: &Connection, n: &Compra) -> Result<(), Erro> {
    n.conferir()?;
    let grupo = (n.total > 1 || n.recorrente).then(novo_id).transpose()?;
    let categoria = sugerida(c, &n.categoria, &n.onde)?;
    let linhas: Vec<Option<u32>> = if n.recorrente {
        vec![None; MESES_ASSINATURA as usize]
    } else if n.total > 1 {
        (n.inicio..=n.total).map(Some).collect()
    } else {
        vec![None]
    };
    for (i, num) in linhas.iter().enumerate() {
        c.execute(
            &format!(
                "INSERT INTO card_expenses (id, card_id, invoice_mes, estabelecimento, descricao, data_compra, valor_parcela, parcela_num,
                   parcela_total, valor_total_compra, grupo_parcelamento_id, recorrente, origem, categoria_id, status_conciliacao, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'manual', ?13, 'pendente', {AGORA})"
            ),
            params![
                novo_id()?,
                n.cartao,
                somar(&n.fatura, i as i32),
                n.onde.trim(),
                n.descricao,
                n.data,
                if num.unwrap_or(1) == 1 { n.valor } else { n.demais },
                num,
                num.map(|_| n.total),
                if num.is_some() {
                    n.valor + n.demais * i64::from(n.total - 1)
                } else {
                    n.valor
                },
                grupo,
                n.recorrente,
                categoria,
            ],
        )?;
    }
    anotar(
        c,
        "card_expenses",
        grupo.as_deref(),
        "insert",
        serde_json::json!({ "estabelecimento": n.onde.trim(), "linhas": linhas.len() }),
    )
}

/// Leva só o que mudou para as linhas alcançadas; o que é próprio de cada mês continua como estava.
/// Também transforma uma compra à vista em parcelada ou assinatura e muda o número de parcelas.
pub fn editar(c: &Connection, id: &str, n: &Compra, alcance: Alcance) -> Result<(), Erro> {
    let a = aberto(c, id)?;
    let (num, total) = a.parcela.unwrap_or((1, 1));
    // `inicio` só existe para lançar; aqui vale o número da linha aberta.
    let n = &Compra {
        inicio: num.min(n.total),
        ..n.clone()
    };
    n.conferir()?;
    let muda_parcelas = !a.recorrente && n.total != total;
    exigir(num <= n.total, "O total não pode ser menor que a parcela aberta.")?;
    exigir(
        a.grupo.is_none() || !muda_parcelas || alcance == Alcance::Seguintes,
        "Para mudar o número de parcelas, altere também as próximas.",
    )?;

    let alvos: Vec<(String, String)> = match (&a.grupo, alcance) {
        (Some(g), Alcance::Seguintes) => c
            .prepare("SELECT id, invoice_mes FROM card_expenses WHERE grupo_parcelamento_id = ?1 AND invoice_mes >= ?2")?
            .query_map([g, &a.fatura], |l| Ok((l.get(0)?, l.get(1)?)))?
            .collect::<Result<_, _>>()?,
        _ => vec![(a.id.clone(), a.fatura.clone())],
    };
    let anda = distancia(&a.fatura, &n.fatura);
    let onde = n.onde.trim().to_string();
    let texto = |t: &Option<String>| t.clone().map_or(Value::Null, Value::Text);
    for (alvo, mes) in &alvos {
        let valor = if *alvo == a.id { n.valor } else { n.demais };
        for (coluna, mudou, novo) in [
            ("card_id", n.cartao != a.cartao, Value::Text(n.cartao.clone())),
            ("estabelecimento", onde != a.onde, Value::Text(onde.clone())),
            ("descricao", n.descricao != a.descricao, texto(&n.descricao)),
            ("data_compra", n.data != a.data, texto(&n.data)),
            ("categoria_id", n.categoria != a.categoria, texto(&n.categoria)),
            ("valor_parcela", n.valor != a.valor, Value::Integer(valor)),
            ("invoice_mes", anda != 0, Value::Text(somar(mes, anda))),
        ] {
            if mudou {
                c.execute(&format!("UPDATE card_expenses SET {coluna} = ?2 WHERE id = ?1"), params![alvo, novo])?;
            }
        }
    }

    let vira_assinatura = n.recorrente && a.grupo.is_none();
    if vira_assinatura || muda_parcelas {
        let grupo = a.grupo.clone().map_or_else(novo_id, Ok)?;
        if vira_assinatura {
            c.execute(
                "UPDATE card_expenses SET grupo_parcelamento_id = ?2, recorrente = 1 WHERE id = ?1",
                [id, &grupo],
            )?;
            for i in 1..MESES_ASSINATURA {
                repetir(c, id, i as i32, None, n.demais)?;
            }
        } else {
            c.execute(
                "UPDATE card_expenses SET grupo_parcelamento_id = ?2, parcela_num = COALESCE(parcela_num, 1) WHERE id = ?1",
                [id, &grupo],
            )?;
            let (ultima, valor_ultima): (u32, i64) = c.query_row(
                "SELECT parcela_num, valor_parcela FROM card_expenses WHERE grupo_parcelamento_id = ?1 ORDER BY parcela_num DESC LIMIT 1",
                [&grupo],
                |l| Ok((l.get(0)?, l.get(1)?)),
            )?;
            let valor = if a.grupo.is_none() || n.valor != a.valor {
                n.demais
            } else {
                valor_ultima
            };
            for k in ultima + 1..=n.total {
                repetir(c, id, k as i32 - num as i32, Some(k), valor)?;
            }
            c.execute(
                "DELETE FROM card_expenses WHERE grupo_parcelamento_id = ?1 AND parcela_num > ?2",
                params![grupo, n.total],
            )?;
            if n.total == 1 {
                c.execute(
                    "UPDATE card_expenses SET grupo_parcelamento_id = NULL, parcela_num = NULL, parcela_total = NULL WHERE id = ?1",
                    [id],
                )?;
            } else {
                c.execute(
                    "UPDATE card_expenses SET parcela_total = ?2 WHERE grupo_parcelamento_id = ?1",
                    params![grupo, n.total],
                )?;
            }
        }
    }
    acertar_total(c, id)?;
    if n.categoria != a.categoria {
        aprender(c, &onde, n.categoria.as_deref())?;
    }
    anotar(
        c,
        "card_expenses",
        Some(id),
        "update",
        serde_json::json!({ "estabelecimento": onde, "valor": n.valor, "linhas": alvos.len() }),
    )
}

/// Copia uma linha para outro mês da mesma compra.
fn repetir(c: &Connection, id: &str, meses: i32, num: Option<u32>, valor: i64) -> Result<(), Erro> {
    let mes = somar(&aberto(c, id)?.fatura, meses);
    c.execute(
        &format!(
            "INSERT INTO card_expenses (id, card_id, invoice_mes, estabelecimento, descricao, data_compra, valor_parcela, parcela_num,
               parcela_total, grupo_parcelamento_id, recorrente, origem, categoria_id, status_conciliacao, created_at)
             SELECT ?2, card_id, ?3, estabelecimento, descricao, data_compra, ?4, ?5, parcela_total, grupo_parcelamento_id, recorrente,
               'manual', categoria_id, 'pendente', {AGORA} FROM card_expenses WHERE id = ?1"
        ),
        params![id, novo_id()?, mes, valor, num],
    )?;
    Ok(())
}

/// Total da compra: a soma das parcelas quando todas existem; senão, o valor de uma vezes o total.
fn acertar_total(c: &Connection, id: &str) -> Result<(), Erro> {
    let a = aberto(c, id)?;
    match (&a.grupo, a.parcela) {
        (Some(g), Some(_)) => c.execute(
            "UPDATE card_expenses SET valor_total_compra =
               (SELECT CASE WHEN COUNT(*) = MAX(parcela_total) THEN SUM(valor_parcela) ELSE MIN(valor_parcela) * MAX(parcela_total) END
                FROM card_expenses WHERE grupo_parcelamento_id = ?1)
             WHERE grupo_parcelamento_id = ?1",
            [g],
        )?,
        (Some(g), None) => c.execute(
            "UPDATE card_expenses SET valor_total_compra = valor_parcela WHERE grupo_parcelamento_id = ?1",
            [g],
        )?,
        _ => c.execute(
            "UPDATE card_expenses SET valor_total_compra = valor_parcela * COALESCE(parcela_total, 1) WHERE id = ?1",
            [id],
        )?,
    };
    Ok(())
}

/// Devolve quantas linhas saíram.
pub fn excluir(c: &Connection, id: &str, alcance: Alcance) -> Result<usize, Erro> {
    let a = aberto(c, id)?;
    let n = match (&a.grupo, alcance) {
        (Some(g), Alcance::Seguintes) => c.execute(
            "DELETE FROM card_expenses WHERE grupo_parcelamento_id = ?1 AND invoice_mes >= ?2",
            [g, &a.fatura],
        )?,
        _ => c.execute("DELETE FROM card_expenses WHERE id = ?1", [id])?,
    };
    anotar(
        c,
        "card_expenses",
        Some(id),
        "delete",
        serde_json::json!({ "estabelecimento": a.onde, "linhas": n }),
    )?;
    Ok(n)
}

// ---------- Gastos fora do cartão ----------

/// Gastos avulsos do mês. As contas que se repetem aparecem no Fechamento.
pub fn avulsos(c: &Connection, mes: &str) -> Result<Vec<Avulso>, Erro> {
    Ok(c.prepare(
        "SELECT i.id, mes_ref, vencimento, descricao, COALESCE(valor_confirmado, valor_previsto, 0), status = 'pago', k.id FROM expense_instances i
           LEFT JOIN app_meta m ON m.key = 'categoria:' || i.id LEFT JOIN categories k ON k.id = m.value
         WHERE mes_ref = ?1 AND provisioned_id IS NULL ORDER BY vencimento IS NULL, vencimento, descricao",
    )?
    .query_map([mes], |l| {
        Ok(Avulso {
            id: l.get(0)?,
            mes: l.get(1)?,
            data: l.get(2)?,
            onde: l.get(3)?,
            valor: l.get(4)?,
            pago: l.get(5)?,
            categoria: l.get(6)?,
        })
    })?
    .collect::<Result<_, _>>()?)
}

/// Cria (sem id) ou atualiza.
pub fn salvar_avulso(c: &Connection, n: &Avulso) -> Result<(), Erro> {
    exigir(n.valor != 0, "Informe o valor.")?;
    exigir(!n.onde.trim().is_empty(), "Informe com o que foi.")?;
    conferir_mes(&n.mes)?;
    conferir_data(&n.data)?;
    let novo = n.id.is_empty();
    let id = if novo { novo_id()? } else { n.id.clone() };
    let sql = if novo {
        "INSERT INTO expense_instances (id, provisioned_id, mes_ref, vencimento, descricao, valor_previsto, status)
         VALUES (?1, NULL, ?2, ?3, ?4, ?5, CASE WHEN ?6 THEN 'pago' ELSE 'previsto' END)"
    } else {
        "UPDATE expense_instances SET mes_ref = ?2, vencimento = ?3, descricao = ?4,
           valor_previsto = CASE WHEN valor_confirmado IS NULL THEN ?5 ELSE valor_previsto END,
           valor_confirmado = CASE WHEN valor_confirmado IS NULL THEN NULL ELSE ?5 END,
           status = CASE WHEN ?6 THEN 'pago' WHEN status <> 'pago' THEN status WHEN valor_confirmado IS NULL THEN 'previsto' ELSE 'confirmado' END
         WHERE id = ?1 AND provisioned_id IS NULL"
    };
    let feitos = c.execute(sql, params![id, n.mes, n.data, n.onde.trim(), n.valor, n.pago])?;
    exigir(feitos == 1, "Este lançamento não existe mais.")?;
    let categoria = if novo {
        sugerida(c, &n.categoria, &n.onde)?
    } else {
        n.categoria.clone()
    };
    if guardar_categoria(c, &id, categoria.as_deref())? && !novo {
        aprender(c, &n.onde, categoria.as_deref())?;
    }
    anotar(
        c,
        "expense_instances",
        Some(&id),
        if novo { "insert" } else { "update" },
        serde_json::json!({ "descricao": n.onde.trim(), "valor": n.valor }),
    )
}

/// A tabela destes gastos não tem coluna de categoria, e criar uma impediria o app atual de abrir o cofre.
/// Por isso ela fica em `app_meta`, que o app atual conserva. Devolve se mudou.
fn guardar_categoria(c: &Connection, id: &str, categoria: Option<&str>) -> Result<bool, Erro> {
    let chave = format!("categoria:{id}");
    let antes: Option<String> = c
        .query_row("SELECT value FROM app_meta WHERE key = ?1", [&chave], |l| l.get(0))
        .optional()?;
    match categoria {
        Some(k) => c.execute("INSERT OR REPLACE INTO app_meta (key, value) VALUES (?1, ?2)", [&chave, k])?,
        None => c.execute("DELETE FROM app_meta WHERE key = ?1", [&chave])?,
    };
    Ok(antes.as_deref() != categoria)
}

pub fn excluir_avulso(c: &Connection, id: &str) -> Result<(), Erro> {
    let n = c.execute("DELETE FROM expense_instances WHERE id = ?1 AND provisioned_id IS NULL", [id])?;
    exigir(n == 1, "Este lançamento não existe mais.")?;
    guardar_categoria(c, id, None)?;
    anotar(c, "expense_instances", Some(id), "delete", serde_json::Value::Null)
}
