//! Banco SQLite em memória e as consultas da prova (portadas de src/data/analytics.ts).
use rusqlite::{params, Connection, Result};

pub struct Banco(Connection);

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mes {
    pub mes: String,
    pub cartoes: i64,
    pub recorrentes: i64,
    pub receita_prevista: i64,
}

impl Banco {
    pub fn carregar(bytes: &[u8]) -> Result<Self> {
        let mut c = Connection::open_in_memory()?;
        c.deserialize_read_exact("main", bytes, bytes.len(), false)?;
        c.execute_batch("PRAGMA foreign_keys = ON")?;
        let b = Banco(c);
        b.conferir()?;
        Ok(b)
    }

    pub fn conferir(&self) -> Result<()> {
        let r: String = self.0.query_row("PRAGMA quick_check", [], |l| l.get(0))?;
        let orfaos = self.0.prepare("PRAGMA foreign_key_check")?.exists([])?;
        if r != "ok" || orfaos {
            return Err(rusqlite::Error::InvalidQuery);
        }
        Ok(())
    }

    pub fn exportar(&mut self) -> Result<Vec<u8>> {
        self.conferir()?;
        Ok(self.0.serialize("main")?.to_vec())
    }

    pub fn conexao(&self) -> &Connection {
        &self.0
    }

    pub fn versao(&self) -> Result<u32> {
        self.0.query_row("SELECT COUNT(*) FROM schema_migrations", [], |l| l.get(0))
    }

    pub fn total(&self, tabela: &str) -> Result<i64> {
        self.0.query_row(&format!("SELECT COUNT(*) FROM \"{}\"", tabela.replace('"', "")), [], |l| l.get(0))
    }

    pub fn mes(&self, mes: &str) -> Result<Mes> {
        let v = |sql: &str| self.0.query_row(sql, params![mes], |l| l.get::<_, i64>(0));
        Ok(Mes {
            mes: mes.into(),
            cartoes: v("SELECT COALESCE(SUM(valor_parcela),0) FROM card_expenses WHERE invoice_mes = ?1")?,
            recorrentes: v("SELECT COALESCE(SUM(COALESCE(valor_confirmado, valor_previsto)),0) FROM expense_instances WHERE mes_ref = ?1")?
                + v("SELECT COALESCE(SUM(valor_previsto),0) FROM provisioned_expenses p
                     WHERE p.ativo = 1 AND p.recorrencia = 'mensal'
                       AND (p.mes_inicio IS NULL OR ?1 >= p.mes_inicio) AND (p.mes_fim IS NULL OR ?1 <= p.mes_fim)
                       AND NOT EXISTS (SELECT 1 FROM expense_instances i WHERE i.provisioned_id = p.id AND i.mes_ref = ?1)")?,
            receita_prevista: v("SELECT COALESCE(SUM(COALESCE(valor_efetivo, valor_previsto)),0) FROM incomes WHERE mes_ref = ?1")?
                + v("SELECT COALESCE(SUM(valor_previsto),0) FROM provisioned_incomes p
                     WHERE p.ativo = 1 AND (p.mes_inicio IS NULL OR ?1 >= p.mes_inicio) AND (p.mes_fim IS NULL OR ?1 <= p.mes_fim)
                       AND NOT EXISTS (SELECT 1 FROM incomes i WHERE i.provisioned_income_id = p.id AND i.mes_ref = ?1)")?,
        })
    }

    pub fn meses(&self, primeiro: &str, n: u32) -> Result<Vec<Mes>> {
        (0..n).map(|i| self.mes(&somar_meses(primeiro, i))).collect()
    }
}

pub fn somar_meses(mes: &str, n: u32) -> String {
    let (a, m) = mes.split_once('-').and_then(|(a, m)| Some((a.parse::<u32>().ok()?, m.parse::<u32>().ok()?))).unwrap_or((0, 1));
    let t = a * 12 + m - 1 + n;
    format!("{:04}-{:02}", t / 12, t % 12 + 1)
}
