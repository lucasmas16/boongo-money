//! Fatura e extrato importados: mostra antes o que vai mudar e grava nas mesmas tabelas do aplicativo atual.
use crate::{
    lancamentos::*,
    novo_id,
    patrimonio::{salvar_conta_bancaria, ContaBancaria},
    Erro,
};
use nucleo::{
    arquivo::{Extrato, Fatura, LinhaExtrato, LinhaFatura, Tipo},
    categoria::padrao,
    dinheiro::formatar,
    mes::{dias, extenso, no_dia, somar},
};
use rusqlite::{params, Connection};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    cmp::Reverse,
    collections::{HashMap, HashSet},
};

const AGORA: &str = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
/// Até quantos dias de diferença a compra digitada e a da fatura ainda são a mesma, sem perguntar.
const DIAS_DE_FOLGA: i64 = 5;

/// Identifica o arquivo, com o mesmo cálculo do aplicativo atual.
pub fn resumo(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

/// Nome do banco de um código do arquivo.
pub fn nome_do_banco(codigo: &str) -> &'static str {
    EMISSORES.iter().find(|e| e.0 == codigo).map_or("Outro banco", |e| e.1)
}

/// Se o arquivo já entrou neste cartão ou nesta conta.
pub fn ja_importado(c: &Connection, resumo: &str, destino: &str) -> Result<bool, Erro> {
    Ok(c.query_row(
        "SELECT EXISTS (SELECT 1 FROM import_batches WHERE file_hash = ?1 AND (card_id = ?2 OR account_id = ?2))",
        [resumo, destino],
        |l| l.get(0),
    )?)
}

/// Se o arquivo já entrou neste cofre, em qualquer lugar.
pub fn foi_importado(c: &Connection, resumo: &str) -> Result<bool, Erro> {
    Ok(
        c.query_row("SELECT EXISTS (SELECT 1 FROM import_batches WHERE file_hash = ?1)", [resumo], |l| {
            l.get(0)
        })?,
    )
}

fn registrar(c: &Connection, resumo: &str, o_que: &str, cartao: Option<&str>, conta: Option<&str>, feito: serde_json::Value) -> Result<(), Erro> {
    c.execute(
        &format!(
            "INSERT INTO import_batches (id, file_hash, banco, card_id, account_id, imported_at, resultado) VALUES (?1, ?2, ?3, ?4, ?5, {AGORA}, ?6)"
        ),
        params![novo_id()?, resumo, o_que, cartao, conta, feito.to_string()],
    )?;
    anotar(c, "import_batches", Some(resumo), "insert", feito)
}

/// Troca os avisos em aberto deste assunto pelos novos: importar de novo não repete aviso.
fn avisar(c: &Connection, sobre: &str, avisos: &[(&str, String)]) -> Result<(), Erro> {
    c.execute("DELETE FROM alerts WHERE referencia = ?1 AND status = 'pendente'", [sobre])?;
    for (tipo, texto) in avisos {
        c.execute(
            "INSERT INTO alerts (id, tipo, referencia, mensagem, status) VALUES (?1, ?2, ?3, ?4, 'pendente')",
            params![novo_id()?, tipo, sobre, texto],
        )?;
    }
    Ok(())
}

/// "A (R$ 1,00), B (R$ 2,00) e mais 3".
fn citar<'a>(itens: impl Iterator<Item = (&'a str, i64)>) -> String {
    let todos: Vec<String> = itens.map(|(nome, valor)| format!("{nome} ({})", formatar(valor))).collect();
    match todos.len() {
        0..=3 => todos.join(", "),
        n => format!("{} e mais {}", todos[..2].join(", "), n - 2),
    }
}

// ---------- Fatura ----------

#[derive(Clone, Debug, PartialEq)]
pub enum Situacao {
    /// Pagamento da fatura anterior: não entra.
    Fora,
    Nova,
    /// A pessoa já tinha lançado.
    Igual(Gasto),
    /// Deve ser o mesmo gasto, mas a data ou o valor mudou: a pessoa confirma.
    Parecida(Gasto),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Item {
    pub linha: LinhaFatura,
    pub situacao: Situacao,
    /// Nova: entra. Parecida: é o mesmo gasto (se não, entra separada).
    pub sim: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Destino {
    Fica,
    /// Passa para a próxima fatura, com as parcelas seguintes.
    Proxima,
    Sai,
}

/// O que a importação de uma fatura vai fazer. A pessoa ajusta antes de confirmar.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Previa {
    pub itens: Vec<Item>,
    /// Lançados neste mês que não vieram na fatura.
    pub sobrando: Vec<(Gasto, Destino)>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Importada {
    pub novas: usize,
    /// Já estavam lançadas e foram conferidas.
    pub conferidas: usize,
    /// Parcelas lançadas nos próximos meses.
    pub futuras: usize,
}

const COMUNS: [&str; 7] = ["parcela", "ltda", "me", "epp", "com", "br", "bill"];

/// De 0 a 1, o quanto dois nomes devem ser do mesmo lugar. O digitado costuma ser um apelido do que vem na fatura.
fn semelhanca(a: &str, b: &str) -> f64 {
    let (a, b) = (padrao(a), padrao(b));
    let palavras = |s: &str| -> HashSet<String> { s.split(' ').filter(|p| !p.is_empty() && !COMUNS.contains(p)).map(String::from).collect() };
    let junto = |s: &str| -> String { s.split(' ').filter(|p| !COMUNS.contains(p)).collect() };
    let (ja, jb) = (junto(&a), junto(&b));
    if ja.is_empty() || jb.is_empty() {
        return 0.0;
    }
    if ja == jb {
        return 1.0;
    }
    if ja.contains(&jb) || jb.contains(&ja) {
        return 0.9;
    }
    let (pa, pb) = (palavras(&a), palavras(&b));
    let comuns = pa
        .iter()
        .filter(|t| t.len() >= 3 && pb.iter().any(|u| u.contains(*t) || t.contains(u.as_str())))
        .count();
    comuns as f64 / pa.len().min(pb.len()).max(1) as f64
}

/// Quão certo é que o gasto lançado seja a linha da fatura. Maior é melhor; `None` é não.
fn combina(g: &Gasto, l: &LinhaFatura) -> Option<(u8, u32, Reverse<i64>)> {
    let nome = semelhanca(&g.onde, &l.descricao);
    let distante = g.data.as_deref().zip(l.data.as_deref()).and_then(|(a, b)| dias(a, b)).map_or(0, i64::abs);
    let igual = g.valor == l.valor;
    // Quem começou a anotar no meio da compra costuma errar a parcela em uma.
    let (exata, vizinha) = match (g.parcela, l.parcela) {
        (Some((n, t)), Some((m, u))) => (n == m && t == u, t == u && n.abs_diff(m) == 1),
        _ => (true, false),
    };
    let centavos = g
        .parcela
        .zip(l.parcela)
        .is_some_and(|(a, b)| a.1 == b.1 && (g.valor - l.valor).abs() <= i64::from(a.1));
    let reajuste = g.recorrente && l.parcela.is_none() && l.valor > 0 && (g.valor / 2..=g.valor * 2).contains(&l.valor);
    let classe = if igual && exata {
        3
    } else if igual && vizinha {
        2
    } else if centavos && (exata || vizinha) && nome >= 0.5 {
        1
    } else if reajuste && nome >= 0.9 {
        0
    } else {
        return None;
    };
    Some((classe, (nome * 100.0) as u32, Reverse(distante)))
}

/// Compara a fatura com o que já está lançado no cartão e no mês. Não grava nada.
pub fn conferir_fatura(c: &Connection, f: &Fatura, cartao: &str, mes: &str) -> Result<Previa, Erro> {
    let mut lancados = gastos(c, mes)?;
    lancados.retain(|g| g.cartao == cartao);
    let mut pares = Vec::new();
    for (i, l) in f.linhas.iter().enumerate().filter(|(_, l)| l.tipo != Tipo::Pagamento) {
        for (j, g) in lancados.iter().enumerate() {
            if let Some(nota) = combina(g, l) {
                pares.push((nota, Reverse(i), Reverse(j)));
            }
        }
    }
    // Do par mais certo para o menos certo, cada linha e cada gasto uma vez só.
    pares.sort_by(|a, b| b.cmp(a));
    let mut da_linha: HashMap<usize, usize> = HashMap::new();
    let mut usados = HashSet::new();
    for (_, Reverse(i), Reverse(j)) in pares {
        if !da_linha.contains_key(&i) && usados.insert(j) {
            da_linha.insert(i, j);
        }
    }
    let itens = f.linhas.iter().enumerate().map(|(i, l)| {
        let situacao = if l.tipo == Tipo::Pagamento {
            Situacao::Fora
        } else if let Some(g) = da_linha.get(&i).map(|j| lancados[*j].clone()) {
            // Em parcela e assinatura, a data guardada é a da primeira compra.
            let data_vale = !g.recorrente && g.parcela.is_none();
            let distante = g
                .data
                .as_deref()
                .zip(l.data.as_deref())
                .and_then(|(a, b)| dias(a, b))
                .is_some_and(|d| d.abs() > DIAS_DE_FOLGA);
            let mudou_valor = g.valor != l.valor && l.parcela.is_none();
            if data_vale && distante || mudou_valor {
                Situacao::Parecida(g)
            } else {
                Situacao::Igual(g)
            }
        } else {
            Situacao::Nova
        };
        Item {
            linha: l.clone(),
            sim: situacao != Situacao::Fora,
            situacao,
        }
    });
    let itens = itens.collect();
    let conciliados: HashSet<String> = c
        .prepare("SELECT id FROM card_expenses WHERE card_id = ?1 AND invoice_mes = ?2 AND status_conciliacao = 'conciliado'")?
        .query_map([cartao, mes], |l| l.get(0))?
        .collect::<Result<_, _>>()?;
    let sobrando = lancados
        .into_iter()
        .enumerate()
        .filter(|(j, g)| !usados.contains(j) && !conciliados.contains(&g.id));
    Ok(Previa {
        itens,
        sobrando: sobrando.map(|(_, g)| (g, Destino::Fica)).collect(),
    })
}

impl Previa {
    /// Quanto a fatura vai somar no app depois de importada.
    pub fn soma(&self) -> i64 {
        let itens: i64 = self.itens.iter().filter(|i| i.entra()).map(|i| i.linha.valor).sum();
        let separados: i64 = self.itens.iter().filter_map(Item::separado).map(|g| g.valor).sum();
        let ficam: i64 = self.sobrando.iter().filter(|s| s.1 == Destino::Fica).map(|s| s.0.valor).sum();
        itens + separados + ficam
    }
}

impl Item {
    fn entra(&self) -> bool {
        match self.situacao {
            Situacao::Fora => false,
            Situacao::Nova => self.sim,
            _ => true,
        }
    }
    /// O gasto parecido que a pessoa disse ser outro.
    fn separado(&self) -> Option<&Gasto> {
        match &self.situacao {
            Situacao::Parecida(g) if !self.sim => Some(g),
            _ => None,
        }
    }
}

/// Cartão novo, com o que a fatura traz.
pub fn cartao_da_fatura(f: &Fatura) -> Cartao {
    let banco = nome_do_banco(f.banco);
    Cartao {
        nome: f.final_unico().map_or_else(|| banco.to_string(), |n| format!("{banco} {n}")),
        emissor: Some(f.banco.into()),
        final_: f.final_unico().map(String::from),
        limite: f.limite,
        vencimento: f.vencimento.as_deref().and_then(|v| v[8..].parse().ok()),
        fechamento: f.fechamento,
        ..Default::default()
    }
}

/// Grava a fatura como mostrado na prévia: nada entra duas vezes e o total do banco vale.
pub fn importar_fatura(c: &Connection, f: &Fatura, p: &Previa, cartao: &str, mes: &str, resumo: &str) -> Result<Importada, Erro> {
    conferir_mes(mes)?;
    exigir(!ja_importado(c, resumo, cartao)?, "Este arquivo já foi importado neste cartão.")?;
    let nome: String = c.query_row("SELECT nome FROM cards WHERE id = ?1", [cartao], |l| l.get(0))?;
    let mut feito = Importada::default();
    let mut usados = HashSet::new();
    for item in p.itens.iter().filter(|i| i.entra()) {
        let l = &item.linha;
        let mut grupo = None;
        let existente = match &item.situacao {
            Situacao::Igual(g) | Situacao::Parecida(g) if item.separado().is_none() => Some(g),
            _ => None,
        };
        let vai_ate = l.parcela.filter(|(n, t)| n < t);
        if let Some(g) = existente {
            grupo = g.grupo.clone();
        }
        if vai_ate.is_some() && grupo.is_none() {
            grupo = Some(novo_id()?);
        }
        if let Some(g) = existente {
            // O nome e a categoria são da pessoa; valor, data e parcela são do banco.
            let troca_data = g.recorrente || matches!(item.situacao, Situacao::Parecida(_));
            let n = c.execute(
                "UPDATE card_expenses SET status_conciliacao = 'conciliado', valor_parcela = ?2,
                   data_compra = CASE WHEN ?3 THEN COALESCE(?4, data_compra) ELSE COALESCE(data_compra, ?4) END,
                   parcela_num = COALESCE(?5, parcela_num), parcela_total = COALESCE(?6, parcela_total),
                   grupo_parcelamento_id = ?7, categoria_id = COALESCE(categoria_id, ?8),
                   valor_total_compra = CASE WHEN valor_parcela = ?2 THEN valor_total_compra ELSE ?2 * COALESCE(?6, parcela_total, 1) END
                 WHERE id = ?1",
                params![
                    g.id,
                    l.valor,
                    troca_data,
                    l.data,
                    l.parcela.map(|p| p.0),
                    l.parcela.map(|p| p.1),
                    grupo,
                    sugerida(c, &None, &l.descricao)?
                ],
            )?;
            exigir(n == 1, "Os lançamentos mudaram. Confira a fatura de novo.")?;
            if g.recorrente && g.valor != l.valor {
                // Assinatura com preço novo: os próximos meses acompanham.
                c.execute(
                    "UPDATE card_expenses SET valor_parcela = ?3, valor_total_compra = ?3
                     WHERE grupo_parcelamento_id = ?1 AND invoice_mes > ?2 AND valor_parcela = ?4",
                    params![g.grupo, mes, l.valor, g.valor],
                )?;
            }
            usados.insert(g.id.clone());
            feito.conferidas += 1;
        } else {
            usados.insert(inserir(c, l, cartao, mes, l.parcela, grupo.as_deref(), &None, true)?);
            feito.novas += 1;
        }
        if let (Some((num, total)), Some(grupo)) = (vai_ate, &grupo) {
            // As próximas parcelas seguem o nome e a categoria que a pessoa deu.
            let categoria = existente.and_then(|g| g.categoria.clone());
            let l = &LinhaFatura {
                descricao: existente.map_or_else(|| l.descricao.clone(), |g| g.onde.clone()),
                ..l.clone()
            };
            for k in num + 1..=total {
                let daqui = somar(mes, (k - num) as i32);
                if !ja_prevista(c, l, cartao, &daqui, (k, total), grupo, &mut usados)? {
                    usados.insert(inserir(c, l, cartao, &daqui, Some((k, total)), Some(grupo), &categoria, false)?);
                    feito.futuras += 1;
                }
            }
        }
    }

    let mut ficaram = Vec::new();
    for (g, destino) in &p.sobrando {
        match destino {
            Destino::Fica => ficaram.push(g),
            Destino::Sai => drop(excluir(c, &g.id, Alcance::SoEste)?),
            Destino::Proxima => {
                let seguintes: Vec<(String, String)> = c
                    .prepare("SELECT id, invoice_mes FROM card_expenses WHERE id = ?1 OR grupo_parcelamento_id = ?2 AND invoice_mes >= ?3")?
                    .query_map(params![g.id, g.grupo, mes], |l| Ok((l.get(0)?, l.get(1)?)))?
                    .collect::<Result<_, _>>()?;
                for (id, de) in seguintes {
                    c.execute(
                        "UPDATE card_expenses SET invoice_mes = ?2, status_conciliacao = 'pendente' WHERE id = ?1",
                        [id, somar(&de, 1)],
                    )?;
                }
                anotar(c, "card_expenses", Some(&g.id), "update", json!({ "movidoPara": somar(mes, 1) }))?;
            }
        }
    }
    ficaram.extend(p.itens.iter().filter_map(Item::separado));
    for g in &ficaram {
        c.execute("UPDATE card_expenses SET status_conciliacao = 'so_manual' WHERE id = ?1", [&g.id])?;
    }

    let quando = extenso(mes);
    let mut avisos = Vec::new();
    if !ficaram.is_empty() {
        avisos.push((
            "divergencia",
            format!(
                "Não veio na fatura de {quando} do {nome}: {}. Confira se cai na próxima.",
                citar(ficaram.iter().map(|g| (g.onde.as_str(), g.valor)))
            ),
        ));
    }
    let taxas: Vec<_> = p.itens.iter().filter(|i| i.entra() && i.linha.valor > 0 && i.linha.conferir()).collect();
    if !taxas.is_empty() {
        avisos.push((
            "encargos",
            format!(
                "A fatura de {quando} do {nome} tem tarifa, juros ou seguro: {}. Confira se é devido.",
                citar(taxas.iter().map(|i| (i.linha.descricao.as_str(), i.linha.valor)))
            ),
        ));
    }
    if let Some(total) = f.total.filter(|t| (t - f.soma()).abs() > 1) {
        avisos.push((
            "divergencia",
            format!(
                "A soma do que foi lido na fatura de {quando} do {nome} ({}) não bate com o total dela ({}).",
                formatar(f.soma()),
                formatar(total)
            ),
        ));
    }
    avisar(c, &format!("{cartao}:{mes}"), &avisos)?;

    let total = f.total.unwrap_or_else(|| f.soma());
    let mudou = c.execute(
        "UPDATE invoices SET total_fatura = ?3, vencimento = COALESCE(?4, vencimento), status = CASE WHEN status = 'paga' THEN status ELSE 'fechada' END
         WHERE card_id = ?1 AND mes_ref = ?2",
        params![cartao, mes, total, f.vencimento],
    )?;
    if mudou == 0 {
        c.execute(
            "INSERT INTO invoices (id, card_id, mes_ref, status, total_fatura, vencimento) VALUES (?1, ?2, ?3, 'fechada', ?4, ?5)",
            params![novo_id()?, cartao, mes, total, f.vencimento],
        )?;
    }
    c.execute(
        "UPDATE cards SET emissor = COALESCE(emissor, ?2), final = COALESCE(?3, final) WHERE id = ?1",
        params![cartao, f.banco, f.final_unico()],
    )?;
    // Uma fatura antiga não troca o limite e os dias de hoje.
    c.execute(
        "UPDATE cards SET limite_total = COALESCE(?3, limite_total), limite_disponivel = COALESCE(?4, limite_disponivel),
           melhor_dia_compra = COALESCE(?5, melhor_dia_compra), dia_fechamento = COALESCE(?6, dia_fechamento),
           dia_vencimento = COALESCE(?7, dia_vencimento), dados_fatura_mes = ?2
         WHERE id = ?1 AND (dados_fatura_mes IS NULL OR dados_fatura_mes <= ?2)",
        params![
            cartao,
            mes,
            f.limite,
            f.disponivel,
            f.melhor_dia,
            f.fechamento,
            f.vencimento.as_deref().and_then(|v| v[8..].parse::<u32>().ok())
        ],
    )?;
    let dados = json!({ "inserted": feito.novas, "matched": feito.conferidas, "projected": feito.futuras });
    registrar(c, resumo, &format!("fatura:{}", f.banco), Some(cartao), None, dados)?;
    Ok(feito)
}

fn inserir(
    c: &Connection,
    l: &LinhaFatura,
    cartao: &str,
    mes: &str,
    parcela: Option<(u32, u32)>,
    grupo: Option<&str>,
    categoria: &Option<String>,
    desta: bool,
) -> Result<String, Erro> {
    let id = novo_id()?;
    let tipo = match l.tipo {
        Tipo::Encargo if desta => Some("encargo"),
        Tipo::Estorno if desta => Some("estorno"),
        _ => None,
    };
    c.execute(
        &format!(
            "INSERT INTO card_expenses (id, card_id, invoice_mes, estabelecimento, descricao, data_compra, valor_parcela, parcela_num, parcela_total,
               valor_total_compra, grupo_parcelamento_id, recorrente, origem, status_conciliacao, categoria_id, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 0, 'import', ?12, ?13, {AGORA})"
        ),
        params![
            id,
            cartao,
            mes,
            l.descricao,
            tipo,
            l.data,
            l.valor,
            parcela.map(|p| p.0),
            parcela.map(|p| p.1),
            l.valor * parcela.map_or(1, |p| i64::from(p.1)),
            grupo,
            // A parcela que ainda vai vencer é conferida quando a fatura dela chegar.
            if desta { "conciliado" } else { "pendente" },
            sugerida(c, categoria, &l.descricao)?,
        ],
    )?;
    Ok(id)
}

/// Procura a parcela futura entre os lançados e, se achar, junta à compra.
fn ja_prevista(
    c: &Connection,
    l: &LinhaFatura,
    cartao: &str,
    mes: &str,
    (num, total): (u32, u32),
    grupo: &str,
    usados: &mut HashSet<String>,
) -> Result<bool, Erro> {
    let mut lancados = gastos(c, mes)?;
    lancados.retain(|g| g.cartao == cartao && !usados.contains(&g.id) && !g.recorrente);
    let da_compra = lancados.iter().find(|g| g.grupo.as_deref() == Some(grupo));
    let achado = da_compra.or_else(|| {
        let serve = |g: &&Gasto| g.valor == l.valor && g.parcela.is_none_or(|(n, t)| t == total && n.abs_diff(num) <= 1);
        // Sem parcela anotada, só o valor igual não basta: o nome também precisa lembrar.
        lancados
            .iter()
            .filter(serve)
            .map(|g| (semelhanca(&g.onde, &l.descricao), g))
            .filter(|(nome, g)| g.parcela.is_some() || *nome >= 0.5)
            .max_by(|a, b| a.0.total_cmp(&b.0))
            .map(|a| a.1)
    });
    let Some(g) = achado else { return Ok(false) };
    c.execute(
        "UPDATE card_expenses SET parcela_num = ?2, parcela_total = ?3, grupo_parcelamento_id = ?4, data_compra = COALESCE(data_compra, ?5) WHERE id = ?1",
        params![g.id, num, total, grupo, l.data],
    )?;
    usados.insert(g.id.clone());
    Ok(true)
}

// ---------- Extrato ----------

/// O que a importação de um extrato vai fazer.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PreviaExtrato {
    /// (linha, mês, já estava na conta)
    pub linhas: Vec<(LinhaExtrato, String, bool)>,
    /// Saldo e data, só quando são iguais ou mais novos que os da conta.
    pub saldo: Option<(i64, Option<String>)>,
}

impl PreviaExtrato {
    pub fn novas(&self) -> impl Iterator<Item = &LinhaExtrato> {
        self.linhas.iter().filter(|l| !l.2).map(|l| &l.0)
    }
    /// Meses que o arquivo traz, em ordem.
    pub fn meses(&self) -> Vec<String> {
        let mut m: Vec<String> = self.linhas.iter().map(|l| l.1.clone()).collect();
        m.sort();
        m.dedup();
        m
    }
}

/// Compara o extrato com o que a conta já tem. Não grava nada. Sem conta, tudo é novo.
pub fn conferir_extrato(c: &Connection, e: &Extrato, conta: &str) -> Result<PreviaExtrato, Erro> {
    let mut vistas: HashSet<String> = c
        .prepare("SELECT dedup_key FROM account_transactions WHERE account_id = ?1")?
        .query_map([conta], |l| l.get(0))?
        .collect::<Result<_, _>>()?;
    let reserva = e.fim.as_ref().or(e.saldo_em.as_ref());
    let linhas = e.linhas.iter().filter_map(|l| {
        let mes = l.data.as_ref().or(reserva)?[..7].to_string();
        Some((l.clone(), mes, !vistas.insert(l.chave.clone())))
    });
    let linhas = linhas.collect();
    let data = e.saldo_em.clone().or_else(|| e.fim.clone());
    let antes: Option<String> = c
        .prepare("SELECT saldo_data FROM accounts WHERE id = ?1")?
        .query_map([conta], |l| l.get(0))?
        .next()
        .transpose()?
        .flatten();
    Ok(PreviaExtrato {
        linhas,
        saldo: e.saldo.filter(|_| antes.is_none() || data >= antes).map(|s| (s, data)),
    })
}

/// Conta nova para o extrato. Sem data no saldo, para o do arquivo valer.
pub fn conta_do_extrato(c: &Connection, e: &Extrato, hoje: &str) -> Result<String, Erro> {
    let nova = ContaBancaria {
        banco: e.banco.map_or("Minha conta", nome_do_banco).into(),
        ..Default::default()
    };
    let id = salvar_conta_bancaria(c, &nova, hoje)?;
    c.execute("UPDATE accounts SET saldo_data = NULL WHERE id = ?1", [&id])?;
    Ok(id)
}

/// Devolve quantos lançamentos entraram.
pub fn importar_extrato(c: &Connection, e: &Extrato, conta: &str, resumo: &str) -> Result<usize, Erro> {
    exigir(!ja_importado(c, resumo, conta)?, "Este arquivo já foi importado nesta conta.")?;
    let p = conferir_extrato(c, e, conta)?;
    let banco: String = c.query_row("SELECT banco FROM accounts WHERE id = ?1", [conta], |l| l.get(0))?;
    for (l, mes, _) in p.linhas.iter().filter(|l| !l.2) {
        c.execute(
            &format!(
                "INSERT INTO account_transactions (id, account_id, mes_ref, data, descricao, valor, tipo, fitid, dedup_key, saldo_apos, suspeito, origem, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'import', {AGORA})"
            ),
            params![novo_id()?, conta, mes, l.data, l.descricao, l.valor, l.tipo, l.fitid, l.chave, l.saldo, l.conferir],
        )?;
    }
    let (saldo, saldo_em) = p.saldo.clone().map_or((None, None), |(s, d)| (Some(s), d));
    for mes in p.meses() {
        // Mês completo é o que o arquivo cobre até o último dia.
        let completo = e.fim.as_ref().is_some_and(|f| *f >= no_dia(&mes, 31));
        c.execute(
            &format!(
                "INSERT INTO account_statements (id, account_id, mes_ref, dt_start, dt_end, completo, saldo, saldo_data, atualizado_em)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, {AGORA})
                 ON CONFLICT (account_id, mes_ref) DO UPDATE SET
                   dt_start = COALESCE(MIN(dt_start, excluded.dt_start), dt_start, excluded.dt_start),
                   dt_end = COALESCE(MAX(dt_end, excluded.dt_end), dt_end, excluded.dt_end), completo = MAX(completo, excluded.completo),
                   saldo = COALESCE(excluded.saldo, saldo), saldo_data = COALESCE(excluded.saldo_data, saldo_data), atualizado_em = excluded.atualizado_em"
            ),
            params![novo_id()?, conta, mes, e.inicio, e.fim, completo, saldo, saldo_em],
        )?;
    }
    if saldo.is_some() {
        c.execute(
            "UPDATE accounts SET saldo = ?2, saldo_data = ?3 WHERE id = ?1",
            params![conta, saldo, saldo_em],
        )?;
    }
    let taxas: Vec<_> = p.novas().filter(|l| l.conferir).collect();
    let avisos = (!taxas.is_empty()).then(|| {
        let quais = citar(taxas.iter().map(|l| (l.descricao.as_str(), l.valor)));
        (
            "suspeito",
            format!("O extrato de {banco} tem tarifa, juros, seguro ou saque: {quais}. Confira se é devido."),
        )
    });
    if let Some(a) = avisos {
        avisar(c, &format!("conta:{conta}"), &[a])?;
    }
    let novas = p.novas().count();
    let dados = json!({ "inserted": novas, "duplicates": p.linhas.len() - novas });
    registrar(c, resumo, &format!("extrato:{}", e.banco.unwrap_or(e.origem)), None, Some(conta), dados)?;
    Ok(novas)
}
