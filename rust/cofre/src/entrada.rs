//! O que chegou pelo WhatsApp e ainda precisa ser conferido. Nada entra nos gastos sem a pessoa tocar em "Lançar".
use crate::{lancamentos::*, Erro};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use nucleo::{
    categoria::padrao,
    dinheiro::{formatar, parcelas},
    mes::{curta, extenso, fatura, ler as ler_data},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use std::rc::Rc;

const CHAVE: &str = "entrada:chave";
const FEITA: &str = "entrada:feita:";
/// O mesmo tempo que o servidor lembra de uma mensagem já tratada.
const LEMBRAR: i64 = 60 * 86_400;
const MAIOR_VALOR: i64 = 100_000_000_00;

/// Par de chaves da caixa de entrada. A privada só existe dentro do cofre.
#[derive(Clone, Debug, PartialEq)]
pub struct Chaves {
    pub publica: Vec<u8>,
    pub privada: Vec<u8>,
}

pub fn chaves(c: &Connection) -> Result<Option<Chaves>, Erro> {
    let t: Option<String> = c
        .query_row("SELECT value FROM app_meta WHERE key = ?1", [CHAVE], |l| l.get(0))
        .optional()?;
    Ok(t.and_then(|t| {
        let (a, b) = t.split_once(' ')?;
        Some(Chaves {
            publica: B64.decode(a).ok()?,
            privada: B64.decode(b).ok()?,
        })
    }))
}

pub fn ligar(c: &Connection, k: &Chaves) -> Result<(), Erro> {
    c.execute(
        "INSERT OR REPLACE INTO app_meta (key, value) VALUES (?1, ?2)",
        [CHAVE, &format!("{} {}", B64.encode(&k.publica), B64.encode(&k.privada))],
    )?;
    Ok(())
}

pub fn desligar(c: &Connection) -> Result<(), Erro> {
    c.execute("DELETE FROM app_meta WHERE key = ?1", [CHAVE])?;
    Ok(())
}

/// Lançado, importado ou descartado. Fica no cofre junto com o lançamento: ou os dois entram, ou nenhum.
pub fn tratar(c: &Connection, id: &str) -> Result<(), Erro> {
    c.execute(
        "DELETE FROM app_meta WHERE key LIKE ?1 || '%' AND CAST(value AS INTEGER) < CAST(strftime('%s', 'now') AS INTEGER) - ?2",
        params![FEITA, LEMBRAR],
    )?;
    c.execute(
        "INSERT OR REPLACE INTO app_meta (key, value) VALUES (?1, strftime('%s', 'now'))",
        [format!("{FEITA}{id}")],
    )?;
    Ok(())
}

/// Os já tratados e há quantos segundos.
pub fn tratados(c: &Connection) -> Result<Vec<(String, i64)>, Erro> {
    Ok(c.prepare(
        "SELECT substr(key, length(?1) + 1), CAST(strftime('%s', 'now') AS INTEGER) - CAST(value AS INTEGER) FROM app_meta WHERE key LIKE ?1 || '%'",
    )?
    .query_map([FEITA], |l| Ok((l.get(0)?, l.get(1)?)))?
    .collect::<Result<_, _>>()?)
}

/// Gasto lido de um comprovante ou de uma mensagem.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Dados {
    pub onde: String,
    /// Valor total em centavos.
    pub valor: i64,
    pub data: Option<String>,
    /// "credito", "debito", "pix", "boleto" ou "dinheiro".
    pub forma: String,
    pub cartao_final: Option<String>,
    pub banco: Option<String>,
    pub parcelas: Option<u32>,
    pub categoria: Option<String>,
    pub descricao: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Conteudo {
    Gasto(Dados),
    Arquivo(String, Rc<Vec<u8>>),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Recebido {
    /// Dia em que a mensagem foi enviada.
    pub dia: String,
    /// O que a pessoa escreveu.
    pub texto: Option<String>,
    pub conteudo: Conteudo,
}

#[derive(Deserialize)]
struct Bruto {
    v: u32,
    recebido: String,
    texto: Option<String>,
    gasto: Option<Dados>,
    arquivo: Option<String>,
}

fn curto(t: String, n: usize) -> String {
    t.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(n).collect()
}

/// Lê um item já decifrado: tamanho (u32 LE), JSON e, se for um arquivo, o conteúdo dele.
pub fn ler(bytes: &[u8]) -> Result<Recebido, Erro> {
    let ruim = || Erro::falha("O app não entendeu este item. Mande de novo pelo WhatsApp.");
    let (tam, resto) = bytes.split_first_chunk::<4>().ok_or_else(ruim)?;
    let tam = u32::from_le_bytes(*tam) as usize;
    if tam > resto.len() || tam > 64 << 10 {
        return Err(ruim());
    }
    let (json, corpo) = resto.split_at(tam);
    let b: Bruto = serde_json::from_slice(json).map_err(|_| ruim())?;
    if b.v != 1 {
        return Err(Erro::falha("Este item precisa de uma versão mais nova do app."));
    }
    ler_data(&b.recebido).ok_or_else(ruim)?;
    let conteudo = match (b.gasto, b.arquivo) {
        (Some(g), None) if (1..=MAIOR_VALOR).contains(&g.valor) => {
            let limpo = |t: Option<String>, n| t.map(|t| curto(t, n)).filter(|t| !t.is_empty());
            Conteudo::Gasto(Dados {
                onde: curto(g.onde, 80),
                data: g.data.filter(|d| ler_data(d).is_some()),
                cartao_final: g.cartao_final.filter(|f| f.len() == 4 && f.bytes().all(|b| b.is_ascii_digit())),
                parcelas: g.parcelas.filter(|n| (1..=99).contains(n)),
                categoria: limpo(g.categoria, 40),
                descricao: limpo(g.descricao, 200),
                ..g
            })
        }
        (None, Some(nome)) if !corpo.is_empty() => Conteudo::Arquivo(curto(nome, 120), Rc::new(corpo.to_vec())),
        _ => return Err(ruim()),
    };
    Ok(Recebido {
        dia: b.recebido,
        texto: b.texto.map(|t| curto(t, 300)).filter(|t| !t.is_empty()),
        conteudo,
    })
}

/// O lançamento que o app faria, para a pessoa aceitar ou corrigir.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Proposta {
    pub compra: Compra,
    /// Preenchido quando não foi no cartão de crédito.
    pub avulso: Option<Avulso>,
    /// "Nubank · fatura de janeiro de 2027".
    pub resumo: String,
    /// O que impede de lançar com um toque.
    pub falta: Option<&'static str>,
    /// Lançamento que já existe e pode ser o mesmo.
    pub parecido: Option<String>,
    pub encerrada: bool,
}

impl Proposta {
    /// Dá para lançar sem olhar mais nada.
    pub fn pronta(&self) -> bool {
        self.falta.is_none() && self.parecido.is_none() && !self.encerrada
    }
}

/// O final do cartão decide. Sem ele, só há certeza se houver um cartão daquele banco ou um único cartão.
fn cartao_de(cartoes: &[Cartao], d: &Dados) -> Option<Cartao> {
    let unico = |l: Vec<&Cartao>| match l[..] {
        [k] => Some(k.clone()),
        _ => None,
    };
    if let Some(f) = &d.cartao_final {
        let com_final: Vec<_> = cartoes.iter().filter(|k| k.final_.as_ref() == Some(f)).collect();
        if !com_final.is_empty() {
            return unico(com_final);
        }
    }
    // Cartão com outro final cadastrado não é o da compra.
    let serve = |k: &&Cartao| d.cartao_final.is_none() || k.final_.is_none();
    let limpo = |t: &str| padrao(t).replace(' ', "");
    match d.banco.as_deref().map(limpo).filter(|b| !b.is_empty()) {
        Some(b) => {
            let do_banco = |k: &&Cartao| k.emissor.as_deref().is_some_and(|e| limpo(e) == b) || limpo(&k.nome).contains(&b);
            unico(cartoes.iter().filter(serve).filter(do_banco).collect())
        }
        None => unico(cartoes.iter().collect()).filter(|k| serve(&k)),
    }
}

/// Mesmo valor e até três dias de diferença, no cartão ou fora dele.
fn parecido(c: &Connection, valor: i64, parcela: i64, data: &str) -> Result<Option<String>, Erro> {
    let achado: Option<(String, String)> = c
        .query_row(
            "SELECT nome, dia FROM (
               SELECT estabelecimento AS nome, data_compra AS dia FROM card_expenses WHERE valor_parcela IN (?1, ?2) AND COALESCE(parcela_num, 1) = 1
               UNION ALL
               SELECT descricao, vencimento FROM expense_instances WHERE COALESCE(valor_confirmado, valor_previsto) = ?1)
             WHERE dia IS NOT NULL AND ABS(julianday(dia) - julianday(?3)) <= 3
             ORDER BY ABS(julianday(dia) - julianday(?3)) LIMIT 1",
            params![valor, parcela, data],
            |l| Ok((l.get(0)?, l.get(1)?)),
        )
        .optional()?;
    Ok(achado.map(|(nome, dia)| format!("{nome}, {}", curta(&dia))))
}

pub fn propor(c: &Connection, d: &Dados, dia: &str) -> Result<Proposta, Erro> {
    let data = d.data.clone().unwrap_or_else(|| dia.into());
    let categoria = match &d.categoria {
        Some(n) => categorias(c)?.into_iter().find(|k| padrao(&k.1) == padrao(n)).map(|k| k.0),
        None => None,
    };
    let sem_nome = d.onde.is_empty().then_some("Falta dizer onde foi.");
    let total = d.parcelas.filter(|_| d.forma == "credito").unwrap_or(1);
    let (valor, demais) = parcelas(d.valor, total);
    let mut p = Proposta {
        falta: sem_nome,
        parecido: parecido(c, d.valor, valor, &data)?,
        ..Default::default()
    };
    if d.forma != "credito" {
        p.resumo = match d.forma.as_str() {
            "pix" => "Pix",
            "debito" => "Débito",
            "boleto" => "Boleto",
            "dinheiro" => "Dinheiro",
            _ => {
                p.falta = p.falta.or(Some("Falta dizer como foi pago."));
                "Fora do cartão"
            }
        }
        .into();
        p.avulso = Some(Avulso {
            id: String::new(),
            mes: data[..7].into(),
            data: Some(data),
            onde: d.onde.clone(),
            valor: d.valor,
            pago: true,
            categoria,
        });
        return Ok(p);
    }
    let cartoes: Vec<_> = cartoes(c, "")?.into_iter().filter(|k| !k.arquivado).collect();
    let k = cartao_de(&cartoes, d);
    let mes = k.as_ref().and_then(|k| fatura(&data, k.fechamento, k.vencimento));
    let vezes = (total > 1).then(|| format!("{total}x de {}", formatar(demais)));
    let final_ = d.cartao_final.as_ref().map(|f| format!("cartão final {f}"));
    let partes = [
        k.as_ref().map(|k| k.nome.clone()).or(final_),
        vezes,
        mes.as_ref().map(|m| format!("fatura de {}", extenso(m))),
    ];
    p.resumo = partes.into_iter().flatten().collect::<Vec<_>>().join(" · ");
    p.falta = p.falta.or(match (&k, &mes) {
        (None, _) if cartoes.is_empty() => Some("Falta cadastrar o cartão."),
        (None, _) => Some("Falta escolher o cartão."),
        (_, None) => Some("Falta escolher a fatura."),
        _ => None,
    });
    let cartao = k.map(|k| k.id).unwrap_or_default();
    let fatura = mes.unwrap_or_default();
    p.encerrada = fatura_encerrada(c, &cartao, &fatura)?;
    p.compra = Compra {
        cartao,
        fatura,
        onde: d.onde.clone(),
        descricao: d.descricao.clone(),
        data: Some(data),
        valor,
        demais,
        inicio: 1,
        total,
        recorrente: false,
        categoria,
    };
    Ok(p)
}

pub fn aceitar(c: &Connection, id: &str, p: &Proposta) -> Result<(), Erro> {
    if let Some(f) = p.falta {
        return Err(Erro::falha(f));
    }
    match &p.avulso {
        Some(a) => salvar_avulso(c, a)?,
        None => lancar(c, &p.compra)?,
    }
    tratar(c, id)
}

/// Lança os que estão prontos: (item, dados, dia da mensagem). Cada um é conferido de novo, já contando os anteriores.
pub fn aceitar_varios(c: &Connection, itens: &[(String, Dados, String)]) -> Result<usize, Erro> {
    let mut n = 0;
    for (id, d, dia) in itens {
        let p = propor(c, d, dia)?;
        if p.pronta() {
            aceitar(c, id, &p)?;
            n += 1;
        }
    }
    Ok(n)
}
