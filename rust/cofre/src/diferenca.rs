//! O que muda entre duas versões do mesmo cofre, para a pessoa escolher uma delas.
use crate::Erro;
use rusqlite::{types::Value, Connection};
use std::collections::{BTreeMap, HashMap};

#[derive(Debug, Default, PartialEq)]
pub struct Diferenca {
    /// Nome e valor. Parcelas da mesma compra contam uma vez, com a soma.
    pub so_na_primeira: Vec<(String, i64)>,
    pub so_na_segunda: Vec<(String, i64)>,
    /// Nome, valor na primeira e valor na segunda, que podem ser iguais se outra coisa mudou.
    pub mudaram: Vec<(String, i64, i64)>,
    /// Cartões, contas, metas ou categorias também são diferentes.
    pub outros: bool,
}

const LANCAMENTOS: [(&str, &str); 3] = [
    ("card_expenses", "estabelecimento, valor_parcela, COALESCE(grupo_parcelamento_id, id)"),
    ("expense_instances", "descricao, COALESCE(valor_confirmado, valor_previsto, 0), id"),
    ("incomes", "descricao, COALESCE(valor_efetivo, valor_previsto, 0), id"),
];
/// Registros internos, que mudam sem a pessoa mudar nada.
const INTERNAS: [&str; 5] = ["alerts", "app_meta", "audit_log", "import_batches", "merchant_rules"];

struct Linha {
    nome: String,
    valor: i64,
    grupo: String,
    tudo: Vec<Value>,
}

fn linhas(c: &Connection, tabela: &str, campos: &str) -> Result<HashMap<String, Linha>, Erro> {
    let mut q = c.prepare(&format!("SELECT {campos}, * FROM {tabela}"))?;
    let n = q.column_count();
    let l = q.query_map([], |r| {
        Ok(Linha {
            nome: r.get(0)?,
            valor: r.get(1)?,
            grupo: r.get(2)?,
            tudo: (3..n).map(|i| r.get(i)).collect::<Result<_, _>>()?,
        })
    })?;
    l.map(|l| {
        let l = l?;
        let id = match &l.tudo[0] {
            Value::Text(id) => id.clone(),
            _ => l.grupo.clone(),
        };
        Ok((id, l))
    })
    .collect()
}

/// Conteúdo das outras tabelas, sem depender da ordem.
fn resto(c: &Connection) -> Result<BTreeMap<String, Vec<String>>, Erro> {
    let mut q =
        c.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_\\_%' ESCAPE '\\'")?;
    let tabelas = q.query_map([], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
    let mut r = BTreeMap::new();
    for t in tabelas
        .into_iter()
        .filter(|t| !INTERNAS.contains(&t.as_str()) && !LANCAMENTOS.iter().any(|l| l.0 == t))
    {
        let mut q = c.prepare(&format!("SELECT * FROM \"{t}\""))?;
        let n = q.column_count();
        let mut l = q
            .query_map([], |r| {
                (0..n)
                    .map(|i| r.get::<_, Value>(i))
                    .collect::<Result<Vec<_>, _>>()
                    .map(|v| format!("{v:?}"))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        l.sort();
        r.insert(t, l);
    }
    Ok(r)
}

fn so_em(a: &HashMap<String, Linha>, b: &HashMap<String, Linha>, r: &mut Vec<(String, i64)>) {
    let mut grupos: BTreeMap<&str, (String, i64)> = BTreeMap::new();
    for l in a.iter().filter(|(id, _)| !b.contains_key(*id)).map(|x| x.1) {
        grupos.entry(&l.grupo).or_insert_with(|| (l.nome.clone(), 0)).1 += l.valor;
    }
    r.extend(grupos.into_values());
    r.sort();
}

pub fn comparar(a: &Connection, b: &Connection) -> Result<Diferenca, Erro> {
    let mut d = Diferenca::default();
    for (tabela, campos) in LANCAMENTOS {
        let (la, lb) = (linhas(a, tabela, campos)?, linhas(b, tabela, campos)?);
        so_em(&la, &lb, &mut d.so_na_primeira);
        so_em(&lb, &la, &mut d.so_na_segunda);
        for (id, x) in &la {
            if let Some(y) = lb.get(id).filter(|y| y.tudo != x.tudo) {
                d.mudaram.push((x.nome.clone(), x.valor, y.valor));
            }
        }
    }
    d.mudaram.sort();
    d.outros = resto(a)? != resto(b)?;
    Ok(d)
}
