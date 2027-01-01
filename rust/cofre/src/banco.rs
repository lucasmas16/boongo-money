//! Banco SQLite em memória, migrações e consultas.
use crate::Erro;
use nucleo::mes::somar;
use rusqlite::{params, Connection, Result as SqlResult};

/// As mesmas migrações do aplicativo atual, lidas dos mesmos arquivos.
const MIGRACOES: &[(&str, &str)] = &[
    ("0000_init.sql", include_str!("../../../drizzle/0000_init.sql")),
    ("0001_vigencia.sql", include_str!("../../../drizzle/0001_vigencia.sql")),
    ("0002_desativada_em.sql", include_str!("../../../drizzle/0002_desativada_em.sql")),
    (
        "0003_receitas_recorrentes.sql",
        include_str!("../../../drizzle/0003_receitas_recorrentes.sql"),
    ),
    (
        "0004_receita_variavel_cartao_emissor.sql",
        include_str!("../../../drizzle/0004_receita_variavel_cartao_emissor.sql"),
    ),
    ("0005_extrato_contas.sql", include_str!("../../../drizzle/0005_extrato_contas.sql")),
    (
        "0006_import_batches_account.sql",
        include_str!("../../../drizzle/0006_import_batches_account.sql"),
    ),
    (
        "0007_import_batches_scope.sql",
        include_str!("../../../drizzle/0007_import_batches_scope.sql"),
    ),
];

/// A série `p` cai no mês ?1. A anual cai no mês do ano em que começou.
pub(crate) const CAI_NO_MES: &str = "(p.recorrencia = 'mensal' OR p.recorrencia = 'anual' AND substr(p.mes_inicio, 6) = substr(?1, 6))";

/// Versão de dados que este código sabe abrir e gravar.
pub const VERSAO: u32 = MIGRACOES.len() as u32;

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
    pub fn novo() -> Result<Self, Erro> {
        Self::preparar(Connection::open_in_memory()?)
    }

    pub fn carregar(bytes: &[u8]) -> Result<Self, Erro> {
        let mut c = Connection::open_in_memory()?;
        c.deserialize_read_exact("main", bytes, bytes.len(), false)?;
        Self(c).conferido().and_then(|b| Self::preparar(b.0))
    }

    fn preparar(c: Connection) -> Result<Self, Erro> {
        c.execute_batch("PRAGMA foreign_keys = ON; CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)")?;
        let feitas: Vec<String> = c
            .prepare("SELECT name FROM schema_migrations")?
            .query_map([], |l| l.get(0))?
            .collect::<SqlResult<_>>()?;
        if feitas.iter().any(|f| !MIGRACOES.iter().any(|m| m.0 == f)) {
            return Err(Erro::VersaoNova);
        }
        for (nome, sql) in MIGRACOES.iter().filter(|m| !feitas.iter().any(|f| f == m.0)) {
            let t = c.unchecked_transaction()?;
            t.execute_batch(sql)?;
            t.execute(
                "INSERT INTO schema_migrations (name, applied_at) VALUES (?1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
                [nome],
            )?;
            t.commit()?;
        }
        Self(c).conferido()
    }

    fn conferido(self) -> Result<Self, Erro> {
        self.conferir()?;
        Ok(self)
    }

    /// Recusa páginas danificadas e referências órfãs, na leitura e antes de gravar.
    pub fn conferir(&self) -> Result<(), Erro> {
        let r: String = self.0.query_row("PRAGMA quick_check", [], |l| l.get(0))?;
        if r != "ok" || self.0.prepare("PRAGMA foreign_key_check")?.exists([])? {
            return Err(Erro::falha("O banco do cofre não passou na verificação de integridade."));
        }
        Ok(())
    }

    pub fn exportar(&mut self) -> Result<Vec<u8>, Erro> {
        self.conferir()?;
        Ok(self.0.serialize("main")?.to_vec())
    }

    /// Cópia fiel do banco, para poder desfazer.
    pub(crate) fn copia(&mut self) -> Result<Vec<u8>, Erro> {
        Ok(self.0.serialize("main")?.to_vec())
    }

    pub fn conexao(&self) -> &Connection {
        &self.0
    }

    pub fn total(&self, tabela: &str) -> SqlResult<i64> {
        self.0
            .query_row(&format!("SELECT COUNT(*) FROM \"{}\"", tabela.replace('"', "")), [], |l| l.get(0))
    }

    pub fn mes(&self, m: &str) -> SqlResult<Mes> {
        mes(&self.0, m)
    }

    pub fn meses(&self, primeiro: &str, n: u32) -> SqlResult<Vec<Mes>> {
        (0..n).map(|i| self.mes(&somar(primeiro, i as i32))).collect()
    }
}

/// O que já está comprometido em um mês e a receita prevista.
pub(crate) fn mes(c: &Connection, mes: &str) -> SqlResult<Mes> {
    let v = |sql: &str| c.query_row(sql, params![mes], |l| l.get::<_, i64>(0));
    Ok(Mes {
        mes: mes.into(),
        cartoes: v("SELECT COALESCE(SUM(valor_parcela),0) FROM card_expenses WHERE invoice_mes = ?1")?,
        recorrentes: v("SELECT COALESCE(SUM(COALESCE(valor_confirmado, valor_previsto)),0) FROM expense_instances WHERE mes_ref = ?1")?
            + v(&format!(
                "SELECT COALESCE(SUM(valor_previsto),0) FROM provisioned_expenses p
                 WHERE p.ativo = 1 AND {CAI_NO_MES}
                   AND (p.mes_inicio IS NULL OR ?1 >= p.mes_inicio) AND (p.mes_fim IS NULL OR ?1 <= p.mes_fim)
                   AND NOT EXISTS (SELECT 1 FROM expense_instances i WHERE i.provisioned_id = p.id AND i.mes_ref = ?1)"
            ))?,
        receita_prevista: v("SELECT COALESCE(SUM(COALESCE(valor_efetivo, valor_previsto)),0) FROM incomes WHERE mes_ref = ?1")?
            + v("SELECT COALESCE(SUM(valor_previsto),0) FROM provisioned_incomes p
                 WHERE p.ativo = 1 AND (p.mes_inicio IS NULL OR ?1 >= p.mes_inicio) AND (p.mes_fim IS NULL OR ?1 <= p.mes_fim)
                   AND NOT EXISTS (SELECT 1 FROM incomes i WHERE i.provisioned_income_id = p.id AND i.mes_ref = ?1)")?,
    })
}
