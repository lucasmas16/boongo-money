//! Fechamento do mês: contas, receitas e faturas, nas mesmas tabelas do aplicativo atual.
//! Olhar um mês não grava nada: o que se repete é calculado na hora e só vira linha quando alguém mexe nele.
use crate::{
    banco::CAI_NO_MES,
    lancamentos::{anotar, cartoes, conferir_mes, exigir, sugerida, Alcance, Avulso, Cartao},
    novo_id, Erro,
};
use nucleo::mes::{dias, distancia, extenso, ler, no_dia, nome, quando, somar};
use rusqlite::{params, types::Value, Connection, OptionalExtension};
use serde_json::json;

const AGORA: &str = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
/// Quantos dias antes do vencimento o app começa a lembrar.
const ANTECEDENCIA: i64 = 3;
/// A série `p` vale no mês ?1.
const VIGENTE: &str = "p.ativo = 1 AND (p.mes_inicio IS NULL OR ?1 >= p.mes_inicio) AND (p.mes_fim IS NULL OR ?1 <= p.mes_fim)";

/// Uma conta em um mês: de uma série que se repete, ou avulsa (sem série).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Conta {
    /// Vazio enquanto a conta só está prevista pela série.
    pub id: String,
    pub serie: Option<String>,
    /// A série ainda se repete.
    pub ativa: bool,
    pub mes: String,
    pub descricao: String,
    pub valor: i64,
    pub dia: Option<u32>,
    pub vencimento: Option<String>,
    /// O valor muda todo mês e precisa ser informado.
    pub variavel: bool,
    pub confirmado: bool,
    pub pago: bool,
    /// Último mês da série.
    pub fim: Option<String>,
    /// Uma vez por ano, no mês em que começou.
    pub anual: bool,
    /// Na conta que se repete, vale para todos os meses.
    pub categoria: Option<String>,
    /// Conta bancária de onde o dinheiro sai, em todos os meses.
    pub banco: Option<String>,
}

/// Uma receita em um mês. A fixa conta como recebida assim que o mês chega.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Receita {
    pub id: String,
    pub serie: Option<String>,
    pub ativa: bool,
    pub mes: String,
    pub descricao: String,
    pub valor: i64,
    pub variavel: bool,
    pub recebido: bool,
    pub fim: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Fatura {
    pub cartao: Cartao,
    pub mes: String,
    pub total: i64,
    pub vencimento: Option<String>,
    pub paga: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Fechamento {
    pub contas: Vec<Conta>,
    pub receitas: Vec<Receita>,
    pub faturas: Vec<Fatura>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Acao {
    PagarConta(Conta),
    PagarFatura(Fatura),
    ValorConta(Conta),
    ValorReceita(Receita),
    /// Dá o mês inteiro como pago.
    PagarMes(String),
    VerMes(String),
    /// Aviso guardado pela importação de faturas: id e o mês da fatura, se houver.
    Aviso(String, Option<String>),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Pendencia {
    pub texto: String,
    pub acao: Acao,
}

impl Conta {
    /// Tirada só deste mês. Fica como paga por R$ 0,00, e assim nenhum dos dois apps a cria de novo.
    pub fn fora(&self) -> bool {
        self.serie.is_some() && self.pago && self.valor == 0
    }
    pub fn falta_valor(&self) -> bool {
        self.variavel && !self.confirmado && !self.pago
    }
    pub fn avulso(&self) -> Avulso {
        Avulso {
            id: self.id.clone(),
            mes: self.mes.clone(),
            data: self.vencimento.clone(),
            onde: self.descricao.clone(),
            valor: self.valor,
            pago: self.pago,
            categoria: self.categoria.clone(),
        }
    }
    fn conferir(&self) -> Result<(), Erro> {
        exigir(self.dia.is_none_or(|d| (1..=31).contains(&d)), "O dia precisa estar entre 1 e 31.")?;
        conferir_serie(&self.descricao, self.valor, &self.mes, &self.fim)
    }
}

impl Receita {
    pub fn fora(&self) -> bool {
        self.serie.is_some() && self.recebido && self.valor == 0
    }
    pub fn falta_valor(&self) -> bool {
        self.variavel && !self.recebido
    }
}

fn conferir_serie(descricao: &str, valor: i64, mes: &str, fim: &Option<String>) -> Result<(), Erro> {
    exigir(valor > 0, "Informe o valor.")?;
    exigir(!descricao.trim().is_empty(), "Informe a descrição.")?;
    conferir_mes(mes)?;
    let Some(fim) = fim else { return Ok(()) };
    conferir_mes(fim)?;
    exigir(fim.as_str() >= mes, "O último mês não pode ser antes do primeiro.")
}

impl Fechamento {
    pub fn receita(&self) -> i64 {
        self.receitas.iter().map(|r| r.valor).sum()
    }
    pub fn recebido(&self) -> i64 {
        self.receitas.iter().filter(|r| r.recebido).map(|r| r.valor).sum()
    }
    pub fn total_faturas(&self) -> i64 {
        self.faturas.iter().map(|f| f.total).sum()
    }
    pub fn total_contas(&self) -> i64 {
        self.contas.iter().map(|c| c.valor).sum()
    }
    pub fn falta_pagar(&self) -> i64 {
        self.contas.iter().filter(|c| !c.pago).map(|c| c.valor).sum::<i64>() + self.faturas.iter().filter(|f| !f.paga).map(|f| f.total).sum::<i64>()
    }
    pub fn sobra(&self) -> i64 {
        self.receita() - self.total_faturas() - self.total_contas()
    }
    fn em_aberto(&self) -> usize {
        self.contas.iter().filter(|c| !c.pago).count() + self.faturas.iter().filter(|f| !f.paga).count()
    }
}

/// `atual` é o mês de hoje, "AAAA-MM", no relógio de quem usa.
pub fn fechamento(c: &Connection, mes: &str, atual: &str) -> Result<Fechamento, Erro> {
    Ok(Fechamento {
        contas: contas(c, mes)?,
        receitas: receitas(c, mes, atual)?,
        faturas: faturas(c, mes)?,
    })
}

// ---------- Contas ----------

pub(crate) fn contas(c: &Connection, mes: &str) -> Result<Vec<Conta>, Erro> {
    let mut l: Vec<Conta> = c
        .prepare(&format!(
            "SELECT i.id, i.provisioned_id, COALESCE(p.ativo, 0), i.descricao, COALESCE(i.valor_confirmado, i.valor_previsto, 0), p.dia_vencimento, i.vencimento,
               COALESCE(p.valor_variavel, 0), i.valor_confirmado IS NOT NULL OR i.status = 'confirmado', i.status = 'pago', p.mes_fim,
               COALESCE(p.recorrencia = 'anual', 0), k.id, p.account_id
             FROM expense_instances i LEFT JOIN provisioned_expenses p ON p.id = i.provisioned_id
               LEFT JOIN app_meta m ON i.provisioned_id IS NULL AND m.key = 'categoria:' || i.id
               LEFT JOIN categories k ON k.id = COALESCE(p.categoria_id, m.value) WHERE i.mes_ref = ?1
             UNION ALL
             SELECT '', p.id, 1, p.descricao, p.valor_previsto, p.dia_vencimento, NULL, p.valor_variavel, 0, 0, p.mes_fim, p.recorrencia = 'anual', p.categoria_id, p.account_id
             FROM provisioned_expenses p WHERE {VIGENTE} AND {CAI_NO_MES}
               AND NOT EXISTS (SELECT 1 FROM expense_instances i WHERE i.provisioned_id = p.id AND i.mes_ref = ?1)"
        ))?
        .query_map([mes], |l| {
            let (id, dia): (String, Option<u32>) = (l.get(0)?, l.get(5)?);
            let da_serie = dia.map(|d| no_dia(mes, d));
            let vencimento = if id.is_empty() { da_serie.clone() } else { l.get(6)? };
            Ok(Conta {
                id,
                serie: l.get(1)?,
                ativa: l.get(2)?,
                mes: mes.into(),
                descricao: l.get(3)?,
                valor: l.get(4)?,
                // Dia 31 em fevereiro vence dia 28, mas a conta continua sendo do dia 31.
                dia: if vencimento == da_serie {
                    dia
                } else {
                    vencimento.as_deref().and_then(ler).map(|d| d.2)
                },
                vencimento,
                variavel: l.get(7)?,
                confirmado: l.get(8)?,
                pago: l.get(9)?,
                fim: l.get(10)?,
                anual: l.get(11)?,
                categoria: l.get(12)?,
                banco: l.get(13)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    l.sort_by(|a, b| (a.vencimento.is_none(), &a.vencimento, &a.descricao).cmp(&(b.vencimento.is_none(), &b.vencimento, &b.descricao)));
    Ok(l)
}

/// Linha da série no mês, criada se ainda não existir.
fn garantir_conta(c: &Connection, serie: &str, mes: &str) -> Result<String, Erro> {
    let achada = c
        .query_row(
            "SELECT id FROM expense_instances WHERE provisioned_id = ?1 AND mes_ref = ?2",
            [serie, mes],
            |l| l.get(0),
        )
        .optional()?;
    if let Some(id) = achada {
        return Ok(id);
    }
    let dia: Option<u32> = c.query_row("SELECT dia_vencimento FROM provisioned_expenses WHERE id = ?1", [serie], |l| l.get(0))?;
    let id = novo_id()?;
    c.execute(
        "INSERT INTO expense_instances (id, provisioned_id, mes_ref, descricao, valor_previsto, vencimento, status)
         SELECT ?2, id, ?3, descricao, valor_previsto, ?4, 'previsto' FROM provisioned_expenses WHERE id = ?1",
        params![serie, id, mes, dia.map(|d| no_dia(mes, d))],
    )?;
    Ok(id)
}

/// Meses da série antes de `mes`. Viram linhas antes de a série mudar, para o passado continuar como era.
fn anteriores(c: &Connection, tabela: &str, serie: &str, mes: &str) -> Result<Vec<String>, Erro> {
    let anual = if tabela == "provisioned_expenses" {
        "recorrencia = 'anual'"
    } else {
        "0"
    };
    let (inicio, fim, anual): (Option<String>, Option<String>, bool) = c.query_row(
        &format!("SELECT mes_inicio, mes_fim, {anual} FROM {tabela} WHERE id = ?1"),
        [serie],
        |l| Ok((l.get(0)?, l.get(1)?, l.get(2)?)),
    )?;
    let inicio = inicio.unwrap_or_else(|| somar(mes, -12));
    Ok((0..distancia(&inicio, mes))
        .step_by(if anual { 12 } else { 1 })
        .map(|i| somar(&inicio, i))
        .filter(|m| fim.as_ref().is_none_or(|f| m <= f))
        .collect())
}

fn mudar(c: &Connection, tabela: &str, id: &str, campos: &[(&str, bool, Value)]) -> Result<(), Erro> {
    for (coluna, mudou, valor) in campos {
        if *mudou {
            c.execute(&format!("UPDATE {tabela} SET {coluna} = ?2 WHERE id = ?1"), params![id, valor])?;
        }
    }
    Ok(())
}

fn texto(t: &Option<String>) -> Value {
    t.clone().map_or(Value::Null, Value::Text)
}

fn ids(c: &Connection, sql: &str, serie: &str, mes: &str) -> Result<Vec<(String, String)>, Erro> {
    Ok(c.prepare(sql)?
        .query_map([serie, mes], |l| Ok((l.get(0)?, l.get(1)?)))?
        .collect::<Result<_, _>>()?)
}

/// Cria uma conta que se repete a partir de `n.mes`.
pub fn criar_conta(c: &Connection, n: &Conta) -> Result<(), Erro> {
    n.conferir()?;
    let id = novo_id()?;
    let recorrencia = if n.anual { "anual" } else { "mensal" };
    let categoria = sugerida(c, &n.categoria, &n.descricao)?;
    c.execute(
        "INSERT INTO provisioned_expenses (id, descricao, valor_previsto, dia_vencimento, recorrencia, valor_variavel, requer_confirmacao, ativo, mes_inicio, mes_fim, categoria_id, account_id)
         VALUES (?1, ?2, ?3, ?4, ?8, ?5, ?5, 1, ?6, ?7, ?9, ?10)",
        params![id, n.descricao.trim(), n.valor, n.dia, n.variavel, n.mes, n.fim, recorrencia, categoria, n.banco],
    )?;
    if n.anual {
        // O app atual não projeta conta anual; com a linha, ele também mostra a primeira.
        garantir_conta(c, &id, &n.mes)?;
    }
    anotar(
        c,
        "provisioned_expenses",
        Some(&id),
        "insert",
        json!({ "descricao": n.descricao.trim(), "valor": n.valor }),
    )
}

/// Leva só o que mudou, para este mês ou também para a série e os próximos meses ainda não pagos.
pub fn editar_conta(c: &Connection, a: &Conta, n: &Conta, alcance: Alcance) -> Result<(), Erro> {
    n.conferir()?;
    let serie = a.serie.as_deref().ok_or_else(|| Erro::falha("Esta conta não se repete."))?;
    let descricao = n.descricao.trim().to_string();
    let (nome, valor, dia) = (descricao != a.descricao, n.valor != a.valor, n.dia != a.dia);
    mudar(
        c,
        "provisioned_expenses",
        serie,
        &[
            ("categoria_id", n.categoria != a.categoria, texto(&n.categoria)),
            ("account_id", n.banco != a.banco, texto(&n.banco)),
        ],
    )?;
    if alcance == Alcance::Seguintes {
        exigir(a.ativa, "Esta conta já foi encerrada. Altere só este mês.")?;
        for m in anteriores(c, "provisioned_expenses", serie, &a.mes)? {
            garantir_conta(c, serie, &m)?;
        }
        let variavel = Value::Integer(n.variavel.into());
        mudar(
            c,
            "provisioned_expenses",
            serie,
            &[
                ("descricao", nome, Value::Text(descricao.clone())),
                ("valor_previsto", valor, Value::Integer(n.valor)),
                ("dia_vencimento", dia, n.dia.map_or(Value::Null, |d| Value::Integer(d.into()))),
                ("valor_variavel", n.variavel != a.variavel, variavel.clone()),
                ("requer_confirmacao", n.variavel != a.variavel, variavel),
                ("mes_fim", n.fim != a.fim, texto(&n.fim)),
            ],
        )?;
        let futuras = "SELECT id, mes_ref FROM expense_instances WHERE provisioned_id = ?1 AND mes_ref > ?2 AND status = 'previsto'";
        for (id, mes) in ids(c, futuras, serie, &a.mes)? {
            mudar(
                c,
                "expense_instances",
                &id,
                &[
                    ("descricao", nome, Value::Text(descricao.clone())),
                    ("valor_previsto", valor, Value::Integer(n.valor)),
                    ("vencimento", dia, texto(&n.dia.map(|d| no_dia(&mes, d)))),
                ],
            )?;
        }
        if let Some(fim) = &n.fim {
            apagar_contas(c, serie, &somar(fim, 1))?;
        }
    }
    let id = garantir_conta(c, serie, &a.mes)?;
    mudar(
        c,
        "expense_instances",
        &id,
        &[
            ("descricao", nome, Value::Text(descricao.clone())),
            ("vencimento", dia, texto(&n.dia.map(|d| no_dia(&a.mes, d)))),
            (
                if n.confirmado { "valor_confirmado" } else { "valor_previsto" },
                true,
                Value::Integer(n.valor),
            ),
            ("valor_confirmado", !n.confirmado, Value::Null),
        ],
    )?;
    situacao(c, &id, n.pago)?;
    anotar(
        c,
        "expense_instances",
        Some(&id),
        "update",
        json!({ "descricao": descricao, "valor": n.valor, "proximas": alcance == Alcance::Seguintes }),
    )
}

fn situacao(c: &Connection, id: &str, pago: bool) -> Result<(), Erro> {
    let n = c.execute(
        "UPDATE expense_instances SET status = CASE WHEN ?2 THEN 'pago' WHEN valor_confirmado IS NULL THEN 'previsto' ELSE 'confirmado' END WHERE id = ?1",
        params![id, pago],
    )?;
    exigir(n == 1, "Esta conta não existe mais.")
}

fn linha_da_conta(c: &Connection, k: &Conta) -> Result<String, Erro> {
    match &k.serie {
        Some(s) => garantir_conta(c, s, &k.mes),
        None => Ok(k.id.clone()),
    }
}

/// Marca como paga ou reabre. Um valor já informado continua valendo.
pub fn pagar_conta(c: &Connection, k: &Conta, pago: bool) -> Result<(), Erro> {
    let id = linha_da_conta(c, k)?;
    situacao(c, &id, pago)?;
    anotar(c, "expense_instances", Some(&id), "update", json!({ "pago": pago }))
}

/// Tira a conta só deste mês, ou a coloca de volta.
pub fn tirar_conta(c: &Connection, k: &Conta, tirar: bool) -> Result<(), Erro> {
    exigir(k.serie.is_some(), "Esta conta não se repete.")?;
    let id = linha_da_conta(c, k)?;
    c.execute(
        "UPDATE expense_instances SET valor_confirmado = CASE WHEN ?2 THEN 0 END WHERE id = ?1",
        params![id, tirar],
    )?;
    situacao(c, &id, tirar)?;
    anotar(c, "expense_instances", Some(&id), "update", json!({ "foraDoMes": tirar }))
}

/// Apaga de `mes` em diante o que não foi pago.
fn apagar_contas(c: &Connection, serie: &str, mes: &str) -> Result<(), Erro> {
    c.execute(
        "DELETE FROM expense_instances WHERE provisioned_id = ?1 AND mes_ref >= ?2 AND (status <> 'pago' OR valor_confirmado = 0)",
        [serie, mes],
    )?;
    Ok(())
}

/// Para de repetir a partir de `mes`. O que já foi pago e os meses anteriores continuam.
pub fn encerrar_conta(c: &Connection, k: &Conta) -> Result<(), Erro> {
    let serie = k.serie.as_deref().ok_or_else(|| Erro::falha("Esta conta não se repete."))?;
    for m in anteriores(c, "provisioned_expenses", serie, &k.mes)? {
        garantir_conta(c, serie, &m)?;
    }
    let fim = if k.pago && !k.fora() { k.mes.clone() } else { somar(&k.mes, -1) };
    apagar_contas(c, serie, &somar(&fim, 1))?;
    let tem_historico: bool = c.query_row(
        "SELECT EXISTS (SELECT 1 FROM expense_instances WHERE provisioned_id = ?1)",
        [serie],
        |l| l.get(0),
    )?;
    if tem_historico {
        c.execute(
            &format!("UPDATE provisioned_expenses SET ativo = 0, mes_fim = ?2, desativada_em = {AGORA} WHERE id = ?1"),
            [serie, &fim],
        )?;
    } else {
        c.execute("DELETE FROM provisioned_expenses WHERE id = ?1", [serie])?;
    }
    anotar(
        c,
        "provisioned_expenses",
        Some(serie),
        if tem_historico { "update" } else { "delete" },
        json!({ "encerradaAte": fim }),
    )
}

/// Últimas contas encerradas que não voltaram: (série, descrição, último mês).
pub fn encerradas(c: &Connection) -> Result<Vec<(String, String, String)>, Erro> {
    Ok(c.prepare(
        "SELECT id, descricao, COALESCE(mes_fim, '') FROM provisioned_expenses p WHERE ativo = 0 AND recorrencia IN ('mensal', 'anual')
           AND NOT EXISTS (SELECT 1 FROM provisioned_expenses q WHERE q.ativo = 1 AND q.descricao = p.descricao)
         ORDER BY desativada_em DESC LIMIT 10",
    )?
    .query_map([], |l| Ok((l.get(0)?, l.get(1)?, l.get(2)?)))?
    .collect::<Result<_, _>>()?)
}

/// Volta a repetir uma conta encerrada a partir de `mes`. É uma série nova: os meses parados continuam sem ela.
pub fn recomecar_conta(c: &Connection, serie: &str, mes: &str) -> Result<(), Erro> {
    conferir_mes(mes)?;
    let pago: bool = c.query_row(
        "SELECT EXISTS (SELECT 1 FROM expense_instances WHERE provisioned_id = ?1 AND mes_ref >= ?2)",
        [serie, mes],
        |l| l.get(0),
    )?;
    exigir(!pago, "Esta conta já está paga neste mês. Escolha um mês depois.")?;
    // A anual volta no mesmo mês do ano em que sempre venceu.
    let anual: Option<String> = c.query_row(
        "SELECT CASE WHEN recorrencia = 'anual' THEN mes_inicio END FROM provisioned_expenses WHERE id = ?1",
        [serie],
        |l| l.get(0),
    )?;
    let mes = &anual.map_or(mes.into(), |i| somar(mes, distancia(mes, &i).rem_euclid(12)));
    let id = novo_id()?;
    c.execute(
        "INSERT INTO provisioned_expenses (id, account_id, descricao, valor_previsto, dia_vencimento, recorrencia, valor_variavel, requer_confirmacao, categoria_id, ativo, mes_inicio)
         SELECT ?2, account_id, descricao, valor_previsto, dia_vencimento, recorrencia, valor_variavel, requer_confirmacao, categoria_id, 1, ?3
         FROM provisioned_expenses WHERE id = ?1",
        [serie, id.as_str(), mes],
    )?;
    anotar(c, "provisioned_expenses", Some(&id), "insert", json!({ "recomecaDe": serie }))
}

// ---------- Receitas ----------

pub(crate) fn receitas(c: &Connection, mes: &str, atual: &str) -> Result<Vec<Receita>, Erro> {
    Ok(c.prepare(&format!(
        "SELECT i.id, i.provisioned_income_id, COALESCE(p.ativo, 0), i.descricao AS nome, i.valor_previsto, i.valor_efetivo, i.valor_variavel, p.mes_fim
         FROM incomes i LEFT JOIN provisioned_incomes p ON p.id = i.provisioned_income_id WHERE i.mes_ref = ?1
         UNION ALL
         SELECT '', p.id, 1, p.descricao, p.valor_previsto, NULL, p.valor_variavel, p.mes_fim FROM provisioned_incomes p
         WHERE {VIGENTE} AND NOT EXISTS (SELECT 1 FROM incomes i WHERE i.provisioned_income_id = p.id AND i.mes_ref = ?1)
         ORDER BY nome"
    ))?
    .query_map([mes], |l| {
        let (previsto, efetivo): (Option<i64>, Option<i64>) = (l.get(4)?, l.get(5)?);
        let variavel = l.get(6)?;
        Ok(Receita {
            id: l.get(0)?,
            serie: l.get(1)?,
            ativa: l.get(2)?,
            mes: mes.into(),
            descricao: l.get(3)?,
            valor: efetivo.or(previsto).unwrap_or(0),
            variavel,
            recebido: efetivo.is_some() || !variavel && mes <= atual,
            fim: l.get(7)?,
        })
    })?
    .collect::<Result<_, _>>()?)
}

fn garantir_receita(c: &Connection, serie: &str, mes: &str, atual: &str) -> Result<String, Erro> {
    let achada = c
        .query_row(
            "SELECT id FROM incomes WHERE provisioned_income_id = ?1 AND mes_ref = ?2",
            [serie, mes],
            |l| l.get(0),
        )
        .optional()?;
    if let Some(id) = achada {
        return Ok(id);
    }
    let id = novo_id()?;
    c.execute(
        &format!(
            "INSERT INTO incomes (id, descricao, mes_ref, valor_previsto, valor_efetivo, confirmado_em, recorrente, valor_variavel, provisioned_income_id)
             SELECT ?2, descricao, ?3, valor_previsto, CASE WHEN valor_variavel = 0 AND ?4 THEN valor_previsto END,
               CASE WHEN valor_variavel = 0 AND ?4 THEN {AGORA} END, 1, valor_variavel, id FROM provisioned_incomes WHERE id = ?1"
        ),
        params![serie, id, mes, mes <= atual],
    )?;
    Ok(id)
}

/// Cria uma receita de um mês só ou, com `repete`, de `n.mes` em diante.
pub fn criar_receita(c: &Connection, n: &Receita, repete: bool, atual: &str) -> Result<(), Erro> {
    conferir_serie(&n.descricao, n.valor, &n.mes, &n.fim)?;
    let id = novo_id()?;
    let descricao = n.descricao.trim();
    if repete {
        c.execute(
            "INSERT INTO provisioned_incomes (id, descricao, valor_previsto, valor_variavel, ativo, mes_inicio, mes_fim) VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6)",
            params![id, descricao, n.valor, n.variavel, n.mes, n.fim],
        )?;
    } else {
        c.execute(
            "INSERT INTO incomes (id, descricao, mes_ref, valor_previsto, recorrente, valor_variavel) VALUES (?1, ?2, ?3, ?4, 0, ?5)",
            params![id, descricao, n.mes, n.valor, n.variavel],
        )?;
        receber(c, &id, n, atual)?;
    }
    anotar(
        c,
        if repete { "provisioned_incomes" } else { "incomes" },
        Some(&id),
        "insert",
        json!({ "descricao": descricao, "valor": n.valor }),
    )
}

/// Grava o valor recebido, ou a previsão enquanto não entrou.
fn receber(c: &Connection, id: &str, n: &Receita, atual: &str) -> Result<(), Erro> {
    let recebido = if n.variavel { n.recebido } else { n.mes.as_str() <= atual };
    let feitos = c.execute(
        &format!(
            "UPDATE incomes SET valor_previsto = CASE WHEN ?3 THEN COALESCE(valor_previsto, ?2) ELSE ?2 END,
               valor_efetivo = CASE WHEN ?3 THEN ?2 END, confirmado_em = CASE WHEN ?3 THEN COALESCE(confirmado_em, {AGORA}) END WHERE id = ?1"
        ),
        params![id, n.valor, recebido],
    )?;
    exigir(feitos == 1, "Esta receita não existe mais.")
}

pub fn editar_receita(c: &Connection, a: &Receita, n: &Receita, alcance: Alcance, atual: &str) -> Result<(), Erro> {
    conferir_serie(&n.descricao, n.valor, &n.mes, &n.fim)?;
    let descricao = n.descricao.trim().to_string();
    let valor = n.valor != a.valor;
    let comuns = [
        ("descricao", descricao != a.descricao, Value::Text(descricao.clone())),
        ("valor_variavel", n.variavel != a.variavel, Value::Integer(n.variavel.into())),
    ];
    if let (Some(serie), Alcance::Seguintes) = (a.serie.as_deref(), alcance) {
        exigir(a.ativa, "Esta receita já foi encerrada. Altere só este mês.")?;
        for m in anteriores(c, "provisioned_incomes", serie, &a.mes)? {
            garantir_receita(c, serie, &m, atual)?;
        }
        mudar(c, "provisioned_incomes", serie, &comuns)?;
        mudar(
            c,
            "provisioned_incomes",
            serie,
            &[
                ("valor_previsto", valor, Value::Integer(n.valor)),
                ("mes_fim", n.fim != a.fim, texto(&n.fim)),
            ],
        )?;
        // As fixas já contam como recebidas quando o mês chega; só fica de fora a que teve o valor ajustado.
        let futuras = "SELECT id, mes_ref FROM incomes WHERE provisioned_income_id = ?1 AND mes_ref > ?2
             AND (valor_efetivo IS NULL OR valor_variavel = 0 AND valor_efetivo = valor_previsto)";
        for (id, _) in ids(c, futuras, serie, &a.mes)? {
            mudar(c, "incomes", &id, &comuns)?;
            if valor {
                c.execute(
                    "UPDATE incomes SET valor_previsto = ?2, valor_efetivo = CASE WHEN valor_efetivo IS NOT NULL THEN ?2 END WHERE id = ?1",
                    params![id, n.valor],
                )?;
            }
        }
        if let Some(fim) = &n.fim {
            apagar_receitas(c, serie, fim)?;
        }
    }
    let id = linha_da_receita(c, a, atual)?;
    mudar(c, "incomes", &id, &comuns)?;
    if alcance == Alcance::Seguintes && valor {
        c.execute("UPDATE incomes SET valor_previsto = ?2 WHERE id = ?1", params![id, n.valor])?;
    }
    receber(c, &id, n, atual)?;
    anotar(
        c,
        "incomes",
        Some(&id),
        "update",
        json!({ "descricao": descricao, "valor": n.valor, "proximas": alcance == Alcance::Seguintes }),
    )
}

fn linha_da_receita(c: &Connection, r: &Receita, atual: &str) -> Result<String, Erro> {
    match &r.serie {
        Some(s) => garantir_receita(c, s, &r.mes, atual),
        None => Ok(r.id.clone()),
    }
}

/// Apaga depois de `mes` o que ainda não foi recebido.
fn apagar_receitas(c: &Connection, serie: &str, mes: &str) -> Result<(), Erro> {
    c.execute(
        "DELETE FROM incomes WHERE provisioned_income_id = ?1 AND mes_ref > ?2 AND (valor_efetivo IS NULL OR valor_efetivo = 0)",
        [serie, mes],
    )?;
    Ok(())
}

/// Exclui a receita de um mês só; a que se repete sai apenas deste mês. Com `tirar` falso, ela volta.
pub fn tirar_receita(c: &Connection, r: &Receita, tirar: bool, atual: &str) -> Result<(), Erro> {
    let id = linha_da_receita(c, r, atual)?;
    if r.serie.is_none() {
        exigir(
            c.execute("DELETE FROM incomes WHERE id = ?1", [&id])? == 1,
            "Esta receita não existe mais.",
        )?;
        return anotar(c, "incomes", Some(&id), "delete", serde_json::Value::Null);
    }
    c.execute(
        &format!("UPDATE incomes SET valor_efetivo = CASE WHEN ?2 THEN 0 END, confirmado_em = CASE WHEN ?2 THEN {AGORA} END WHERE id = ?1"),
        params![id, tirar],
    )?;
    anotar(c, "incomes", Some(&id), "update", json!({ "foraDoMes": tirar }))
}

/// Para de repetir: sai este mês, mesmo recebido, e os próximos ainda não recebidos.
pub fn encerrar_receita(c: &Connection, r: &Receita, atual: &str) -> Result<(), Erro> {
    let serie = r.serie.as_deref().ok_or_else(|| Erro::falha("Esta receita não se repete."))?;
    for m in anteriores(c, "provisioned_incomes", serie, &r.mes)? {
        garantir_receita(c, serie, &m, atual)?;
    }
    c.execute("DELETE FROM incomes WHERE provisioned_income_id = ?1 AND mes_ref = ?2", [serie, &r.mes])?;
    apagar_receitas(c, serie, &r.mes)?;
    let fim = somar(&r.mes, -1);
    c.execute("UPDATE provisioned_incomes SET ativo = 0, mes_fim = ?2 WHERE id = ?1", [serie, &fim])?;
    anotar(c, "provisioned_incomes", Some(serie), "update", json!({ "encerradaAte": fim }))
}

// ---------- Faturas ----------

fn faturas(c: &Connection, mes: &str) -> Result<Vec<Fatura>, Erro> {
    let mut l = vec![];
    for cartao in cartoes(c, mes)? {
        let f = fatura_de(c, cartao, mes)?;
        if f.total != 0 {
            l.push(f);
        }
    }
    Ok(l)
}

pub(crate) fn fatura_de(c: &Connection, cartao: Cartao, mes: &str) -> Result<Fatura, Erro> {
    let total = c.query_row(
        "SELECT COALESCE(SUM(valor_parcela), 0) FROM card_expenses WHERE card_id = ?1 AND invoice_mes = ?2",
        [&cartao.id, mes],
        |l| l.get(0),
    )?;
    let (paga, oficial): (bool, Option<String>) = c
        .query_row(
            "SELECT status = 'paga', vencimento FROM invoices WHERE card_id = ?1 AND mes_ref = ?2",
            [&cartao.id, mes],
            |l| Ok((l.get(0)?, l.get(1)?)),
        )
        .optional()?
        .unwrap_or_default();
    Ok(Fatura {
        vencimento: oficial.or(cartao.vencimento.map(|d| no_dia(mes, d))),
        mes: mes.into(),
        cartao,
        total,
        paga,
    })
}

/// Marca como paga ou reabre. A fatura lida do arquivo do banco volta a "fechada", sem perder essa leitura.
pub fn pagar_fatura(c: &Connection, f: &Fatura, paga: bool) -> Result<(), Erro> {
    let id: Option<String> = c
        .query_row(
            "SELECT id FROM invoices WHERE card_id = ?1 AND mes_ref = ?2",
            [&f.cartao.id, &f.mes],
            |l| l.get(0),
        )
        .optional()?;
    let acao = if id.is_some() { "update" } else { "insert" };
    let id = match id {
        Some(id) => id,
        None => {
            let id = novo_id()?;
            c.execute(
                "INSERT INTO invoices (id, card_id, mes_ref, status) VALUES (?1, ?2, ?3, 'aberta')",
                [&id, &f.cartao.id, &f.mes],
            )?;
            id
        }
    };
    c.execute(
        &format!(
            "UPDATE invoices SET status = CASE WHEN ?2 THEN 'paga' WHEN total_fatura IS NOT NULL THEN 'fechada' ELSE 'aberta' END,
               valor_pago = CASE WHEN ?2 THEN ?3 END, pago_em = CASE WHEN ?2 THEN {AGORA} END WHERE id = ?1"
        ),
        params![id, paga, f.total],
    )?;
    anotar(
        c,
        "invoices",
        Some(&id),
        acao,
        json!({ "paga": paga, "valorPago": paga.then_some(f.total) }),
    )
}

/// Dá como pago tudo o que está em aberto no mês.
pub fn pagar_mes(c: &Connection, mes: &str) -> Result<(), Erro> {
    for k in contas(c, mes)?.iter().filter(|k| !k.pago) {
        pagar_conta(c, k, true)?;
    }
    for f in faturas(c, mes)?.iter().filter(|f| !f.paga) {
        pagar_fatura(c, f, true)?;
    }
    Ok(())
}

// ---------- Pendências ----------

pub fn resolver_aviso(c: &Connection, id: &str) -> Result<(), Erro> {
    c.execute("UPDATE alerts SET status = 'resolvido' WHERE id = ?1", [id])?;
    anotar(c, "alerts", Some(id), "update", json!({ "status": "resolvido" }))
}

/// O que pede atenção no mês, do mais antigo ao mais novo. `hoje` é a data local, "AAAA-MM-DD".
pub fn pendencias(c: &Connection, mes: &str, hoje: &str) -> Result<Vec<Pendencia>, Erro> {
    let atual = hoje.get(..7).unwrap_or(hoje);
    let mut l = vec![];
    let contar = |n: usize| if n == 1 { "1 conta".to_string() } else { format!("{n} contas") };
    let ficou = |n: usize| if n == 1 { "ainda está em aberto" } else { "ainda estão em aberto" };

    let do_mes = fechamento(c, mes, atual)?;
    if mes < atual {
        let n = do_mes.em_aberto();
        if n > 0 {
            l.push(Pendencia {
                texto: format!("{} de {} {}.", contar(n), nome(mes), ficou(n)),
                acao: Acao::PagarMes(mes.into()),
            });
        }
    } else {
        if mes == atual {
            let antes = somar(mes, -1);
            let n = fechamento(c, &antes, atual)?.em_aberto();
            if n > 0 {
                l.push(Pendencia {
                    texto: format!("{} de {} {}.", contar(n), nome(&antes), ficou(n)),
                    acao: Acao::VerMes(antes),
                });
            }
        }
        // Perto da virada, o que vence nos primeiros dias do mês que vem também aparece.
        let seguinte = if mes == atual {
            fechamento(c, &somar(mes, 1), atual)?
        } else {
            Default::default()
        };
        let mut datadas = vec![];
        for k in do_mes.contas.iter().chain(&seguinte.contas).filter(|k| !k.pago) {
            let falta = k.vencimento.as_deref().and_then(|v| dias(hoje, v));
            let perto = falta.is_some_and(|d| d <= ANTECEDENCIA);
            let vence = falta.map(|d| format!(" {}", quando(d, k.vencimento.as_deref().unwrap_or_default())));
            if k.falta_valor() && (perto || k.mes == atual) {
                let texto = format!(
                    "Falta o valor de {}.{}",
                    k.descricao,
                    vence.map_or(String::new(), |v| format!(" Ela{v}."))
                );
                datadas.push((falta, Acao::ValorConta(k.clone()), texto));
            } else if perto {
                datadas.push((
                    falta,
                    Acao::PagarConta(k.clone()),
                    format!("{}{}.", k.descricao, vence.unwrap_or_default()),
                ));
            }
        }
        for f in do_mes.faturas.iter().chain(&seguinte.faturas).filter(|f| !f.paga) {
            let Some(falta) = f.vencimento.as_deref().and_then(|v| dias(hoje, v)) else {
                continue;
            };
            if falta <= ANTECEDENCIA {
                let texto = format!(
                    "A fatura do {} {}.",
                    f.cartao.nome,
                    quando(falta, f.vencimento.as_deref().unwrap_or_default())
                );
                datadas.push((Some(falta), Acao::PagarFatura(f.clone()), texto));
            }
        }
        datadas.sort_by_key(|d| d.0.unwrap_or(i64::MAX));
        l.extend(datadas.into_iter().map(|(_, acao, texto)| Pendencia { texto, acao }));
    }
    if mes <= atual {
        for r in do_mes.receitas.iter().filter(|r| r.falta_valor()) {
            l.push(Pendencia {
                texto: format!("Confirme quanto entrou de {}.", r.descricao),
                acao: Acao::ValorReceita(r.clone()),
            });
        }
    }
    let avisos: Vec<(String, Option<String>, String)> = c
        .prepare("SELECT id, referencia, mensagem FROM alerts WHERE status = 'pendente' ORDER BY rowid DESC")?
        .query_map([], |l| Ok((l.get(0)?, l.get(1)?, l.get(2)?)))?
        .collect::<Result<_, _>>()?;
    for (id, referencia, texto) in avisos {
        // "cartão:AAAA-MM" quando fala de uma fatura.
        let fatura = referencia
            .as_deref()
            .and_then(|r| r.rsplit_once(':'))
            .map(|r| r.1.to_string())
            .filter(|m| conferir_mes(m).is_ok());
        if mes == atual || fatura.as_deref() == Some(mes) {
            l.push(Pendencia {
                texto,
                acao: Acao::Aviso(id, fatura),
            });
        }
    }
    Ok(l)
}

/// Texto curto de até quando a série vale.
pub fn ate(fim: &Option<String>) -> String {
    fim.as_ref().map_or_else(|| "todo mês".into(), |f| format!("até {}", extenso(f)))
}
