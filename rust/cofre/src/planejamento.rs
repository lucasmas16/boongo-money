//! Planejamento: limite por categoria, contas que se repetem e assinaturas no cartão.
use crate::{
    fechamento::{contas, Conta},
    lancamentos::{anotar, categorias, exigir, gastos, todos_os_gastos, Gasto},
    novo_id, Erro,
};
use nucleo::{
    categoria::padrao,
    mes::{distancia, somar},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::json;
use std::collections::{BTreeMap, HashMap};

/// Meses fechados usados na média.
const MESES_MEDIA: i32 = 3;

// ---------- Orçamento ----------

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Categoria {
    /// Vazio para uma categoria nova.
    pub id: String,
    pub nome: String,
    /// Quanto a pessoa quer gastar por mês.
    pub limite: Option<i64>,
    pub gasto: i64,
    /// Média dos últimos meses que tiveram algum gasto.
    pub media: i64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Orcamento {
    /// Primeiro as que têm limite, da mais apertada para a mais folgada; depois as outras, por gasto.
    pub categorias: Vec<Categoria>,
    pub sem_categoria: i64,
}

impl Categoria {
    /// Quanto do limite já foi, em %. Sem limite, zero.
    pub fn uso(&self) -> i64 {
        self.limite.filter(|l| *l > 0).map_or(0, |l| self.gasto * 100 / l)
    }
    pub fn passou(&self) -> bool {
        self.limite.is_some_and(|l| self.gasto > l)
    }
}

impl Orcamento {
    pub fn com_limite(&self) -> impl Iterator<Item = &Categoria> {
        self.categorias.iter().filter(|k| k.limite.is_some())
    }
}

/// Gasto por categoria no mês: faturas, contas e gastos fora do cartão. Estorno desconta.
fn por_categoria(c: &Connection, mes: &str) -> Result<HashMap<Option<String>, i64>, Erro> {
    let mut m = HashMap::new();
    for g in gastos(c, mes)? {
        *m.entry(g.categoria).or_default() += g.valor;
    }
    for k in contas(c, mes)? {
        *m.entry(k.categoria).or_default() += k.valor;
    }
    Ok(m)
}

pub fn orcamento(c: &Connection, mes: &str) -> Result<Orcamento, Erro> {
    let agora = por_categoria(c, mes)?;
    let antes = (1..=MESES_MEDIA)
        .map(|i| por_categoria(c, &somar(mes, -i)))
        .collect::<Result<Vec<_>, _>>()?;
    let com_dados = antes.iter().filter(|m| !m.is_empty()).count().max(1) as i64;
    let limites: HashMap<String, Option<i64>> = c
        .prepare("SELECT id, orcamento_mensal FROM categories")?
        .query_map([], |l| Ok((l.get(0)?, l.get(1)?)))?
        .collect::<Result<_, _>>()?;
    let mut l: Vec<Categoria> = categorias(c)?
        .into_iter()
        .map(|(id, nome)| {
            let chave = Some(id);
            let media = antes.iter().filter_map(|m| m.get(&chave)).sum::<i64>() / com_dados;
            let gasto = agora.get(&chave).copied().unwrap_or(0);
            let id = chave.unwrap_or_default();
            Categoria {
                limite: limites.get(&id).copied().flatten(),
                id,
                nome,
                gasto,
                media,
            }
        })
        .collect();
    // A ordem alfabética, que já vem pronta, desempata.
    l.sort_by_key(|k| (k.limite.is_none(), std::cmp::Reverse(k.uso()), std::cmp::Reverse(k.gasto)));
    Ok(Orcamento {
        categorias: l,
        sem_categoria: agora.get(&None).copied().unwrap_or(0),
    })
}

/// Cria (sem id) ou altera nome e limite.
pub fn salvar_categoria(c: &Connection, k: &Categoria) -> Result<(), Erro> {
    let nome = k.nome.trim();
    exigir(!padrao(nome).is_empty(), "Informe o nome da categoria.")?;
    exigir(k.limite.is_none_or(|l| l > 0), "O limite precisa ser maior que zero.")?;
    let repetida = categorias(c)?.iter().any(|(id, n)| *id != k.id && padrao(n) == padrao(nome));
    exigir(!repetida, "Já existe uma categoria com esse nome.")?;
    let novo = k.id.is_empty();
    let id = if novo { novo_id()? } else { k.id.clone() };
    let n = c.execute(
        if novo {
            "INSERT INTO categories (id, nome, orcamento_mensal) VALUES (?1, ?2, ?3)"
        } else {
            "UPDATE categories SET nome = ?2, orcamento_mensal = ?3 WHERE id = ?1"
        },
        params![id, nome, k.limite],
    )?;
    exigir(n == 1, "Esta categoria não existe mais.")?;
    anotar(
        c,
        "categories",
        Some(&id),
        if novo { "insert" } else { "update" },
        json!({ "nome": nome, "limite": k.limite }),
    )
}

pub fn categoria_em_uso(c: &Connection, id: &str) -> Result<bool, Erro> {
    Ok(c.query_row(
        "SELECT EXISTS (SELECT 1 FROM card_expenses WHERE categoria_id = ?1 UNION ALL SELECT 1 FROM provisioned_expenses WHERE categoria_id = ?1
           UNION ALL SELECT 1 FROM app_meta WHERE key LIKE 'categoria:%' AND value = ?1)",
        [id],
        |l| l.get(0),
    )?)
}

/// Só exclui categoria sem nenhum gasto; as regras aprendidas para ela saem junto.
pub fn excluir_categoria(c: &Connection, id: &str) -> Result<(), Erro> {
    exigir(!categoria_em_uso(c, id)?, "Esta categoria tem gastos e não pode ser excluída.")?;
    c.execute("DELETE FROM merchant_rules WHERE categoria_id = ?1", [id])?;
    c.execute("DELETE FROM categories WHERE id = ?1", [id])?;
    anotar(c, "categories", Some(id), "delete", serde_json::Value::Null)
}

// ---------- O que se repete ----------

#[derive(Clone, Debug, PartialEq)]
pub struct Assinatura {
    /// Próxima cobrança; é ela que abre para editar.
    pub gasto: Gasto,
    /// Mudança de preço já lançada: mês e valor.
    pub depois: Option<(String, i64)>,
    /// Última fatura lançada.
    pub ate: String,
    /// Continua depois do mês atual.
    pub segue: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Fixos {
    pub mensais: Vec<Conta>,
    /// A próxima vez de cada uma, da mais perto para a mais longe.
    pub anuais: Vec<Conta>,
    pub assinaturas: Vec<Assinatura>,
    /// Cobranças do cartão que se repetem, mas não foram marcadas como assinatura.
    pub parecem: Vec<Gasto>,
}

impl Fixos {
    pub fn total_mensais(&self) -> i64 {
        self.mensais.iter().map(|k| k.valor).sum()
    }
    pub fn total_anuais(&self) -> i64 {
        self.anuais.iter().map(|k| k.valor).sum()
    }
    /// Quem termina neste mês não conta.
    pub fn total_assinaturas(&self) -> i64 {
        self.assinaturas.iter().filter(|a| a.segue).map(|a| a.gasto.valor).sum()
    }
    /// Quanto separar por mês para as contas do ano, arredondado para cima.
    pub fn reserva(&self) -> i64 {
        (self.total_anuais() + 11) / 12
    }
    pub fn por_mes(&self) -> i64 {
        self.total_mensais() + self.total_assinaturas() + self.reserva()
    }
}

/// `atual` é o mês de hoje, "AAAA-MM", no relógio de quem usa.
pub fn fixos(c: &Connection, atual: &str) -> Result<Fixos, Erro> {
    let mut f = Fixos::default();
    let series: Vec<(String, bool, Option<String>, Option<String>)> = c
        .prepare(
            "SELECT id, recorrencia = 'anual', mes_inicio, mes_fim FROM provisioned_expenses WHERE ativo = 1 AND recorrencia IN ('mensal', 'anual')",
        )?
        .query_map([], |l| Ok((l.get(0)?, l.get(1)?, l.get(2)?, l.get(3)?)))?
        .collect::<Result<_, _>>()?;
    let mut meses: HashMap<String, Vec<Conta>> = HashMap::new();
    for (id, anual, inicio, fim) in series {
        let primeiro = inicio.filter(|i| i.as_str() > atual).unwrap_or_else(|| atual.into());
        // Pula o mês em que a conta foi tirada e, na anual, a vez que já foi paga.
        for m in (0..if anual { 25 } else { 3 }).map(|i| somar(&primeiro, i)) {
            if fim.as_ref().is_some_and(|f| m > *f) {
                break;
            }
            if !meses.contains_key(&m) {
                meses.insert(m.clone(), contas(c, &m)?);
            }
            let achada = meses[&m].iter().find(|k| k.serie.as_ref() == Some(&id));
            if let Some(k) = achada.filter(|k| !k.fora() && !(anual && k.pago)) {
                if anual { &mut f.anuais } else { &mut f.mensais }.push(k.clone());
                break;
            }
        }
    }
    f.mensais
        .sort_by(|a, b| b.valor.cmp(&a.valor).then_with(|| a.descricao.cmp(&b.descricao)));
    f.anuais
        .sort_by(|a, b| (&a.mes, &a.vencimento, &a.descricao).cmp(&(&b.mes, &b.vencimento, &b.descricao)));
    let gastos = todos_os_gastos(c)?;
    f.assinaturas = assinaturas(&gastos, atual);
    f.parecem = parecem(&gastos, &f.assinaturas, atual);
    Ok(f)
}

/// Cada assinatura vale pela cobrança deste mês ou pela próxima. Preço antigo e cancelada não entram na conta.
fn assinaturas(gastos: &[Gasto], atual: &str) -> Vec<Assinatura> {
    let mut grupos: BTreeMap<&str, Vec<&Gasto>> = BTreeMap::new();
    for g in gastos.iter().filter(|g| g.recorrente && g.fatura.as_str() >= atual) {
        grupos.entry(g.grupo.as_ref().unwrap_or(&g.id)).or_default().push(g);
    }
    let mut l: Vec<Assinatura> = grupos
        .into_values()
        .map(|mut l| {
            l.sort_by(|a, b| a.fatura.cmp(&b.fatura));
            let ate = l[l.len() - 1].fatura.clone();
            Assinatura {
                gasto: l[0].clone(),
                depois: l.iter().find(|g| g.valor != l[0].valor).map(|g| (g.fatura.clone(), g.valor)),
                segue: ate.as_str() > atual,
                ate,
            }
        })
        .collect();
    l.sort_by(|a, b| (!a.segue, -a.gasto.valor, &a.gasto.onde).cmp(&(!b.segue, -b.gasto.valor, &b.gasto.onde)));
    l
}

/// Uma cobrança por mês, no mesmo lugar, nos últimos 3 meses, com no máximo um reajuste.
fn parecem(gastos: &[Gasto], assinaturas: &[Assinatura], atual: &str) -> Vec<Gasto> {
    let mut lugares: BTreeMap<(&str, String), BTreeMap<&str, Vec<&Gasto>>> = BTreeMap::new();
    for g in gastos
        .iter()
        .filter(|g| g.grupo.is_none() && !g.recorrente && g.parcela.is_none() && g.valor > 0)
    {
        let lugar = lugares.entry((&g.cartao, padrao(&g.onde))).or_default();
        lugar.entry(&g.fatura).or_default().push(g);
    }
    for a in assinaturas {
        lugares.remove(&(a.gasto.cartao.as_str(), padrao(&a.gasto.onde)));
    }
    let mut l: Vec<Gasto> = lugares
        .into_values()
        .filter_map(|meses| {
            let ultimas: Vec<(&str, &Gasto)> = meses
                .iter()
                .rev()
                .take(3)
                .map(|(m, l)| (l.len() == 1).then(|| (*m, l[0])))
                .collect::<Option<_>>()?;
            let [(m0, g0), (m1, g1), (m2, g2)] = ultimas[..] else { return None };
            let seguidas = distancia(m1, m0) == 1 && distancia(m2, m1) == 1;
            // A fatura deste mês pode ainda não ter chegado.
            let recente = m0 >= somar(atual, -1).as_str();
            let reajuste = g0.valor == g1.valor || g1.valor == g2.valor;
            let parecido = g0.valor * 2 <= g2.valor * 3 && g2.valor * 2 <= g0.valor * 3;
            (seguidas && recente && reajuste && parecido).then(|| g0.clone())
        })
        .collect();
    l.sort_by(|a, b| b.valor.cmp(&a.valor).then_with(|| a.onde.cmp(&b.onde)));
    l
}

/// Lança a assinatura em mais 12 faturas, com o preço da última.
pub fn renovar_assinatura(c: &Connection, g: &Gasto) -> Result<(), Erro> {
    let grupo = g.grupo.as_deref().ok_or_else(|| Erro::falha("Este gasto não se repete."))?;
    let ultima: Option<(String, String)> = c
        .query_row(
            "SELECT id, invoice_mes FROM card_expenses WHERE grupo_parcelamento_id = ?1 AND recorrente = 1 ORDER BY invoice_mes DESC LIMIT 1",
            [grupo],
            |l| Ok((l.get(0)?, l.get(1)?)),
        )
        .optional()?;
    let (id, mes) = ultima.ok_or_else(|| Erro::falha("Esta assinatura não existe mais."))?;
    for i in 1..=12 {
        c.execute(
            "INSERT INTO card_expenses (id, card_id, invoice_mes, estabelecimento, descricao, data_compra, valor_parcela, valor_total_compra,
               grupo_parcelamento_id, recorrente, origem, categoria_id, status_conciliacao, created_at)
             SELECT ?2, card_id, ?3, estabelecimento, descricao, data_compra, valor_parcela, valor_parcela, grupo_parcelamento_id, 1,
               'manual', categoria_id, 'pendente', created_at FROM card_expenses WHERE id = ?1",
            params![id, novo_id()?, somar(&mes, i)],
        )?;
    }
    anotar(c, "card_expenses", Some(grupo), "insert", json!({ "renovadaAte": somar(&mes, 12) }))
}
