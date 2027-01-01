//! Planilha .xlsx: o modelo BoongoMoney e a planilha antiga, com uma aba por cartão e uma por mês.
use crate::{
    importar::resumo,
    lancamentos::{anotar, exigir, sugerida},
    novo_id, Erro,
};
use nucleo::mes::{ler, no_dia, somar};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};

const AGORA: &str = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
/// Na planilha antiga, este cartão tinha um apelido.
const APELIDO: (&str, &str) = ("Cartão ML", "Cartão Mercado Pago");

#[derive(Clone, Debug, PartialEq)]
struct Cartao {
    nome: String,
    final_: Option<String>,
    vencimento: Option<u32>,
    melhor_dia: Option<u32>,
    limite: Option<i64>,
}

#[derive(Clone, Debug, PartialEq)]
struct Gasto {
    cartao: String,
    mes: String,
    onde: String,
    descricao: Option<String>,
    data: Option<String>,
    valor: i64,
    parcela: (Option<u32>, Option<u32>),
    recorrente: bool,
    categoria: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
struct Banco {
    nome: String,
    apelido: Option<String>,
    saldo: i64,
    cheque: Option<i64>,
}

#[derive(Clone, Debug, PartialEq)]
struct Conta {
    mes: String,
    descricao: String,
    banco: Option<String>,
    dia: Option<u32>,
    valor: i64,
    variavel: bool,
    pago: bool,
}

#[derive(Clone, Debug, PartialEq)]
struct Receita {
    mes: String,
    descricao: String,
    previsto: Option<i64>,
    efetivo: Option<i64>,
}

#[derive(Clone, Debug, PartialEq)]
struct Investimento {
    nome: String,
    tipo: &'static str,
    indexador: Option<String>,
    aplicado: i64,
    atual: Option<i64>,
    aplicado_em: Option<String>,
    resgate: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Planilha {
    /// Do modelo oficial; se não, a planilha antiga.
    modelo: bool,
    cartoes: Vec<Cartao>,
    gastos: Vec<Gasto>,
    bancos: Vec<Banco>,
    contas: Vec<Conta>,
    receitas: Vec<Receita>,
    investimentos: Vec<Investimento>,
    /// Linhas que não deu para entender.
    pub avisos: Vec<String>,
}

/// O que entrou, por tipo, e o que já estava no cofre.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Entrou {
    pub cartoes: usize,
    pub gastos: usize,
    pub bancos: usize,
    pub contas: usize,
    pub receitas: usize,
    pub investimentos: usize,
    pub repetidos: usize,
}

type Linha = Vec<Value>;

fn vazio(v: &Value) -> bool {
    v.is_null() || v.as_str().is_some_and(|s| s.trim().is_empty())
}
fn coluna(l: &Linha, i: usize) -> &Value {
    l.get(i).unwrap_or(&Value::Null)
}
fn texto(v: &Value) -> Option<String> {
    let t = match v {
        Value::String(s) => s.trim().to_string(),
        Value::Null => String::new(),
        v => v.to_string(),
    };
    (!t.is_empty()).then_some(t)
}
fn centavos(v: &Value) -> Option<i64> {
    let n = match v {
        Value::Number(n) => n.as_f64()?,
        Value::String(s) if !s.trim().is_empty() => s.trim().replace("R$", "").replace('.', "").replace(',', ".").trim().parse().ok()?,
        _ => return None,
    };
    (n.abs() < 1e12).then(|| (n * 100.0).round() as i64)
}
/// "2026-12-05", como a leitura entrega as datas.
fn data(v: &Value) -> Option<String> {
    v.as_str()?.trim().get(..10).filter(|d| ler(d).is_some()).map(String::from)
}
fn mes(v: &Value) -> Option<String> {
    v.as_str()?
        .trim()
        .get(..7)
        .filter(|m| ler(&format!("{m}-01")).is_some())
        .map(String::from)
}
fn dia(v: &Value) -> Option<u32> {
    match data(v) {
        Some(d) => ler(&d).map(|d| d.2),
        None => numero(v).filter(|n| (1..=31).contains(n)),
    }
}
fn numero(v: &Value) -> Option<u32> {
    let n = match v {
        Value::Number(n) => n.as_f64()?,
        Value::String(s) => s.trim().parse().ok()?,
        _ => return None,
    };
    (n.fract() == 0.0 && (1.0..=999.0).contains(&n)).then_some(n as u32)
}
fn sim(v: &Value, palavra: &str) -> bool {
    texto(v).is_some_and(|t| t.to_lowercase() == palavra)
}

impl Planilha {
    /// Lê o JSON `[[nome da aba, [[célula, …], …]], …]`.
    pub fn ler(abas: &str) -> Result<Self, Erro> {
        let abas: Vec<(String, Vec<Linha>)> = serde_json::from_str(abas).map_err(|_| Erro::falha("Não foi possível ler as abas da planilha."))?;
        if abas.iter().any(|a| a.0 == "Lançamentos") {
            Ok(Self::do_modelo(&abas))
        } else if abas.iter().any(|a| a.0.starts_with("Cartão")) {
            Ok(Self::antiga(&abas))
        } else {
            Err(Erro::falha(
                "O app não conhece esta planilha. Ele lê o modelo BoongoMoney e a planilha antiga, com abas “Cartão …”.",
            ))
        }
    }

    pub fn origem(&self) -> &'static str {
        if self.modelo {
            "Modelo BoongoMoney"
        } else {
            "Planilha antiga"
        }
    }

    /// Quanto há de cada coisa, com o nome no singular e no plural.
    pub fn conteudo(&self) -> Vec<(usize, &'static str, &'static str)> {
        let mut l = vec![
            (self.cartoes.len(), "cartão", "cartões"),
            (self.gastos.len(), "gasto no cartão", "gastos no cartão"),
            (self.bancos.len(), "conta bancária", "contas bancárias"),
            (self.contas.len(), "conta a pagar", "contas a pagar"),
            (self.receitas.len(), "receita", "receitas"),
            (self.investimentos.len(), "investimento", "investimentos"),
        ];
        l.retain(|i| i.0 > 0);
        l
    }

    /// Primeiro e último mês com lançamentos.
    pub fn periodo(&self) -> Option<(String, String)> {
        let meses = || {
            let g = self.gastos.iter().map(|g| &g.mes);
            g.chain(self.contas.iter().map(|k| &k.mes)).chain(self.receitas.iter().map(|r| &r.mes))
        };
        Some((meses().min()?.clone(), meses().max()?.clone()))
    }

    fn do_modelo(abas: &[(String, Vec<Linha>)]) -> Self {
        let linhas = |nome: &str| {
            let l = abas.iter().find(|a| a.0 == nome).map_or(&[][..], |a| a.1.as_slice());
            // A primeira é o cabeçalho; a numeração é a que a pessoa vê na planilha.
            l.iter().enumerate().skip(1).map(|(i, l)| (i + 1, l))
        };
        let mut p = Planilha {
            modelo: true,
            ..Default::default()
        };
        for (_, l) in linhas("Cartões") {
            let Some(nome) = texto(coluna(l, 0)) else { continue };
            p.cartoes.push(Cartao {
                nome,
                // A planilha tira o zero da frente de um final como 0123.
                final_: texto(coluna(l, 1)).map(|f| format!("{f:0>4}")),
                vencimento: dia(coluna(l, 2)),
                melhor_dia: dia(coluna(l, 3)),
                limite: centavos(coluna(l, 4)),
            });
        }
        for (n, l) in linhas("Lançamentos") {
            if vazio(coluna(l, 0)) && vazio(coluna(l, 2)) {
                continue;
            }
            let (Some(mes), Some(cartao), Some(onde), Some(valor)) =
                (mes(coluna(l, 0)), texto(coluna(l, 1)), texto(coluna(l, 2)), centavos(coluna(l, 5)))
            else {
                p.avisos
                    .push(format!("Lançamentos, linha {n}: falta o mês, o cartão, o lugar ou o valor."));
                continue;
            };
            p.gastos.push(Gasto {
                cartao,
                mes,
                onde,
                descricao: texto(coluna(l, 3)),
                data: data(coluna(l, 4)),
                valor,
                parcela: (numero(coluna(l, 6)), numero(coluna(l, 7))),
                recorrente: sim(coluna(l, 8), "sim"),
                categoria: texto(coluna(l, 9)),
            });
        }
        for (_, l) in linhas("Contas") {
            let Some(nome) = texto(coluna(l, 0)) else { continue };
            p.bancos.push(Banco {
                nome,
                apelido: texto(coluna(l, 1)),
                saldo: centavos(coluna(l, 2)).unwrap_or(0),
                cheque: centavos(coluna(l, 3)).filter(|v| *v > 0),
            });
        }
        for (n, l) in linhas("Despesas") {
            let Some(descricao) = texto(coluna(l, 1)) else { continue };
            let (Some(mes), Some(valor)) = (mes(coluna(l, 0)), centavos(coluna(l, 4))) else {
                p.avisos.push(format!("Despesas, linha {n}: falta o mês ou o valor."));
                continue;
            };
            p.contas.push(Conta {
                mes,
                descricao,
                banco: texto(coluna(l, 2)),
                dia: dia(coluna(l, 3)),
                valor,
                variavel: sim(coluna(l, 5), "sim"),
                pago: sim(coluna(l, 6), "pago"),
            });
        }
        for (n, l) in linhas("Receitas") {
            let Some(descricao) = texto(coluna(l, 1)) else { continue };
            let Some(mes) = mes(coluna(l, 0)) else {
                p.avisos.push(format!("Receitas, linha {n}: falta o mês."));
                continue;
            };
            p.receitas.push(Receita {
                mes,
                descricao,
                previsto: centavos(coluna(l, 2)),
                efetivo: centavos(coluna(l, 3)),
            });
        }
        for (_, l) in linhas("Investimentos") {
            let Some(nome) = texto(coluna(l, 0)) else { continue };
            p.investimentos.push(Investimento {
                nome,
                tipo: match texto(coluna(l, 1)).unwrap_or_default().to_lowercase().as_str() {
                    "renda fixa" => "renda_fixa",
                    "renda variável" => "renda_variavel",
                    "fundos" => "fundos",
                    "cripto" => "cripto",
                    _ => "outro",
                },
                indexador: texto(coluna(l, 2)),
                aplicado: centavos(coluna(l, 3)).unwrap_or(0),
                atual: centavos(coluna(l, 4)),
                aplicado_em: data(coluna(l, 5)),
                resgate: data(coluna(l, 6)),
            });
        }
        // Cartão usado em um lançamento, mas fora da aba Cartões, também entra.
        let faltam: Vec<String> = p.gastos.iter().map(|g| g.cartao.clone()).collect();
        faltam.into_iter().for_each(|nome| p.garantir_cartao(nome));
        p
    }

    fn garantir_cartao(&mut self, nome: String) {
        if !self.cartoes.iter().any(|k| k.nome == nome) {
            self.cartoes.push(Cartao {
                nome,
                final_: None,
                vencimento: None,
                melhor_dia: None,
                limite: None,
            });
        }
    }

    fn antiga(abas: &[(String, Vec<Linha>)]) -> Self {
        let mut p = Planilha::default();
        for (aba, linhas) in abas.iter().filter(|a| a.0.starts_with("Cartão")) {
            let nome = if aba == APELIDO.0 { APELIDO.1 } else { aba };
            p.garantir_cartao(nome.into());
            for (i, l) in linhas.iter().enumerate() {
                let (Some(onde), false) = (texto(coluna(l, 0)), vazio(coluna(l, 1))) else {
                    continue;
                };
                let (Some(mes), Some(valor)) = (mes(coluna(l, 1)), centavos(coluna(l, 2))) else {
                    p.avisos.push(format!("{aba}, linha {}: o mês ou o valor não é válido.", i + 1));
                    continue;
                };
                let parcela = texto(coluna(l, 3)).unwrap_or_default();
                let partes = parcela.split_once('/').map(|(a, b)| (a.trim().parse().ok(), b.trim().parse().ok()));
                p.gastos.push(Gasto {
                    cartao: nome.into(),
                    mes,
                    onde,
                    descricao: None,
                    data: None,
                    valor,
                    parcela: partes.filter(|p| p.0.is_some() && p.1.is_some()).unwrap_or_default(),
                    recorrente: parcela.eq_ignore_ascii_case("rec"),
                    categoria: None,
                });
            }
        }
        let mut tem_mes = false;
        for (aba, linhas) in abas.iter().filter(|a| a.0.len() == 7 && ler(&format!("{}-01", a.0)).is_some()) {
            tem_mes = true;
            for l in linhas.iter().skip(1) {
                let (a, b) = (texto(coluna(l, 0)).unwrap_or_default(), texto(coluna(l, 1)).unwrap_or_default());
                let Some(valor) = centavos(coluna(l, 3)) else { continue };
                if b == "Previsão de Recebimento" {
                    p.receitas.push(Receita {
                        mes: aba.clone(),
                        descricao: "Previsão de recebimento".into(),
                        previsto: Some(valor),
                        efetivo: None,
                    });
                } else if !a.is_empty() && !a.starts_with("Cartão") && !matches!(b.as_str(), "Total" | "Lucro/Prej") {
                    // As linhas de cartão são somas das abas de cartão, já lidas.
                    p.contas.push(Conta {
                        mes: aba.clone(),
                        descricao: a,
                        banco: None,
                        dia: dia(coluna(l, 2)),
                        valor,
                        variavel: false,
                        pago: sim(coluna(l, 4), "pago"),
                    });
                }
            }
        }
        if !tem_mes {
            p.avisos
                .push("Não há abas de mês (2026-12, por exemplo): só os gastos dos cartões entram.".into());
        }
        p
    }

    /// Acrescenta ao cofre o que ainda não está nele. Cartões, contas e investimentos de mesmo nome são aproveitados.
    pub fn importar(&self, c: &Connection, bytes: &[u8]) -> Result<Entrou, Erro> {
        let resumo = resumo(bytes);
        let repetida: bool = c.query_row(
            "SELECT EXISTS (SELECT 1 FROM import_batches WHERE file_hash = ?1 AND card_id IS NULL AND account_id IS NULL)",
            [&resumo],
            |l| l.get(0),
        )?;
        exigir(!repetida, "Esta planilha já foi importada neste cofre.")?;
        let mut n = Entrou::default();

        let mut bancos = nomes(c, "SELECT banco, id FROM accounts")?;
        for b in &self.bancos {
            if bancos.contains_key(&b.nome) {
                n.repetidos += 1;
                continue;
            }
            let id = novo_id()?;
            c.execute(
                "INSERT INTO accounts (id, banco, apelido, saldo, limite_cheque_especial) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, b.nome, b.apelido, b.saldo, b.cheque],
            )?;
            bancos.insert(b.nome.clone(), id);
            n.bancos += 1;
        }

        let mut cartoes = nomes(c, "SELECT nome, id FROM cards")?;
        for k in &self.cartoes {
            if cartoes.contains_key(&k.nome) {
                continue;
            }
            let id = novo_id()?;
            c.execute(
                "INSERT INTO cards (id, nome, final, limite_total, dia_vencimento, melhor_dia_compra, arquivado) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0)",
                params![id, k.nome, k.final_, k.limite, k.vencimento, k.melhor_dia],
            )?;
            cartoes.insert(k.nome.clone(), id);
            n.cartoes += 1;
        }
        self.importar_gastos(c, &cartoes, &mut n)?;
        self.importar_contas(c, &bancos, &mut n)?;

        let mut tem = contagem(c, "SELECT mes_ref || '|' || descricao, COUNT(*) FROM incomes GROUP BY 1")?;
        for r in &self.receitas {
            if gastar(&mut tem, &format!("{}|{}", r.mes, r.descricao)) {
                n.repetidos += 1;
                continue;
            }
            c.execute(
                "INSERT INTO incomes (id, descricao, mes_ref, valor_previsto, valor_efetivo, recorrente) VALUES (?1, ?2, ?3, ?4, ?5, 0)",
                params![novo_id()?, r.descricao, r.mes, r.previsto, r.efetivo],
            )?;
            n.receitas += 1;
        }
        let mut tem = contagem(c, "SELECT instituicao, COUNT(*) FROM investments GROUP BY 1")?;
        for i in &self.investimentos {
            if gastar(&mut tem, &i.nome) {
                n.repetidos += 1;
                continue;
            }
            c.execute(
                "INSERT INTO investments (id, instituicao, tipo, indexador, valor_aportado, valor_atual, data_aporte, data_prevista_resgate)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![novo_id()?, i.nome, i.tipo, i.indexador, i.aplicado, i.atual, i.aplicado_em, i.resgate],
            )?;
            n.investimentos += 1;
        }

        let dados = json!({ "cards": n.cartoes, "expenses": n.gastos, "accounts": n.bancos, "instances": n.contas,
            "incomes": n.receitas, "investments": n.investimentos });
        c.execute(
            &format!("INSERT INTO import_batches (id, file_hash, banco, imported_at, resultado) VALUES (?1, ?2, ?3, {AGORA}, ?4)"),
            params![
                novo_id()?,
                resumo,
                if self.modelo { "planilha:template" } else { "planilha:legacy" },
                dados.to_string()
            ],
        )?;
        anotar(c, "import_batches", Some(&resumo), "insert", dados)?;
        Ok(n)
    }

    fn importar_gastos(&self, c: &Connection, cartoes: &HashMap<String, String>, n: &mut Entrou) -> Result<(), Erro> {
        let mut categorias = nomes(c, "SELECT lower(nome), id FROM categories")?;
        let mut grupos: HashMap<String, String> = HashMap::new();
        let mut tem = contagem(
            c,
            "SELECT card_id || '|' || invoice_mes || '|' || estabelecimento || '|' || valor_parcela || '|' || COALESCE(parcela_num, 0), COUNT(*)
             FROM card_expenses GROUP BY 1",
        )?;
        for g in &self.gastos {
            let Some(cartao) = cartoes.get(&g.cartao) else { continue };
            let (num, total) = g.parcela;
            if gastar(&mut tem, &format!("{cartao}|{}|{}|{}|{}", g.mes, g.onde, g.valor, num.unwrap_or(0))) {
                n.repetidos += 1;
                continue;
            }
            // Linhas da mesma compra ou assinatura voltam a andar juntas.
            let grupo = if total.is_some() || g.recorrente {
                let chave = format!("{cartao}|{}|{}|{total:?}", g.onde, g.valor);
                let id = grupos.get(&chave).cloned().map_or_else(novo_id, Ok)?;
                grupos.insert(chave, id.clone());
                Some(id)
            } else {
                None
            };
            let categoria = match &g.categoria {
                None => sugerida(c, &None, &g.onde)?,
                Some(nome) => {
                    let chave = nome.to_lowercase();
                    if !categorias.contains_key(&chave) {
                        let id = novo_id()?;
                        c.execute("INSERT INTO categories (id, nome) VALUES (?1, ?2)", [&id, nome])?;
                        categorias.insert(chave.clone(), id);
                    }
                    categorias.get(&chave).cloned()
                }
            };
            c.execute(
                &format!(
                    "INSERT INTO card_expenses (id, card_id, invoice_mes, estabelecimento, descricao, data_compra, valor_parcela, parcela_num, parcela_total,
                       valor_total_compra, grupo_parcelamento_id, recorrente, origem, status_conciliacao, categoria_id, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'import', 'pendente', ?13, {AGORA})"
                ),
                params![
                    novo_id()?,
                    cartao,
                    g.mes,
                    g.onde,
                    g.descricao,
                    g.data,
                    g.valor,
                    num,
                    total,
                    g.valor * i64::from(total.unwrap_or(1)),
                    grupo,
                    g.recorrente,
                    categoria,
                ],
            )?;
            n.gastos += 1;
        }
        Ok(())
    }

    fn importar_contas(&self, c: &Connection, bancos: &HashMap<String, String>, n: &mut Entrou) -> Result<(), Erro> {
        let mut series = nomes(c, "SELECT descricao, id FROM provisioned_expenses")?;
        let ultimo = self.contas.iter().map(|k| k.mes.clone()).max().unwrap_or_default();
        let mut por_nome: BTreeMap<&str, Vec<&Conta>> = BTreeMap::new();
        for k in &self.contas {
            por_nome.entry(&k.descricao).or_default().push(k);
        }
        for (nome, mut meses) in por_nome {
            meses.sort_by(|a, b| a.mes.cmp(&b.mes));
            let (primeira, recente) = (meses[0], meses[meses.len() - 1]);
            // Só é conta fixa se aparece em meses seguidos, sem repetir no mesmo mês, ou se está no último mês da planilha.
            let seguidos = meses.windows(2).all(|m| m[1].mes == somar(&m[0].mes, 1));
            let continua = recente.mes == ultimo;
            if series.contains_key(nome) || !seguidos || !(continua || meses.len() > 1) {
                continue;
            }
            let id = novo_id()?;
            c.execute(
                "INSERT INTO provisioned_expenses (id, account_id, descricao, valor_previsto, dia_vencimento, recorrencia, valor_variavel,
                   requer_confirmacao, ativo, mes_inicio, mes_fim) VALUES (?1, ?2, ?3, ?4, ?5, 'mensal', ?6, ?6, 1, ?7, ?8)",
                params![
                    id,
                    recente.banco.as_ref().and_then(|b| bancos.get(b)),
                    nome,
                    recente.valor,
                    recente.dia,
                    recente.variavel,
                    primeira.mes,
                    (!continua).then_some(&recente.mes),
                ],
            )?;
            series.insert(nome.into(), id);
        }
        let mut tem = contagem(c, "SELECT mes_ref || '|' || descricao, COUNT(*) FROM expense_instances GROUP BY 1")?;
        for k in &self.contas {
            if gastar(&mut tem, &format!("{}|{}", k.mes, k.descricao)) {
                n.repetidos += 1;
                continue;
            }
            c.execute(
                "INSERT INTO expense_instances (id, provisioned_id, mes_ref, descricao, valor_previsto, vencimento, status) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    novo_id()?,
                    series.get(&k.descricao),
                    k.mes,
                    k.descricao,
                    k.valor,
                    k.dia.map(|d| no_dia(&k.mes, d)),
                    if k.pago { "pago" } else { "previsto" },
                ],
            )?;
            n.contas += 1;
        }
        Ok(())
    }
}

fn nomes(c: &Connection, sql: &str) -> Result<HashMap<String, String>, Erro> {
    Ok(c.prepare(sql)?.query_map([], |l| Ok((l.get(0)?, l.get(1)?)))?.collect::<Result<_, _>>()?)
}

/// Quantos de cada já existem. Assim, uma planilha atualizada só acrescenta o que é novo, e dois gastos iguais seguem sendo dois.
fn contagem(c: &Connection, sql: &str) -> Result<HashMap<String, u32>, Erro> {
    Ok(c.prepare(sql)?.query_map([], |l| Ok((l.get(0)?, l.get(1)?)))?.collect::<Result<_, _>>()?)
}

fn gastar(tem: &mut HashMap<String, u32>, chave: &str) -> bool {
    match tem.get_mut(chave) {
        Some(n) if *n > 0 => {
            *n -= 1;
            true
        }
        _ => false,
    }
}
