//! Primeiros passos de um cofre novo.
use crate::Erro;
use rusqlite::Connection;

/// Com esta quantidade de gastos, o cofre já está em uso e os passos não ajudam mais.
const EM_USO: i64 = 20;

/// O que já foi feito.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Passos {
    pub receita: bool,
    pub conta: bool,
    pub cartao: bool,
    pub gasto: bool,
}

/// `None` quando não há mais o que mostrar: tudo feito, dispensado ou cofre já em uso.
pub fn passos(c: &Connection) -> Result<Option<Passos>, Erro> {
    let tem = |sql: &str| c.prepare(sql)?.exists([]);
    if tem("SELECT 1 FROM app_meta WHERE key = 'primeiros_passos'")? {
        return Ok(None);
    }
    let gastos: i64 = c.query_row(
        "SELECT (SELECT COUNT(*) FROM card_expenses) + (SELECT COUNT(*) FROM expense_instances WHERE provisioned_id IS NULL)",
        [],
        |l| l.get(0),
    )?;
    let p = Passos {
        receita: tem("SELECT 1 FROM provisioned_incomes UNION ALL SELECT 1 FROM incomes")?,
        conta: tem("SELECT 1 FROM provisioned_expenses")?,
        cartao: tem("SELECT 1 FROM cards")?,
        gasto: gastos > 0,
    };
    let feito = p.receita && p.conta && p.cartao && p.gasto;
    Ok((!feito && gastos < EM_USO).then_some(p))
}

pub fn dispensar(c: &Connection) -> Result<(), Erro> {
    c.execute(
        "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('primeiros_passos', 'dispensados')",
        [],
    )?;
    Ok(())
}
