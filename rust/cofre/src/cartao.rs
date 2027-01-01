//! Um cartão de perto: a fatura de um mês, o limite e as outras faturas. Também apaga o cartão com tudo o que é dele.
use crate::{
    fechamento::{fatura_de, Fatura},
    lancamentos::{anotar, exigir, gastos, ler_cartoes, Cartao, Gasto},
    patrimonio::a_pagar,
    Erro,
};
use nucleo::mes::somar;
use rusqlite::{params, Connection, OptionalExtension};

/// Quantos meses antes do atual aparecem na lista de faturas, e quantos ao todo.
const ANTES: i32 = 2;
const MESES: u32 = 14;

#[derive(Clone, Debug, PartialEq)]
pub struct Detalhe {
    pub fatura: Fatura,
    pub gastos: Vec<Gasto>,
    /// Total impresso na fatura importada.
    pub do_banco: Option<i64>,
    /// O que resta do limite, sem as faturas em aberto. É a mesma conta de "Posso comprar?".
    pub livre: Option<i64>,
    /// Já lançado nas faturas depois desta.
    pub depois: i64,
    /// (mês, total), de dois meses atrás em diante.
    pub meses: Vec<(String, i64)>,
}

/// Todos os cartões em uso, mais os arquivados que ainda têm gastos.
pub fn com_gastos(c: &Connection) -> Result<Vec<Cartao>, Erro> {
    ler_cartoes(c, None)
}

/// `atual` é o mês de hoje, "AAAA-MM", no relógio de quem usa.
pub fn detalhe(c: &Connection, cartao: &Cartao, mes: &str, atual: &str) -> Result<Detalhe, Erro> {
    let mut gastos = gastos(c, mes)?;
    gastos.retain(|g| g.cartao == cartao.id);
    let do_banco = c
        .query_row(
            "SELECT total_fatura FROM invoices WHERE card_id = ?1 AND mes_ref = ?2",
            [&cartao.id, mes],
            |l| l.get(0),
        )
        .optional()?
        .flatten();
    let livre = cartao
        .limite
        .map(|l| Ok::<_, Erro>(l - a_pagar(c, Some(&cartao.id), atual)?))
        .transpose()?;
    let depois = c.query_row(
        "SELECT COALESCE(SUM(valor_parcela), 0) FROM card_expenses WHERE card_id = ?1 AND invoice_mes > ?2",
        [&cartao.id, mes],
        |l| l.get(0),
    )?;
    let meses = c
        .prepare(
            "SELECT invoice_mes, SUM(valor_parcela) FROM card_expenses WHERE card_id = ?1 AND invoice_mes >= ?2
             GROUP BY invoice_mes ORDER BY invoice_mes LIMIT ?3",
        )?
        .query_map(params![cartao.id, somar(atual, -ANTES), MESES], |l| Ok((l.get(0)?, l.get(1)?)))?
        .collect::<Result<_, _>>()?;
    Ok(Detalhe {
        fatura: fatura_de(c, cartao.clone(), mes)?,
        gastos,
        do_banco,
        livre,
        depois,
        meses,
    })
}

/// Quantos gastos o cartão tem, com o primeiro e o último mês.
pub fn historico(c: &Connection, id: &str) -> Result<Option<(u32, String, String)>, Erro> {
    Ok(c.query_row(
        "SELECT COUNT(*), MIN(invoice_mes), MAX(invoice_mes) FROM card_expenses WHERE card_id = ?1 HAVING COUNT(*) > 0",
        [id],
        |l| Ok((l.get(0)?, l.get(1)?, l.get(2)?)),
    )
    .optional()?)
}

/// Apaga o cartão, os gastos de todos os meses, as faturas e os avisos dele. A mesma fatura pode ser importada de novo.
/// Devolve quantos gastos saíram.
pub fn apagar(c: &Connection, id: &str) -> Result<usize, Erro> {
    let gastos = c.execute("DELETE FROM card_expenses WHERE card_id = ?1", [id])?;
    for sql in [
        "DELETE FROM invoices WHERE card_id = ?1",
        "DELETE FROM import_batches WHERE card_id = ?1",
        // Os avisos da importação são "cartão:AAAA-MM".
        "DELETE FROM alerts WHERE substr(referencia, 1, length(?1) + 1) = ?1 || ':'",
    ] {
        c.execute(sql, [id])?;
    }
    exigir(c.execute("DELETE FROM cards WHERE id = ?1", [id])? == 1, "Este cartão não existe mais.")?;
    anotar(c, "cards", Some(id), "delete", serde_json::json!({ "gastos": gastos }))?;
    Ok(gastos)
}
