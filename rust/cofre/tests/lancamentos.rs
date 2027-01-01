use cofre::{cartao, lancamentos::*, Sessao};
use rusqlite::Connection;
use serde_json::{json, Value};

fn cofre() -> (Sessao, String) {
    let (mut s, _) = Sessao::criar("Teste", &format!("a!{}", cofre::novo_id().unwrap())).unwrap();
    let cartao = Cartao {
        nome: "Cartão Azul".into(),
        vencimento: Some(5),
        fechamento: Some(25),
        ..Default::default()
    };
    let id = s.alterar(|c| salvar_cartao(c, &cartao)).unwrap();
    (s, id)
}

fn compra(cartao: &str, onde: &str, valor: i64, total: u32) -> Compra {
    let (valor, demais) = nucleo::dinheiro::parcelas(valor, total);
    Compra {
        cartao: cartao.into(),
        onde: onde.into(),
        fatura: "2026-11".into(),
        valor,
        demais,
        inicio: 1,
        total,
        ..Default::default()
    }
}

/// (mês, valor, parcela, total da compra), na ordem das faturas.
fn linhas(s: &Sessao, onde: &str) -> Vec<(String, i64, Option<u32>, i64)> {
    s.banco()
        .conexao()
        .prepare(
            "SELECT invoice_mes, valor_parcela, parcela_num, valor_total_compra FROM card_expenses WHERE estabelecimento = ?1 ORDER BY invoice_mes",
        )
        .unwrap()
        .query_map([onde], |l| Ok((l.get(0)?, l.get(1)?, l.get(2)?, l.get(3)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

fn valores(s: &Sessao, onde: &str) -> Vec<i64> {
    linhas(s, onde).iter().map(|l| l.1).collect()
}

fn no_mes(s: &Sessao, onde: &str, mes: &str) -> Gasto {
    gastos(s.banco().conexao(), mes).unwrap().into_iter().find(|g| g.onde == onde).unwrap()
}

/// O formulário de edição, sem nenhuma mudança.
fn aberta(g: &Gasto) -> Compra {
    Compra {
        cartao: g.cartao.clone(),
        fatura: g.fatura.clone(),
        onde: g.onde.clone(),
        descricao: g.descricao.clone(),
        data: g.data.clone(),
        valor: g.valor,
        demais: g.valor,
        inicio: 1,
        total: g.parcela.map_or(1, |p| p.1),
        recorrente: g.recorrente,
        categoria: g.categoria.clone(),
    }
}

/// Tudo o que está no banco, menos o histórico.
fn retrato(s: &Sessao) -> Vec<String> {
    let c = s.banco().conexao();
    let mut tudo = vec![];
    for t in ["cards", "card_expenses", "expense_instances", "merchant_rules", "categories"] {
        let mut q = c.prepare(&format!("SELECT * FROM {t} ORDER BY id")).unwrap();
        let n = q.column_count();
        let mut l = q.query([]).unwrap();
        while let Some(l) = l.next().unwrap() {
            tudo.push((0..n).map(|i| format!("{:?}", l.get::<_, rusqlite::types::Value>(i).unwrap())).collect());
        }
    }
    tudo
}

fn como_no_app_atual(c: &Connection) -> Value {
    let mut grupos: Vec<String> = vec![];
    let mut q = c
        .prepare(
            "SELECT e.estabelecimento, e.descricao, e.data_compra, e.invoice_mes, e.valor_parcela, e.parcela_num, e.parcela_total, e.valor_total_compra,
               e.grupo_parcelamento_id, e.recorrente, e.origem, e.status_conciliacao, k.nome
             FROM card_expenses e LEFT JOIN categories k ON k.id = e.categoria_id ORDER BY e.rowid",
        )
        .unwrap();
    let mut l = q.query([]).unwrap();
    let mut tudo = vec![];
    while let Some(l) = l.next().unwrap() {
        let t = |i| json!(l.get::<_, Option<String>>(i).unwrap());
        let n = |i| json!(l.get::<_, Option<i64>>(i).unwrap());
        let grupo = l.get::<_, Option<String>>(8).unwrap().map(|g| {
            grupos.iter().position(|x| *x == g).unwrap_or_else(|| {
                grupos.push(g);
                grupos.len() - 1
            })
        });
        tudo.push(json!([t(0), t(1), t(2), t(3), n(4), n(5), n(6), n(7), grupo, n(9), t(10), t(11), t(12)]));
    }
    Value::Array(tudo)
}

/// Repete aqui o roteiro que o app atual executou e compara linha por linha.
/// Para refazer a referência: node rust/app-atual.mjs referencia rust/cofre/tests/referencia.json
#[test]
fn grava_igual_ao_app_atual() {
    let passos: Vec<Value> = serde_json::from_str(include_str!("referencia.json")).unwrap();
    let (mut s, cartao) = cofre();
    let texto = |v: &Value| v.as_str().map(String::from);
    for (i, p) in passos.iter().enumerate() {
        let c = s.banco().conexao();
        let categoria = |nome: &Value| {
            categorias(c)
                .unwrap()
                .into_iter()
                .find(|k| Some(k.1.as_str()) == nome.as_str())
                .map(|k| k.0)
        };
        if let Some(a) = p["aprende"].as_array() {
            let cat = categoria(&a[1]);
            let g = no_mes(&s, a[0].as_str().unwrap(), "2026-12");
            s.alterar(|c| {
                editar(
                    c,
                    &g.id,
                    &Compra {
                        categoria: cat,
                        ..aberta(&g)
                    },
                    Alcance::SoEste,
                )
            })
            .unwrap();
        } else if let Some(e) = p["exclui"].as_array() {
            let g = no_mes(&s, e[0].as_str().unwrap(), e[1].as_str().unwrap());
            s.alterar(|c| excluir(c, &g.id, Alcance::Seguintes)).unwrap();
        } else {
            let valor = p["valorParcela"].as_i64().unwrap();
            let n = Compra {
                cartao: cartao.clone(),
                fatura: texto(&p["primeiraFatura"]).unwrap(),
                onde: texto(&p["estabelecimento"]).unwrap(),
                descricao: texto(&p["descricao"]),
                data: texto(&p["dataCompra"]),
                valor,
                demais: valor,
                inicio: p["parcelas"]["inicio"].as_u64().unwrap_or(1) as u32,
                total: p["parcelas"]["total"].as_u64().unwrap_or(1) as u32,
                recorrente: p["recorrente"].as_bool().unwrap_or(false),
                categoria: categoria(&p["categoria"]),
            };
            s.alterar(|c| lancar(c, &n)).unwrap();
        }
        assert_eq!(como_no_app_atual(s.banco().conexao()), p["linhas"], "passo {i}");
    }
}

#[test]
fn edita_uma_parcela_ou_as_seguintes() {
    let (mut s, k) = cofre();
    s.alterar(|c| lancar(c, &compra(&k, "Loja", 10_000, 3))).unwrap();
    assert_eq!(valores(&s, "Loja"), [3_334, 3_333, 3_333]);

    // Mudar só o nome não pode igualar os centavos das parcelas.
    let g = no_mes(&s, "Loja", "2026-11");
    let n = Compra {
        onde: "Loja Nova".into(),
        ..aberta(&g)
    };
    s.alterar(|c| editar(c, &g.id, &n, Alcance::Seguintes)).unwrap();
    assert_eq!(valores(&s, "Loja Nova"), [3_334, 3_333, 3_333]);

    let g = no_mes(&s, "Loja Nova", "2026-12");
    let n = Compra {
        valor: 5_000,
        demais: 5_000,
        ..aberta(&g)
    };
    s.alterar(|c| editar(c, &g.id, &n, Alcance::SoEste)).unwrap();
    assert_eq!(valores(&s, "Loja Nova"), [3_334, 5_000, 3_333]);
    assert!(linhas(&s, "Loja Nova").iter().all(|l| l.3 == 11_667));

    // Adiar a partir da segunda leva a terceira junto e não mexe na primeira.
    let g = no_mes(&s, "Loja Nova", "2026-12");
    let n = Compra {
        fatura: "2027-02".into(),
        ..aberta(&g)
    };
    s.alterar(|c| editar(c, &g.id, &n, Alcance::Seguintes)).unwrap();
    let meses: Vec<_> = linhas(&s, "Loja Nova").into_iter().map(|l| l.0).collect();
    assert_eq!(meses, ["2026-11", "2027-02", "2027-03"]);
}

#[test]
fn muda_o_numero_de_parcelas() {
    let (mut s, k) = cofre();
    s.alterar(|c| lancar(c, &compra(&k, "Loja", 10_000, 1))).unwrap();
    let g = no_mes(&s, "Loja", "2026-11");
    s.alterar(|c| editar(c, &g.id, &compra(&k, "Loja", 10_000, 3), Alcance::SoEste)).unwrap();
    let l = linhas(&s, "Loja");
    assert_eq!(
        l.iter().map(|l| (l.1, l.2)).collect::<Vec<_>>(),
        [(3_334, Some(1)), (3_333, Some(2)), (3_333, Some(3))]
    );
    assert!(l.iter().all(|l| l.3 == 10_000));

    // Da segunda em diante: 3 → 5 cria duas, e 5 → 2 apaga três.
    let g = no_mes(&s, "Loja", "2026-12");
    let com = |total| Compra { total, ..aberta(&g) };
    assert!(s.alterar(|c| editar(c, &g.id, &com(5), Alcance::SoEste)).is_err());
    assert!(s.alterar(|c| editar(c, &g.id, &com(1), Alcance::Seguintes)).is_err());
    s.alterar(|c| editar(c, &g.id, &com(5), Alcance::Seguintes)).unwrap();
    assert_eq!(valores(&s, "Loja"), [3_334, 3_333, 3_333, 3_333, 3_333]);
    assert_eq!(linhas(&s, "Loja")[4].0, "2027-03");
    s.alterar(|c| editar(c, &g.id, &com(2), Alcance::Seguintes)).unwrap();
    assert_eq!(valores(&s, "Loja"), [3_334, 3_333]);
    assert_eq!(no_mes(&s, "Loja", "2026-11").parcela, Some((1, 2)));

    // Da primeira, volta a ser à vista.
    let g = no_mes(&s, "Loja", "2026-11");
    let n = Compra {
        valor: 6_667,
        demais: 6_667,
        total: 1,
        ..aberta(&g)
    };
    s.alterar(|c| editar(c, &g.id, &n, Alcance::Seguintes)).unwrap();
    assert_eq!(linhas(&s, "Loja"), [("2026-11".to_string(), 6_667, None, 6_667)]);
    assert_eq!(no_mes(&s, "Loja", "2026-11").grupo, None);
}

#[test]
fn assinatura_muda_de_preco_e_termina() {
    let (mut s, k) = cofre();
    s.alterar(|c| lancar(c, &compra(&k, "Streaming", 3_990, 1))).unwrap();
    let g = no_mes(&s, "Streaming", "2026-11");
    let n = Compra {
        recorrente: true,
        ..aberta(&g)
    };
    s.alterar(|c| editar(c, &g.id, &n, Alcance::SoEste)).unwrap();
    assert_eq!(linhas(&s, "Streaming").len(), 12);

    let g = no_mes(&s, "Streaming", "2027-01");
    let n = Compra {
        valor: 4_490,
        demais: 4_490,
        ..aberta(&g)
    };
    s.alterar(|c| editar(c, &g.id, &n, Alcance::Seguintes)).unwrap();
    let v = valores(&s, "Streaming");
    assert_eq!((v[1], v[2], v[11]), (3_990, 4_490, 4_490));
    assert_eq!(s.alterar(|c| excluir(c, &g.id, Alcance::Seguintes)).unwrap(), 10);
    assert_eq!(valores(&s, "Streaming"), [3_990, 3_990]);
}

#[test]
fn desfaz_exatamente_e_so_a_ultima_acao() {
    let (mut s, k) = cofre();
    s.alterar(|c| lancar(c, &compra(&k, "Loja Exemplo", 10_000, 3))).unwrap();
    s.alterar(|c| lancar(c, &compra(&k, "Exemplo Dois", 500, 1))).unwrap();
    let antes = retrato(&s);
    let g = no_mes(&s, "Loja Exemplo", "2026-12");
    // Editar a categoria também cria regra e alcança outros gastos: tudo precisa voltar.
    let casa = categorias(s.banco().conexao()).unwrap()[0].0.clone();
    let n = Compra {
        categoria: Some(casa),
        total: 6,
        ..aberta(&g)
    };
    s.alterar_com_volta(|c| editar(c, &g.id, &n, Alcance::Seguintes)).unwrap();
    assert!(no_mes(&s, "Exemplo Dois", "2026-11").categoria.is_some());
    assert_ne!(retrato(&s), antes);
    assert!(s.desfazer().unwrap());
    assert!(s.pendente());
    assert_eq!(retrato(&s), antes);
    assert!(!s.desfazer().unwrap(), "só uma vez");

    s.alterar_com_volta(|c| excluir(c, &g.id, Alcance::SoEste)).unwrap();
    s.renomear("Outro nome").unwrap();
    assert!(!s.desfazer().unwrap(), "não pode levar junto o que veio depois");
}

#[test]
fn avulso_e_cartao() {
    let (mut s, k) = cofre();
    let n = Avulso {
        mes: "2026-12".into(),
        data: Some("2026-12-20".into()),
        onde: "Pix Fictício".into(),
        valor: 9_000,
        ..Default::default()
    };
    s.alterar(|c| salvar_avulso(c, &n)).unwrap();
    let a = avulsos(s.banco().conexao(), "2026-12").unwrap().remove(0);
    assert_eq!((a.valor, a.pago), (9_000, false));
    let n = Avulso {
        valor: 9_500,
        pago: true,
        ..a.clone()
    };
    s.alterar(|c| salvar_avulso(c, &n)).unwrap();
    assert_eq!(avulsos(s.banco().conexao(), "2026-12").unwrap(), [n]);
    assert_eq!(s.banco().mes("2026-12").unwrap().recorrentes, 9_500);
    s.alterar(|c| excluir_avulso(c, &a.id)).unwrap();
    assert!(s.alterar(|c| excluir_avulso(c, &a.id)).is_err());

    // Arquivado, o cartão sai de uso e os gastos ficam nos meses.
    s.alterar(|c| lancar(c, &compra(&k, "Loja", 100, 1))).unwrap();
    assert_eq!(ultimo_cartao(s.banco().conexao()).unwrap(), Some(k.clone()));
    s.alterar(|c| arquivar_cartao(c, &k)).unwrap();
    assert_eq!(ultimo_cartao(s.banco().conexao()).unwrap(), None);
    let em = |mes| cartoes(s.banco().conexao(), mes).unwrap().len();
    assert_eq!((em("2026-11"), em("2026-12"), linhas(&s, "Loja").len()), (1, 0, 1));
    let vazio = Cartao {
        nome: "Vazio".into(),
        ..Default::default()
    };
    let id = s.alterar(|c| salvar_cartao(c, &vazio)).unwrap();
    assert_eq!(s.alterar(|c| cartao::apagar(c, &id)).unwrap(), 0);
    assert_eq!(s.banco().total("cards").unwrap(), 1);
    // Mesmo arquivado, ele aparece na página de cartões e pode ser apagado com tudo.
    assert_eq!(cartao::com_gastos(s.banco().conexao()).unwrap().len(), 1);
    assert_eq!(s.alterar(|c| cartao::apagar(c, &k)).unwrap(), 1);
    assert_eq!(s.banco().total("cards").unwrap() + s.banco().total("card_expenses").unwrap(), 0);
    assert!(s.alterar(|c| cartao::apagar(c, &k)).is_err());
}

#[test]
fn cada_cartao_tem_uma_cor_diferente() {
    let (mut s, k) = cofre();
    let mut novo = |emissor: &str| {
        let n = Cartao {
            nome: format!("Cartão {emissor}"),
            emissor: Some(emissor.into()),
            ..Default::default()
        };
        s.alterar(|c| salvar_cartao(c, &n)).unwrap()
    };
    let (inter, itau) = (novo("inter"), novo("itau"));
    let ver = |s: &Sessao, id: &str| cartoes(s.banco().conexao(), "2026-11").unwrap().into_iter().find(|c| c.id == id).unwrap();
    let cor = |s: &Sessao, id: &str| ver(s, id).cor;
    // Sem banco, a primeira livre; os dois bancos laranja não ficam iguais.
    assert_eq!([&k, &inter, &itau].map(|id| cor(&s, id)), ["roxo", "laranja", "azul"]);
    // A escolhida vale, e quem estava com ela no automático passa para outra.
    let escolhido = Cartao {
        cor: "laranja".into(),
        ..ver(&s, &itau)
    };
    s.alterar(|c| salvar_cartao(c, &escolhido)).unwrap();
    assert_eq!([&k, &inter, &itau].map(|id| cor(&s, id)), ["roxo", "azul", "laranja"]);
    // Cor desconhecida não é gravada.
    let errado = Cartao {
        cor: "xadrez".into(),
        ..ver(&s, &itau)
    };
    s.alterar(|c| salvar_cartao(c, &errado)).unwrap();
    assert_eq!(cor(&s, &itau), "laranja");
}

#[test]
fn apagar_cartao_leva_tudo_dele_e_so_dele() {
    let (mut s, k) = cofre();
    let outro = Cartao {
        nome: "Cartão Verde".into(),
        ..Default::default()
    };
    let outro = s.alterar(|c| salvar_cartao(c, &outro)).unwrap();
    s.alterar(|c| {
        lancar(c, &compra(&k, "Notebook", 90_000, 9))?;
        lancar(c, &compra(&outro, "Mercado", 5_000, 1))?;
        for (n, id) in [&k, &outro].into_iter().enumerate() {
            c.execute(
                "INSERT INTO invoices (id, card_id, mes_ref, status, total_fatura) VALUES (?1, ?2, '2026-11', 'fechada', 10000)",
                [&format!("f{n}"), id],
            )?;
            c.execute(
                "INSERT INTO alerts (id, tipo, referencia, mensagem, status) VALUES (?1, 'divergencia', ?2, 'x', 'pendente')",
                [&format!("a{n}"), &format!("{id}:2026-11")],
            )?;
            c.execute(
                "INSERT INTO import_batches (id, file_hash, card_id, imported_at) VALUES (?1, 'h', ?2, '2026-11-01')",
                [&format!("i{n}"), id],
            )?;
        }
        Ok(())
    })
    .unwrap();
    assert_eq!(
        cartao::historico(s.banco().conexao(), &k).unwrap(),
        Some((9, "2026-11".into(), "2027-07".into()))
    );
    assert_eq!(s.alterar_com_volta(|c| cartao::apagar(c, &k)).unwrap(), 9);
    let totais = |s: &Sessao| ["cards", "card_expenses", "invoices", "alerts", "import_batches"].map(|t| s.banco().total(t).unwrap());
    assert_eq!(totais(&s), [1; 5]);
    assert_eq!(cartao::historico(s.banco().conexao(), &k).unwrap(), None);
    assert_eq!(valores(&s, "Mercado"), [5_000]);
    assert!(s.desfazer().unwrap());
    assert_eq!(totais(&s), [2, 10, 2, 2, 2]);
}

#[test]
fn detalhe_mostra_so_o_cartao_e_o_mes_pedidos() {
    let (mut s, k) = cofre();
    let azul = Cartao {
        limite: Some(100_000),
        ..cartao::com_gastos(s.banco().conexao()).unwrap().remove(0)
    };
    let outro = Cartao {
        nome: "Cartão Verde".into(),
        ..Default::default()
    };
    s.alterar(|c| {
        salvar_cartao(c, &azul)?;
        let outro = salvar_cartao(c, &outro)?;
        lancar(c, &compra(&k, "Geladeira", 30_000, 3))?;
        lancar(c, &compra(&k, "Padaria", 1_500, 1))?;
        lancar(c, &compra(&outro, "Mercado", 5_000, 1))?;
        c.execute(
            "INSERT INTO invoices (id, card_id, mes_ref, status, total_fatura) VALUES ('f', ?1, '2026-11', 'fechada', 12000)",
            [&k],
        )?;
        Ok(())
    })
    .unwrap();
    let ver = |mes| cartao::detalhe(s.banco().conexao(), &azul, mes, "2026-11").unwrap();
    let d = ver("2026-11");
    assert_eq!((d.fatura.total, d.gastos.len(), d.do_banco, d.depois), (11_500, 2, Some(12_000), 20_000));
    assert_eq!(
        (d.livre, d.fatura.paga, d.fatura.vencimento.as_deref()),
        (Some(68_500), false, Some("2026-11-05"))
    );
    assert_eq!(
        d.meses,
        [("2026-11".into(), 11_500), ("2026-12".into(), 10_000), ("2027-01".into(), 10_000)]
    );
    let d = ver("2027-01");
    assert_eq!((d.fatura.total, d.gastos.len(), d.do_banco, d.depois), (10_000, 1, None, 0));
    assert_eq!((ver("2027-05").fatura.total, ver("2027-05").gastos.len()), (0, 0));
}

#[test]
fn recusa_dados_incompletos_sem_gravar_nada() {
    let (mut s, k) = cofre();
    let certa = compra(&k, "Loja", 10_000, 3);
    for ruim in [
        Compra { valor: 0, ..certa.clone() },
        Compra {
            onde: "  ".into(),
            ..certa.clone()
        },
        Compra {
            cartao: String::new(),
            ..certa.clone()
        },
        Compra {
            cartao: "inexistente".into(),
            ..certa.clone()
        },
        Compra { inicio: 4, ..certa.clone() },
        Compra {
            fatura: "2026-13".into(),
            ..certa.clone()
        },
        Compra {
            data: Some("20/12/2026".into()),
            ..certa
        },
    ] {
        assert!(s.alterar(|c| lancar(c, &ruim)).is_err(), "{ruim:?}");
    }
    assert_eq!(s.banco().total("card_expenses").unwrap(), 0);
}
