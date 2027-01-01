//! "Posso comprar?": como ficam os próximos meses com a compra, e em qual cartão ela cai melhor.
use crate::{banco, banco::Mes, lancamentos::cartoes, patrimonio::a_pagar, Erro};
use nucleo::{
    dinheiro::parcelas,
    mes::{dias, fatura, ler, no_dia, somar},
};
use rusqlite::Connection;

pub const MAIOR_PARCELAMENTO: u32 = 48;
/// A última parcela de uma compra feita hoje ainda cabe na projeção.
const MESES: u32 = MAIOR_PARCELAMENTO + 3;
/// Meses da sobra média.
const MESES_MEDIA: usize = 6;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Projecao {
    pub meses: Vec<Mes>,
    /// Algum mês sem receita usou a média.
    pub estimada: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Opcao {
    pub cartao: String,
    pub nome: String,
    /// Limite menos o que ainda não foi pago. `None` sem limite informado.
    pub livre: Option<i64>,
    /// Fatura de uma compra feita hoje.
    pub fatura: String,
    pub dias: Option<i64>,
    /// Data a partir da qual a compra cai na fatura seguinte, se for ainda neste ciclo.
    pub esperar: Option<String>,
}

impl Mes {
    pub fn sobra(&self) -> i64 {
        self.receita_prevista - self.cartoes - self.recorrentes
    }
}

/// `atual` é o mês de hoje, "AAAA-MM", no relógio de quem usa.
pub fn projecao(c: &Connection, atual: &str) -> Result<Projecao, Erro> {
    let mut meses = (0..MESES as i32)
        .map(|i| banco::mes(c, &somar(atual, i)))
        .collect::<Result<Vec<_>, _>>()?;
    let media: i64 = c.query_row(
        "SELECT CAST(ROUND(COALESCE(AVG(v), 0)) AS INTEGER) FROM (SELECT SUM(COALESCE(valor_efetivo, valor_previsto)) v FROM incomes GROUP BY mes_ref)",
        [],
        |l| l.get(0),
    )?;
    let com: Vec<i64> = meses.iter().map(|m| m.receita_prevista).filter(|r| *r > 0).collect();
    // Receita que se repete só vira linha quando alguém mexe nela; sem linhas, vale a média do que está previsto.
    let media = if media > 0 {
        media
    } else {
        com.iter().sum::<i64>() / com.len().max(1) as i64
    };
    let estimada = media > 0 && com.len() < meses.len();
    for m in meses.iter_mut().filter(|m| m.receita_prevista <= 0) {
        m.receita_prevista = media;
    }
    Ok(Projecao { meses, estimada })
}

impl Projecao {
    pub fn tem_receita(&self) -> bool {
        self.meses.iter().any(|m| m.receita_prevista > 0)
    }

    pub fn sobra_media(&self) -> i64 {
        let l = &self.meses[..MESES_MEDIA.min(self.meses.len())];
        l.iter().map(Mes::sobra).sum::<i64>() / l.len().max(1) as i64
    }

    /// Cada mês que a compra alcança e a sobra dele com a parcela já descontada.
    pub fn com_compra(&self, primeira_fatura: &str, valor: i64, vezes: u32) -> Vec<(&Mes, i64)> {
        let (primeira, demais) = parcelas(valor, vezes);
        self.meses
            .iter()
            .skip_while(|m| m.mes.as_str() < primeira_fatura)
            .take(vezes as usize)
            .enumerate()
            .map(|(i, m)| (m, m.sobra() - if i == 0 { primeira } else { demais }))
            .collect()
    }

    /// O mês que fica mais apertado com a compra.
    pub fn pior(&self, primeira_fatura: &str, valor: i64, vezes: u32) -> Option<(&Mes, i64)> {
        self.com_compra(primeira_fatura, valor, vezes).into_iter().min_by_key(|m| m.1)
    }

    /// Menor número de parcelas em que nenhum mês fica no vermelho.
    pub fn vezes_que_cabem(&self, primeira_fatura: &str, valor: i64, maximo: u32) -> Option<u32> {
        (1..=maximo).find(|n| self.pior(primeira_fatura, valor, *n).is_some_and(|p| p.1 >= 0))
    }

    /// Guardando a sobra de cada mês: quando começa e quando junta o valor. Mês sem sobra não conta.
    pub fn juntar(&self, valor: i64) -> Option<(&str, &str)> {
        let mut inicio = None;
        let mut junto = 0;
        for m in self.meses.iter().filter(|m| m.sobra() > 0) {
            inicio.get_or_insert(m.mes.as_str());
            junto += m.sobra();
            if junto >= valor {
                return Some((inicio?, &m.mes));
            }
        }
        None
    }
}

/// Os cartões em uso, para uma compra feita `hoje` ("AAAA-MM-DD").
pub fn opcoes(c: &Connection, hoje: &str) -> Result<Vec<Opcao>, Erro> {
    let atual = hoje.get(..7).unwrap_or(hoje);
    let dia = ler(hoje).ok_or_else(|| Erro::falha("A data não é válida."))?.2;
    let mut l = vec![];
    for k in cartoes(c, atual)?.into_iter().filter(|k| !k.arquivado) {
        let (disponivel, melhor): (Option<i64>, Option<u32>) =
            c.query_row("SELECT limite_disponivel, melhor_dia_compra FROM cards WHERE id = ?1", [&k.id], |l| {
                Ok((l.get(0)?, l.get(1)?))
            })?;
        // Quem só cadastrou o melhor dia de compra fecha na véspera dele.
        let fecha = k.fechamento.or(melhor.map(|d| if d == 1 { 31 } else { d - 1 }));
        let Some(mes) = fatura(hoje, fecha, k.vencimento) else { continue };
        let livre = match k.limite {
            Some(total) => Some(total - a_pagar(c, Some(&k.id), atual)?),
            None => disponivel,
        };
        // O dia seguinte ao fechamento, se ele ainda não passou.
        let esperar = fecha.filter(|f| dia <= *f).map(|f| {
            let seguinte = no_dia(atual, f + 1);
            if seguinte[8..].parse() == Ok(f + 1) {
                seguinte
            } else {
                format!("{}-01", somar(atual, 1))
            }
        });
        l.push(Opcao {
            dias: k.vencimento.and_then(|d| dias(hoje, &no_dia(&mes, d))),
            cartao: k.id,
            nome: k.nome,
            livre,
            fatura: mes,
            esperar,
        });
    }
    Ok(l)
}

impl Opcao {
    pub fn cabe(&self, valor: i64) -> Option<bool> {
        self.livre.map(|l| l >= valor)
    }
}

/// Primeiro onde cabe no limite; entre esses, onde se paga mais tarde.
pub fn ordenar(l: &mut [Opcao], valor: i64) {
    l.sort_by_key(|o| {
        let limite = match o.cabe(valor) {
            Some(true) => 0,
            None => 1,
            Some(false) => 2,
        };
        (limite, std::cmp::Reverse(o.dias), o.nome.clone())
    });
}
