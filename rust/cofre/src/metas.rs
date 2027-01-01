//! Metas, com o dinheiro que já está investido nelas, e a reserva de emergência.
use crate::{
    banco,
    lancamentos::{anotar, conferir_data, exigir},
    novo_id,
    patrimonio::patrimonio,
    Erro,
};
use nucleo::mes::{distancia, somar};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

/// Meses de gasto que a reserva deve cobrir: o mínimo e o recomendado.
pub const MINIMO: i64 = 3;
pub const RECOMENDADO: i64 = 6;

/// Quanto de um investimento é desta meta.
#[derive(Clone, Debug, PartialEq)]
pub struct Parte {
    pub investimento: String,
    pub percentual: i64,
    /// Valor do investimento inteiro.
    pub valor: i64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Meta {
    /// Vazio para uma meta nova.
    pub id: String,
    pub descricao: String,
    pub alvo: i64,
    pub data: Option<String>,
    pub concluida: bool,
    pub partes: Vec<Parte>,
}

impl Meta {
    pub fn alcancado(&self) -> i64 {
        (self.partes.iter().map(|p| p.valor * p.percentual).sum::<i64>() + 50) / 100
    }
    pub fn falta(&self) -> i64 {
        (self.alvo - self.alcancado()).max(0)
    }
    /// Quanto guardar por mês até a data, contando este mês. `None` sem data, com o prazo vencido ou já alcançada.
    pub fn por_mes(&self, atual: &str) -> Option<i64> {
        let meses = i64::from(distancia(atual, self.data.as_deref()?.get(..7)?).max(-1));
        let falta = self.falta();
        // Quem tem até março e está em dezembro guarda em dezembro, janeiro e fevereiro.
        (meses >= 0 && falta > 0 && !self.concluida).then(|| (falta + meses.max(1) - 1) / meses.max(1))
    }
}

/// As em andamento primeiro, pela data; sem data, no fim.
pub fn metas(c: &Connection) -> Result<Vec<Meta>, Erro> {
    let mut l: Vec<Meta> = c
        .prepare(
            "SELECT id, descricao, valor_alvo, data_alvo, status = 'concluida' FROM goals WHERE status <> 'cancelada'
             ORDER BY status = 'concluida', data_alvo IS NULL, data_alvo, descricao",
        )?
        .query_map([], |l| {
            Ok(Meta {
                id: l.get(0)?,
                descricao: l.get(1)?,
                alvo: l.get(2)?,
                data: l.get(3)?,
                concluida: l.get(4)?,
                partes: vec![],
            })
        })?
        .collect::<Result<_, _>>()?;
    let mut partes = c.prepare(
        "SELECT gi.investment_id, gi.percentual, COALESCE(i.valor_atual, i.valor_aportado) FROM goal_investments gi
         JOIN investments i ON i.id = gi.investment_id WHERE gi.goal_id = ?1 ORDER BY i.instituicao, i.id",
    )?;
    for m in &mut l {
        m.partes = partes
            .query_map([&m.id], |l| {
                Ok(Parte {
                    investimento: l.get(0)?,
                    percentual: l.get(1)?,
                    valor: l.get(2)?,
                })
            })?
            .collect::<Result<_, _>>()?;
    }
    Ok(l)
}

/// O mesmo dinheiro não pode contar em duas metas em andamento.
fn conferir_partes(c: &Connection, m: &Meta) -> Result<(), Erro> {
    for p in &m.partes {
        exigir((1..=100).contains(&p.percentual), "A parte do investimento vai de 1% a 100%.")?;
        let (nome, usado): (String, i64) = c.query_row(
            "SELECT i.instituicao, (SELECT COALESCE(SUM(gi.percentual), 0) FROM goal_investments gi JOIN goals g ON g.id = gi.goal_id AND g.status = 'ativa'
               WHERE gi.investment_id = i.id AND gi.goal_id <> ?2) FROM investments i WHERE i.id = ?1",
            [&p.investimento, &m.id],
            |l| Ok((l.get(0)?, l.get(1)?)),
        )?;
        let livre = (100 - usado).max(0);
        let texto = if livre == 0 {
            format!("{nome} já está todo em outras metas.")
        } else {
            format!("Só {livre}% de {nome} está livre. O resto já está em outras metas.")
        };
        exigir(p.percentual <= livre, &texto)?;
    }
    Ok(())
}

/// Cria (sem id) ou atualiza, com os investimentos que fazem parte dela.
pub fn salvar_meta(c: &Connection, m: &Meta) -> Result<(), Erro> {
    exigir(!m.descricao.trim().is_empty(), "Informe a meta.")?;
    exigir(m.alvo > 0, "Informe o valor.")?;
    conferir_data(&m.data)?;
    if !m.concluida {
        conferir_partes(c, m)?;
    }
    let novo = m.id.is_empty();
    let id = if novo { novo_id()? } else { m.id.clone() };
    let status = if m.concluida { "concluida" } else { "ativa" };
    let feitos = c.execute(
        if novo {
            "INSERT INTO goals (id, descricao, valor_alvo, data_alvo, status) VALUES (?1, ?2, ?3, ?4, ?5)"
        } else {
            "UPDATE goals SET descricao = ?2, valor_alvo = ?3, data_alvo = ?4, status = ?5 WHERE id = ?1"
        },
        params![id, m.descricao.trim(), m.alvo, m.data, status],
    )?;
    exigir(feitos == 1, "Esta meta não existe mais.")?;
    c.execute("DELETE FROM goal_investments WHERE goal_id = ?1", [&id])?;
    for p in &m.partes {
        c.execute(
            "INSERT INTO goal_investments (goal_id, investment_id, percentual) VALUES (?1, ?2, ?3)",
            params![id, p.investimento, p.percentual],
        )?;
    }
    let acao = if novo { "insert" } else { "update" };
    anotar(
        c,
        "goals",
        Some(&id),
        acao,
        json!({ "descricao": m.descricao.trim(), "valor": m.alvo, "status": status }),
    )
}

pub fn excluir_meta(c: &Connection, id: &str) -> Result<(), Erro> {
    c.execute("DELETE FROM goal_investments WHERE goal_id = ?1", [id])?;
    c.execute("DELETE FROM goals WHERE id = ?1", [id])?;
    anotar(c, "goals", Some(id), "delete", Value::Null)
}

// ---------- Reserva de emergência ----------

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Reserva {
    /// Média por mês.
    pub gasto: i64,
    /// A média é dos últimos meses; sem histórico, do que já está comprometido nos próximos.
    pub do_historico: bool,
    /// Contas bancárias e investimentos que não estão em metas.
    pub guardado: i64,
}

impl Reserva {
    /// Meses de gasto cobertos, em décimos.
    pub fn decimos(&self) -> i64 {
        if self.gasto > 0 {
            self.guardado.max(0) * 10 / self.gasto
        } else {
            0
        }
    }
    pub fn falta(&self, meses: i64) -> i64 {
        (self.gasto * meses - self.guardado).max(0)
    }
}

pub fn reserva(c: &Connection, atual: &str) -> Result<Reserva, Erro> {
    let media = |meses: &mut dyn Iterator<Item = i32>| -> Result<i64, Erro> {
        let gastos = meses
            .map(|i| banco::mes(c, &somar(atual, i)).map(|m| m.cartoes + m.recorrentes))
            .collect::<Result<Vec<_>, _>>()?;
        let com: Vec<i64> = gastos.into_iter().filter(|g| *g > 0).collect();
        Ok(com.iter().sum::<i64>() / com.len().max(1) as i64)
    };
    // Os próximos meses só têm parcelas e contas fixas; os que passaram têm também as compras do dia a dia.
    let passados = media(&mut (1..=3).map(|i| -i))?;
    let gasto = if passados > 0 { passados } else { media(&mut (0..6))? };
    let p = patrimonio(c, atual)?;
    let em_metas: i64 = metas(c)?.iter().filter(|m| !m.concluida).map(Meta::alcancado).sum();
    Ok(Reserva {
        gasto,
        do_historico: passados > 0,
        guardado: p.contas + (p.investido - em_metas).max(0),
    })
}
