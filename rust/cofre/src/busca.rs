//! Busca em todos os meses: gastos no cartão, contas, Pix e dinheiro e receitas.
use crate::{
    fechamento::{contas, receitas, Conta, Receita},
    lancamentos::{todos_os_gastos, Gasto},
    Erro,
};
use nucleo::{
    categoria::padrao,
    dinheiro::ler,
    mes::{distancia, somar},
};
use rusqlite::Connection;
use std::collections::HashMap;

/// Até quantos meses à frente entra o que se repete, contando o atual. É o mesmo alcance do gráfico.
const MESES_A_FRENTE: i32 = 12;

#[derive(Clone, Debug, PartialEq)]
pub enum Item {
    Gasto(Gasto),
    Conta(Conta),
    Receita(Receita),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Registro {
    pub item: Item,
    /// Nome e descrição sem acento, em minúsculas.
    texto: String,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub enum Onde {
    #[default]
    Tudo,
    Cartao(String),
    /// Contas, Pix, boleto e dinheiro.
    ForaDoCartao,
    Receitas,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub enum Categoria {
    #[default]
    Qualquer,
    Nenhuma,
    Uma(String),
}

/// Meses "AAAA-MM", inclusive nas duas pontas. No cartão, vale o mês da fatura.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Filtro {
    pub texto: String,
    pub onde: Onde,
    pub categoria: Categoria,
    pub de: Option<String>,
    pub ate: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Soma {
    /// Até o mês atual, com ele.
    pub ate_agora: i64,
    pub depois: i64,
}

/// Lançamentos da mesma compra ou da mesma série, do primeiro mês ao último.
#[derive(Clone, Debug, PartialEq)]
pub struct Grupo {
    pub itens: Vec<Item>,
    pub total: i64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Achados {
    /// Do mais recente para o mais antigo; o que só começa nos próximos meses vem antes.
    pub grupos: Vec<Grupo>,
    pub quantos: usize,
    pub gastos: Soma,
    pub receitas: Soma,
}

impl Item {
    pub fn mes(&self) -> &str {
        match self {
            Item::Gasto(g) => &g.fatura,
            Item::Conta(k) => &k.mes,
            Item::Receita(r) => &r.mes,
        }
    }
    pub fn nome(&self) -> &str {
        match self {
            Item::Gasto(g) => &g.onde,
            Item::Conta(k) => &k.descricao,
            Item::Receita(r) => &r.descricao,
        }
    }
    pub fn valor(&self) -> i64 {
        match self {
            Item::Gasto(g) => g.valor,
            Item::Conta(k) => k.valor,
            Item::Receita(r) => r.valor,
        }
    }
    pub fn data(&self) -> Option<&str> {
        match self {
            Item::Gasto(g) => g.data.as_deref(),
            Item::Conta(k) => k.vencimento.as_deref(),
            Item::Receita(_) => None,
        }
    }
    /// Ausente para receita, que não tem categoria.
    pub fn categoria(&self) -> Option<&Option<String>> {
        match self {
            Item::Gasto(g) => Some(&g.categoria),
            Item::Conta(k) => Some(&k.categoria),
            Item::Receita(_) => None,
        }
    }
    /// Igual para as linhas da mesma compra ou série.
    pub fn chave(&self) -> &str {
        match self {
            Item::Gasto(g) => g.grupo.as_ref().unwrap_or(&g.id),
            Item::Conta(k) => k.serie.as_ref().unwrap_or(&k.id),
            Item::Receita(r) => r.serie.as_ref().unwrap_or(&r.id),
        }
    }
}

impl Filtro {
    pub fn vazio(&self) -> bool {
        Filtro {
            texto: self.texto.trim().into(),
            ..self.clone()
        } == Filtro::default()
    }
}

/// Tudo o que pode ser achado. `atual` é o mês de hoje, "AAAA-MM", no relógio de quem usa.
pub fn registros(c: &Connection, atual: &str) -> Result<Vec<Registro>, Erro> {
    let mut l: Vec<Registro> = todos_os_gastos(c)?
        .into_iter()
        .map(|g| Registro {
            texto: padrao(&format!("{} {}", g.onde, g.descricao.as_deref().unwrap_or_default())),
            item: Item::Gasto(g),
        })
        .collect();
    let (primeiro, ultimo): (Option<String>, Option<String>) = c.query_row(
        "SELECT MIN(m), MAX(m) FROM (SELECT mes_ref AS m FROM expense_instances UNION ALL SELECT mes_ref FROM incomes
           UNION ALL SELECT mes_inicio FROM provisioned_expenses WHERE ativo = 1 UNION ALL SELECT mes_inicio FROM provisioned_incomes WHERE ativo = 1)",
        [],
        |l| Ok((l.get(0)?, l.get(1)?)),
    )?;
    let primeiro = primeiro.map_or(atual.to_string(), |p| p.min(atual.into()));
    let horizonte = somar(atual, MESES_A_FRENTE - 1);
    let ultimo = ultimo.map_or(horizonte.clone(), |u| u.max(horizonte));
    for mes in (0..=distancia(&primeiro, &ultimo)).map(|i| somar(&primeiro, i)) {
        let contas = contas(c, &mes)?.into_iter().filter(|k| !k.fora()).map(Item::Conta);
        let receitas = receitas(c, &mes, atual)?.into_iter().filter(|r| !r.fora()).map(Item::Receita);
        l.extend(contas.chain(receitas).map(|item| Registro {
            texto: padrao(item.nome()),
            item,
        }));
    }
    Ok(l)
}

/// O valor procurado, quando o texto é só um número: "39,90", "R$ 1.500".
fn valor_procurado(texto: &str) -> Option<i64> {
    let t = texto.trim().trim_start_matches("R$").trim();
    let numero = t.starts_with(|c: char| c.is_ascii_digit()) && t.chars().all(|c| c.is_ascii_digit() || matches!(c, '.' | ','));
    numero.then(|| ler(t)).filter(|v| *v > 0)
}

pub fn buscar(registros: &[Registro], f: &Filtro, atual: &str) -> Achados {
    let texto = padrao(&f.texto);
    let palavras: Vec<&str> = texto.split_whitespace().collect();
    let valor = valor_procurado(&f.texto);
    // Só sinais, sem letra nem número: não há o que procurar.
    if palavras.is_empty() && !f.texto.trim().is_empty() {
        return Achados::default();
    }
    let serve = |r: &&Registro| {
        let onde = match (&f.onde, &r.item) {
            (Onde::Tudo, _) | (Onde::ForaDoCartao, Item::Conta(_)) | (Onde::Receitas, Item::Receita(_)) => true,
            (Onde::Cartao(id), Item::Gasto(g)) => *id == g.cartao,
            _ => false,
        };
        // Receita não tem categoria.
        let categoria = match (&f.categoria, r.item.categoria()) {
            (Categoria::Qualquer, _) => true,
            (Categoria::Nenhuma, Some(k)) => k.is_none(),
            (Categoria::Uma(id), Some(k)) => k.as_ref() == Some(id),
            _ => false,
        };
        onde && categoria
            && f.de.as_deref().is_none_or(|de| r.item.mes() >= de)
            && f.ate.as_deref().is_none_or(|ate| r.item.mes() <= ate)
            && (palavras.iter().all(|p| r.texto.contains(p)) || valor.is_some_and(|v| r.item.valor().abs() == v))
    };

    let mut a = Achados::default();
    let mut posicao: HashMap<&str, usize> = HashMap::new();
    for r in registros.iter().filter(serve) {
        let valor = r.item.valor();
        let soma = if matches!(r.item, Item::Receita(_)) {
            &mut a.receitas
        } else {
            &mut a.gastos
        };
        *(if r.item.mes() <= atual { &mut soma.ate_agora } else { &mut soma.depois }) += valor;
        a.quantos += 1;
        let i = *posicao.entry(r.item.chave()).or_insert_with(|| {
            a.grupos.push(Grupo { itens: vec![], total: 0 });
            a.grupos.len() - 1
        });
        a.grupos[i].itens.push(r.item.clone());
        a.grupos[i].total += valor;
    }
    for g in &mut a.grupos {
        g.itens.sort_by(|a, b| (a.mes(), a.data()).cmp(&(b.mes(), b.data())));
    }
    // Uma compra parcelada aparece pela parcela mais recente que já chegou.
    a.grupos.sort_by_cached_key(|g| {
        let i = g.itens.iter().rev().find(|i| i.mes() <= atual).unwrap_or(&g.itens[0]);
        (std::cmp::Reverse((i.mes().to_string(), i.data().map(String::from))), i.nome().to_string())
    });
    a
}
