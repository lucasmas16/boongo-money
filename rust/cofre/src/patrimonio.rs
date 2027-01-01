//! Contas bancárias com extrato, investimentos e o patrimônio, nas mesmas tabelas do aplicativo atual.
use crate::{
    lancamentos::{anotar, conferir_data, exigir},
    novo_id, Erro,
};
use nucleo::mes::somar;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

pub const TIPOS: [(&str, &str); 5] = [
    ("renda_fixa", "Renda fixa"),
    ("renda_variavel", "Renda variável"),
    ("fundos", "Fundos"),
    ("cripto", "Cripto"),
    ("outro", "Outro"),
];

// ---------- Contas bancárias ----------

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ContaBancaria {
    /// Vazio para uma conta nova.
    pub id: String,
    pub banco: String,
    pub apelido: Option<String>,
    pub saldo: i64,
    pub cheque: Option<i64>,
    /// Dia em que o saldo foi informado, "AAAA-MM-DD".
    pub data: Option<String>,
}

impl ContaBancaria {
    pub fn nome(&self) -> String {
        match &self.apelido {
            Some(a) => format!("{} · {a}", self.banco),
            None => self.banco.clone(),
        }
    }
}

pub fn contas_bancarias(c: &Connection) -> Result<Vec<ContaBancaria>, Erro> {
    Ok(
        c.prepare("SELECT id, banco, apelido, saldo, limite_cheque_especial, saldo_data FROM accounts ORDER BY banco, apelido")?
            .query_map([], |l| {
                Ok(ContaBancaria {
                    id: l.get(0)?,
                    banco: l.get(1)?,
                    apelido: l.get(2)?,
                    saldo: l.get(3)?,
                    cheque: l.get(4)?,
                    data: l.get(5)?,
                })
            })?
            .collect::<Result<_, _>>()?,
    )
}

/// Cria (sem id) ou atualiza e devolve o id. Saldo novo fica com a data de hoje: assim, importar um extrato mais antigo não passa por cima dele.
pub fn salvar_conta_bancaria(c: &Connection, n: &ContaBancaria, hoje: &str) -> Result<String, Erro> {
    exigir(!n.banco.trim().is_empty(), "Informe o banco.")?;
    exigir(n.cheque.is_none_or(|v| v > 0), "O cheque especial precisa ser maior que zero.")?;
    let novo = n.id.is_empty();
    let id = if novo { novo_id()? } else { n.id.clone() };
    let feitos = c.execute(
        if novo {
            "INSERT INTO accounts (id, banco, apelido, saldo, limite_cheque_especial, saldo_data) VALUES (?1, ?2, ?3, ?4, ?5, ?6)"
        } else {
            "UPDATE accounts SET banco = ?2, apelido = ?3, saldo_data = CASE WHEN saldo = ?4 THEN saldo_data ELSE ?6 END, saldo = ?4,
               limite_cheque_especial = ?5 WHERE id = ?1"
        },
        params![id, n.banco.trim(), n.apelido, n.saldo, n.cheque, hoje],
    )?;
    exigir(feitos == 1, "Esta conta não existe mais.")?;
    let acao = if novo { "insert" } else { "update" };
    anotar(c, "accounts", Some(&id), acao, json!({ "banco": n.banco.trim(), "saldo": n.saldo }))?;
    Ok(id)
}

/// Exclui a conta e o extrato dela. As contas fixas que saíam dela continuam, sem banco.
pub fn excluir_conta_bancaria(c: &Connection, id: &str) -> Result<(), Erro> {
    for sql in [
        "UPDATE provisioned_expenses SET account_id = NULL WHERE account_id = ?1",
        "DELETE FROM account_transactions WHERE account_id = ?1",
        "DELETE FROM account_statements WHERE account_id = ?1",
        "DELETE FROM import_batches WHERE account_id = ?1",
        "DELETE FROM accounts WHERE id = ?1",
    ] {
        c.execute(sql, [id])?;
    }
    anotar(c, "accounts", Some(id), "delete", Value::Null)
}

/// Uma linha do extrato importado.
#[derive(Clone, Debug, PartialEq)]
pub struct Movimento {
    pub id: String,
    pub data: Option<String>,
    pub descricao: String,
    pub valor: i64,
    pub saldo: Option<i64>,
    /// Tarifa, juros, seguro ou saque: vale conferir.
    pub conferir: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Extrato {
    pub movimentos: Vec<Movimento>,
    /// O arquivo importado ia até o fim do mês.
    pub completo: bool,
}

impl Extrato {
    pub fn entradas(&self) -> i64 {
        self.movimentos.iter().map(|m| m.valor.max(0)).sum()
    }
    pub fn saidas(&self) -> i64 {
        self.movimentos.iter().map(|m| (-m.valor).max(0)).sum()
    }
}

pub fn extrato(c: &Connection, conta: &str, mes: &str) -> Result<Extrato, Erro> {
    Ok(Extrato {
        movimentos: c
            .prepare(
                "SELECT id, data, descricao, valor, saldo_apos, suspeito FROM account_transactions WHERE account_id = ?1 AND mes_ref = ?2
                 ORDER BY data IS NULL, data DESC, rowid DESC",
            )?
            .query_map([conta, mes], |l| {
                Ok(Movimento {
                    id: l.get(0)?,
                    data: l.get(1)?,
                    descricao: l.get(2)?,
                    valor: l.get(3)?,
                    saldo: l.get(4)?,
                    conferir: l.get(5)?,
                })
            })?
            .collect::<Result<_, _>>()?,
        completo: c
            .query_row(
                "SELECT completo FROM account_statements WHERE account_id = ?1 AND mes_ref = ?2",
                [conta, mes],
                |l| l.get(0),
            )
            .optional()?
            .unwrap_or(false),
    })
}

pub fn excluir_movimento(c: &Connection, id: &str) -> Result<(), Erro> {
    c.execute("DELETE FROM account_transactions WHERE id = ?1", [id])?;
    anotar(c, "account_transactions", Some(id), "delete", Value::Null)
}

// ---------- Investimentos ----------

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Investimento {
    /// Vazio para um investimento novo.
    pub id: String,
    pub nome: String,
    pub tipo: String,
    pub indexador: Option<String>,
    pub aplicado: i64,
    /// Quanto vale hoje, se a pessoa informou.
    pub atual: Option<i64>,
    pub aplicado_em: Option<String>,
    pub resgate: Option<String>,
    /// Metas em andamento que contam com ele.
    pub metas: Vec<String>,
    /// Quanto dele, em %, ainda não está em uma meta em andamento.
    pub livre: i64,
}

impl Investimento {
    pub fn valor(&self) -> i64 {
        self.atual.unwrap_or(self.aplicado)
    }
    pub fn tipo_por_extenso(&self) -> &'static str {
        TIPOS.iter().find(|t| t.0 == self.tipo).map_or("Outro", |t| t.1)
    }
}

pub fn investimentos(c: &Connection) -> Result<Vec<Investimento>, Erro> {
    let mut l: Vec<Investimento> = c
        .prepare(
            "SELECT id, instituicao, tipo, indexador, valor_aportado, valor_atual, data_aporte, data_prevista_resgate FROM investments ORDER BY instituicao",
        )?
        .query_map([], |l| {
            Ok(Investimento {
                id: l.get(0)?,
                nome: l.get(1)?,
                tipo: l.get(2)?,
                indexador: l.get(3)?,
                aplicado: l.get(4)?,
                atual: l.get(5)?,
                aplicado_em: l.get(6)?,
                resgate: l.get(7)?,
                metas: vec![],
                livre: 100,
            })
        })?
        .collect::<Result<_, _>>()?;
    let mut partes = c.prepare(
        "SELECT gi.investment_id, g.descricao, gi.percentual FROM goal_investments gi JOIN goals g ON g.id = gi.goal_id AND g.status = 'ativa' ORDER BY g.descricao",
    )?;
    let mut linhas = partes.query([])?;
    while let Some(p) = linhas.next()? {
        let id: String = p.get(0)?;
        if let Some(i) = l.iter_mut().find(|i| i.id == id) {
            i.metas.push(p.get(1)?);
            i.livre -= p.get::<_, i64>(2)?;
        }
    }
    Ok(l)
}

/// Cria (sem id) ou atualiza. A observação e a liquidez, que esta tela não mostra, são preservadas.
pub fn salvar_investimento(c: &Connection, n: &Investimento) -> Result<(), Erro> {
    exigir(!n.nome.trim().is_empty(), "Informe onde o dinheiro está aplicado.")?;
    exigir(n.aplicado > 0, "Informe quanto você aplicou.")?;
    exigir(n.atual.is_none_or(|v| v >= 0), "O valor de hoje não pode ser negativo.")?;
    exigir(TIPOS.iter().any(|t| t.0 == n.tipo), "Escolha o tipo.")?;
    conferir_data(&n.aplicado_em)?;
    conferir_data(&n.resgate)?;
    let novo = n.id.is_empty();
    let id = if novo { novo_id()? } else { n.id.clone() };
    let feitos = c.execute(
        if novo {
            "INSERT INTO investments (id, instituicao, tipo, indexador, valor_aportado, valor_atual, data_aporte, data_prevista_resgate)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)"
        } else {
            "UPDATE investments SET instituicao = ?2, tipo = ?3, indexador = ?4, valor_aportado = ?5, valor_atual = ?6, data_aporte = ?7,
               data_prevista_resgate = ?8 WHERE id = ?1"
        },
        params![id, n.nome.trim(), n.tipo, n.indexador, n.aplicado, n.atual, n.aplicado_em, n.resgate],
    )?;
    exigir(feitos == 1, "Este investimento não existe mais.")?;
    let acao = if novo { "insert" } else { "update" };
    anotar(
        c,
        "investments",
        Some(&id),
        acao,
        json!({ "nome": n.nome.trim(), "aplicado": n.aplicado, "atual": n.atual }),
    )
}

/// Exclui e tira das metas que contavam com ele.
pub fn excluir_investimento(c: &Connection, id: &str) -> Result<(), Erro> {
    c.execute("DELETE FROM goal_investments WHERE investment_id = ?1", [id])?;
    c.execute("DELETE FROM investments WHERE id = ?1", [id])?;
    anotar(c, "investments", Some(id), "delete", Value::Null)
}

// ---------- Patrimônio ----------

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Patrimonio {
    pub contas: i64,
    pub investido: i64,
    pub a_pagar: i64,
}

impl Patrimonio {
    pub fn total(&self) -> i64 {
        self.contas + self.investido - self.a_pagar
    }
}

/// O que já foi comprado nos cartões e ainda não foi pago, deste mês em diante.
/// Assinatura só conta até o mês que vem: a cobrança dos outros meses ainda não é dívida nem ocupa o limite.
pub(crate) fn a_pagar(c: &Connection, cartao: Option<&str>, atual: &str) -> Result<i64, Erro> {
    Ok(c.query_row(
        "SELECT COALESCE(SUM(e.valor_parcela), 0) FROM card_expenses e WHERE e.invoice_mes >= ?1 AND (?2 IS NULL OR e.card_id = ?2)
           AND (e.recorrente = 0 OR e.invoice_mes <= ?3)
           AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.card_id = e.card_id AND i.mes_ref = e.invoice_mes AND i.status = 'paga')",
        params![atual, cartao, somar(atual, 1)],
        |l| l.get(0),
    )?)
}

/// `atual` é o mês de hoje, "AAAA-MM", no relógio de quem usa.
pub fn patrimonio(c: &Connection, atual: &str) -> Result<Patrimonio, Erro> {
    let soma = |sql: &str| c.query_row(sql, [], |l| l.get(0));
    Ok(Patrimonio {
        contas: soma("SELECT COALESCE(SUM(saldo), 0) FROM accounts")?,
        investido: soma("SELECT COALESCE(SUM(COALESCE(valor_atual, valor_aportado)), 0) FROM investments")?,
        a_pagar: a_pagar(c, None, atual)?,
    })
}
