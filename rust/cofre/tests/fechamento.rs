use cofre::{fechamento::*, lancamentos::*, Sessao};
use serde_json::{json, Value};

const HOJE: &str = "2026-12-20";
const ATUAL: &str = "2026-12";
const MESES: [&str; 5] = ["2026-11", "2026-12", "2027-01", "2027-02", "2027-03"];

fn cofre() -> Sessao {
    let (mut s, _) = Sessao::criar("Teste", &format!("a!{}", cofre::novo_id().unwrap())).unwrap();
    let k = Cartao {
        nome: "Cartão Azul".into(),
        vencimento: Some(5),
        fechamento: Some(25),
        ..Default::default()
    };
    s.alterar(|c| {
        let cartao = salvar_cartao(c, &k)?;
        lancar(
            c,
            &Compra {
                cartao,
                onde: "Loja Fictícia".into(),
                fatura: ATUAL.into(),
                valor: 12_300,
                demais: 12_300,
                inicio: 1,
                total: 3,
                ..Default::default()
            },
        )
    })
    .unwrap();
    s
}

fn mes(s: &Sessao, m: &str) -> Fechamento {
    fechamento(s.banco().conexao(), m, ATUAL).unwrap()
}
fn conta(s: &Sessao, nome: &str, m: &str) -> Conta {
    mes(s, m).contas.into_iter().find(|k| k.descricao == nome).unwrap()
}
fn receita(s: &Sessao, nome: &str, m: &str) -> Receita {
    mes(s, m).receitas.into_iter().find(|k| k.descricao == nome).unwrap()
}
/// Valor da conta em cada um dos meses; `None` onde ela não existe.
fn valores(s: &Sessao, nome: &str) -> Vec<Option<i64>> {
    MESES
        .iter()
        .map(|m| mes(s, m).contas.iter().find(|k| k.descricao == nome).map(|k| k.valor))
        .collect()
}
fn recebidos(s: &Sessao, nome: &str) -> Vec<Option<i64>> {
    MESES
        .iter()
        .map(|m| mes(s, m).receitas.iter().find(|k| k.descricao == nome).map(|k| k.valor))
        .collect()
}
fn textos(s: &Sessao, m: &str, hoje: &str) -> Vec<String> {
    pendencias(s.banco().conexao(), m, hoje).unwrap().into_iter().map(|p| p.texto).collect()
}

fn aluguel() -> Conta {
    Conta {
        mes: "2026-11".into(),
        descricao: "Aluguel".into(),
        valor: 165_000,
        dia: Some(31),
        ..Default::default()
    }
}
fn luz() -> Conta {
    Conta {
        descricao: "Luz".into(),
        valor: 20_000,
        dia: Some(15),
        variavel: true,
        ..aluguel()
    }
}

/// Repete o roteiro que o app atual executou e compara o que os dois mostram em cada mês.
/// Para refazer a referência: node rust/app-atual.mjs referencia rust/cofre/tests/referencia.json
#[test]
fn mostra_os_mesmos_meses_que_o_app_atual() {
    let passos: Vec<Value> = serde_json::from_str(include_str!("referencia-fechamento.json")).unwrap();
    let mut s = cofre();
    let t = |v: &Value| v.as_str().unwrap_or_default().to_string();
    let op = |v: &Value| v.as_str().map(String::from);
    for (i, p) in passos.iter().enumerate() {
        let (tipo, a) = p.as_object().unwrap().iter().find(|(k, _)| *k != "meses").unwrap();
        let (nome, m) = (t(&a[0]), t(&a[1]));
        match tipo.as_str() {
            "conta" => {
                let n = Conta {
                    mes: t(&a["mesInicio"]),
                    descricao: t(&a["descricao"]),
                    valor: a["valorPrevisto"].as_i64().unwrap(),
                    dia: a["diaVencimento"].as_u64().map(|d| d as u32),
                    variavel: a["valorVariavel"].as_bool().unwrap(),
                    fim: op(&a["mesFim"]),
                    ..Default::default()
                };
                s.alterar(|c| criar_conta(c, &n)).unwrap();
            }
            "avulsa" => {
                let n = Avulso {
                    mes: nome,
                    onde: m,
                    valor: a[2].as_i64().unwrap(),
                    data: op(&a[3]),
                    ..Default::default()
                };
                s.alterar(|c| salvar_avulso(c, &n)).unwrap();
            }
            "receita" => {
                let n = Receita {
                    mes: t(&a["mesRef"]),
                    descricao: t(&a["descricao"]),
                    valor: a["valorPrevisto"].as_i64().unwrap(),
                    variavel: a["valorVariavel"].as_bool().unwrap(),
                    fim: op(&a["mesFim"]),
                    ..Default::default()
                };
                s.alterar(|c| criar_receita(c, &n, a["recorrente"] == true, ATUAL)).unwrap();
            }
            "confirmaConta" => {
                let k = conta(&s, &nome, &m);
                let n = Conta {
                    valor: a[2].as_i64().unwrap(),
                    confirmado: true,
                    ..k.clone()
                };
                s.alterar(|c| editar_conta(c, &k, &n, Alcance::SoEste)).unwrap();
            }
            "pagaConta" => {
                let k = conta(&s, &nome, &m);
                s.alterar(|c| pagar_conta(c, &k, a[2] == true)).unwrap();
            }
            "recebe" => {
                let r = receita(&s, &nome, &m);
                let n = Receita {
                    valor: a[2].as_i64().unwrap(),
                    recebido: true,
                    ..r.clone()
                };
                s.alterar(|c| editar_receita(c, &r, &n, Alcance::SoEste, ATUAL)).unwrap();
            }
            "pagaFatura" => {
                let f = mes(&s, &nome).faturas.remove(0);
                s.alterar(|c| pagar_fatura(c, &f, true)).unwrap();
            }
            "encerraConta" => {
                let k = conta(&s, &nome, &m);
                s.alterar(|c| encerrar_conta(c, &k)).unwrap();
            }
            "encerraReceita" => {
                let r = receita(&s, &nome, &m);
                s.alterar(|c| encerrar_receita(c, &r, ATUAL)).unwrap();
            }
            outro => panic!("passo desconhecido: {outro}"),
        }
        for (j, m) in MESES.iter().enumerate() {
            let mut f = mes(&s, m);
            f.contas.sort_by(|a, b| a.descricao.cmp(&b.descricao));
            let status = |k: &Conta| ["previsto", "confirmado", "pago"][if k.pago { 2 } else { k.confirmado.into() }];
            let b = s.banco().mes(m).unwrap();
            let aqui = json!({
                "contas": f.contas.iter().map(|k| json!([k.descricao, k.valor, k.vencimento, status(k), k.variavel])).collect::<Vec<_>>(),
                "receitas": f.receitas.iter().map(|r| json!([r.descricao, r.valor, r.recebido, r.variavel])).collect::<Vec<_>>(),
                "fatura": f.faturas.first().map_or(json!([0, false]), |f| json!([f.total, f.paga])),
                "comprometido": { "mes": m, "cartoes": b.cartoes, "recorrentes": b.recorrentes, "receitaPrevista": b.receita_prevista },
            });
            assert_eq!(aqui, p["meses"][j], "passo {i} ({tipo}), {m}");
            assert_eq!(
                (f.total_faturas(), f.total_contas(), f.receita()),
                (b.cartoes, b.recorrentes, b.receita_prevista),
                "a tela e o gráfico precisam somar igual"
            );
        }
    }
}

#[test]
fn olhar_o_mes_nao_grava_nada() {
    let mut s = cofre();
    s.alterar(|c| criar_conta(c, &aluguel())).unwrap();
    let antes = s.banco().conexao().total_changes();
    for m in MESES {
        mes(&s, m);
        textos(&s, m, HOJE);
    }
    assert_eq!(s.banco().conexao().total_changes(), antes);
    assert_eq!(conta(&s, "Aluguel", "2027-02").vencimento.as_deref(), Some("2027-02-28"));
    assert_eq!(conta(&s, "Aluguel", "2027-02").dia, Some(31));
}

#[test]
fn conta_tirada_do_mes_nao_volta() {
    let mut s = cofre();
    s.alterar(|c| criar_conta(c, &aluguel())).unwrap();
    let k = conta(&s, "Aluguel", ATUAL);
    s.alterar(|c| tirar_conta(c, &k, true)).unwrap();
    assert!(conta(&s, "Aluguel", ATUAL).fora());
    assert_eq!(
        valores(&s, "Aluguel"),
        [Some(165_000), Some(0), Some(165_000), Some(165_000), Some(165_000)]
    );
    assert_eq!(mes(&s, ATUAL).falta_pagar(), 12_300);
    // A regra com que o app atual cria as contas do mês não encontra nada para criar.
    let criaria: i64 = s
        .banco()
        .conexao()
        .query_row(
            "SELECT COUNT(*) FROM provisioned_expenses p WHERE NOT EXISTS (SELECT 1 FROM expense_instances i WHERE i.provisioned_id = p.id AND i.mes_ref = ?1)",
            [ATUAL],
            |l| l.get(0),
        )
        .unwrap();
    assert_eq!(criaria, 0);
    let k = conta(&s, "Aluguel", ATUAL);
    s.alterar(|c| tirar_conta(c, &k, false)).unwrap();
    let k = conta(&s, "Aluguel", ATUAL);
    assert_eq!((k.valor, k.pago, k.fora()), (165_000, false, false));
}

#[test]
fn mudar_o_valor_daqui_em_diante_preserva_o_passado() {
    let mut s = cofre();
    s.alterar(|c| criar_conta(c, &aluguel())).unwrap();
    let fevereiro = conta(&s, "Aluguel", "2027-02");
    s.alterar(|c| pagar_conta(c, &fevereiro, true)).unwrap();
    let k = conta(&s, "Aluguel", "2027-01");
    let n = Conta {
        valor: 180_000,
        dia: Some(10),
        fim: Some("2027-05".into()),
        ..k.clone()
    };
    s.alterar(|c| editar_conta(c, &k, &n, Alcance::Seguintes)).unwrap();
    // Fevereiro já estava pago e fica como foi.
    assert_eq!(
        valores(&s, "Aluguel"),
        [Some(165_000), Some(165_000), Some(180_000), Some(165_000), Some(180_000)]
    );
    assert_eq!(conta(&s, "Aluguel", "2027-03").vencimento.as_deref(), Some("2027-03-10"));
    assert_eq!(conta(&s, "Aluguel", "2026-12").vencimento.as_deref(), Some("2026-12-31"));
    assert!(mes(&s, "2027-06").contas.is_empty());

    // Só este mês: os outros não mudam.
    let k = conta(&s, "Aluguel", "2027-01");
    let n = Conta {
        descricao: "Aluguel com multa".into(),
        valor: 190_000,
        ..k.clone()
    };
    s.alterar(|c| editar_conta(c, &k, &n, Alcance::SoEste)).unwrap();
    assert_eq!(valores(&s, "Aluguel")[4], Some(180_000));
    assert_eq!(valores(&s, "Aluguel com multa"), [None, None, Some(190_000), None, None]);
    assert!(s
        .alterar(|c| editar_conta(c, &k, &Conta { valor: 0, ..k.clone() }, Alcance::SoEste))
        .is_err());
}

#[test]
fn encerra_e_recomeca_sem_mexer_nos_meses_parados() {
    let mut s = cofre();
    s.alterar(|c| criar_conta(c, &aluguel())).unwrap();
    // Encerrar sem ter olhado os meses anteriores não pode apagá-los.
    let k = conta(&s, "Aluguel", "2027-01");
    s.alterar(|c| encerrar_conta(c, &k)).unwrap();
    assert_eq!(valores(&s, "Aluguel"), [Some(165_000), Some(165_000), None, None, None]);
    let e = encerradas(s.banco().conexao()).unwrap();
    assert_eq!((e.len(), e[0].1.as_str(), e[0].2.as_str()), (1, "Aluguel", "2026-12"));
    s.alterar(|c| recomecar_conta(c, &e[0].0, "2027-03")).unwrap();
    assert_eq!(valores(&s, "Aluguel"), [Some(165_000), Some(165_000), None, None, Some(165_000)]);
    assert!(encerradas(s.banco().conexao()).unwrap().is_empty());

    // Criada por engano: some por completo.
    s.alterar(|c| criar_conta(c, &luz())).unwrap();
    let k = conta(&s, "Luz", "2026-11");
    s.alterar(|c| encerrar_conta(c, &k)).unwrap();
    assert_eq!(valores(&s, "Luz"), [None; 5]);
    assert!(encerradas(s.banco().conexao()).unwrap().is_empty());
}

#[test]
fn reabrir_conta_variavel_mantem_o_valor_informado() {
    let mut s = cofre();
    s.alterar(|c| criar_conta(c, &luz())).unwrap();
    let k = conta(&s, "Luz", ATUAL);
    assert!(k.falta_valor());
    let n = Conta {
        valor: 23_410,
        confirmado: true,
        pago: true,
        ..k.clone()
    };
    s.alterar(|c| editar_conta(c, &k, &n, Alcance::SoEste)).unwrap();
    let k = conta(&s, "Luz", ATUAL);
    s.alterar(|c| pagar_conta(c, &k, false)).unwrap();
    let k = conta(&s, "Luz", ATUAL);
    assert_eq!((k.valor, k.confirmado, k.pago, k.falta_valor()), (23_410, true, false, false));
    assert_eq!(valores(&s, "Luz")[2], Some(20_000));
}

#[test]
fn reabrir_fatura_importada_nao_perde_a_leitura() {
    let mut s = cofre();
    let f = mes(&s, ATUAL).faturas.remove(0);
    s.alterar(|c| {
        c.execute(
            "INSERT INTO invoices (id, card_id, mes_ref, status, total_fatura, vencimento) VALUES ('f', ?1, ?2, 'fechada', 12300, '2026-12-07')",
            [&f.cartao.id, ATUAL],
        )?;
        Ok(())
    })
    .unwrap();
    let estado = |s: &Sessao| -> (String, Option<i64>, Option<i64>) {
        s.banco()
            .conexao()
            .query_row("SELECT status, total_fatura, valor_pago FROM invoices", [], |l| {
                Ok((l.get(0)?, l.get(1)?, l.get(2)?))
            })
            .unwrap()
    };
    let f = mes(&s, ATUAL).faturas.remove(0);
    assert_eq!(f.vencimento.as_deref(), Some("2026-12-07"));
    s.alterar(|c| pagar_fatura(c, &f, true)).unwrap();
    assert_eq!(estado(&s), ("paga".into(), Some(12_300), Some(12_300)));
    s.alterar(|c| pagar_fatura(c, &f, false)).unwrap();
    assert_eq!(estado(&s), ("fechada".into(), Some(12_300), None));
}

#[test]
fn receita_muda_daqui_em_diante_e_sai_so_de_um_mes() {
    let mut s = cofre();
    let salario = Receita {
        mes: "2026-11".into(),
        descricao: "Salário".into(),
        valor: 620_000,
        ..Default::default()
    };
    s.alterar(|c| criar_receita(c, &salario, true, ATUAL)).unwrap();
    let r = receita(&s, "Salário", ATUAL);
    assert!(r.recebido && !receita(&s, "Salário", "2027-01").recebido);
    // Janeiro já existe como linha, e precisa acompanhar.
    let j = receita(&s, "Salário", "2027-01");
    s.alterar(|c| editar_receita(c, &j, &j, Alcance::SoEste, ATUAL)).unwrap();
    let n = Receita { valor: 700_000, ..r.clone() };
    s.alterar(|c| editar_receita(c, &r, &n, Alcance::Seguintes, ATUAL)).unwrap();
    assert_eq!(
        recebidos(&s, "Salário"),
        [Some(620_000), Some(700_000), Some(700_000), Some(700_000), Some(700_000)]
    );
    let r = receita(&s, "Salário", "2027-02");
    s.alterar(|c| tirar_receita(c, &r, true, ATUAL)).unwrap();
    assert!(receita(&s, "Salário", "2027-02").fora());
    assert_eq!(s.banco().mes("2027-02").unwrap().receita_prevista, 0);
    let r = receita(&s, "Salário", "2027-02");
    s.alterar(|c| tirar_receita(c, &r, false, ATUAL)).unwrap();
    assert_eq!(recebidos(&s, "Salário")[3], Some(700_000));

    // Mudar em um mês passado alcança os que já contam como recebidos.
    let r = receita(&s, "Salário", "2026-11");
    s.alterar(|c| editar_receita(c, &r, &Receita { valor: 650_000, ..r.clone() }, Alcance::Seguintes, ATUAL))
        .unwrap();
    assert_eq!(recebidos(&s, "Salário"), [Some(650_000); 5]);
}

#[test]
fn pendencias_dizem_o_que_fazer() {
    let mut s = cofre();
    let internet = Conta {
        descricao: "Internet".into(),
        dia: Some(21),
        variavel: false,
        ..luz()
    };
    let aula = Receita {
        mes: ATUAL.into(),
        descricao: "Aula".into(),
        valor: 80_000,
        variavel: true,
        ..Default::default()
    };
    s.alterar(|c| {
        criar_conta(c, &luz())?;
        criar_conta(c, &internet)?;
        criar_conta(c, &Conta { dia: Some(2), ..aluguel() })?;
        criar_receita(c, &aula, false, ATUAL)?;
        c.execute(
            "INSERT INTO alerts (id, tipo, referencia, mensagem, status) VALUES ('a', 'suspeito', 'k:2027-01', 'Confira a taxa.', 'pendente')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    // A fatura vencida é lembrada mesmo depois de o cartão já ter tido uma importação.
    s.alterar(|c| {
        c.execute(
            "INSERT INTO import_batches (id, file_hash, banco, card_id, imported_at) SELECT 'i', 'h', 'fatura:nubank', id, '2026-10-01' FROM cards",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(
        textos(&s, ATUAL, HOJE),
        [
            "3 contas de novembro ainda estão em aberto.",
            "Aluguel venceu em 02/12.",
            "A fatura do Cartão Azul venceu em 05/12.",
            "Falta o valor de Luz. Ela venceu em 15/12.",
            "Internet vence amanhã.",
            "Confirme quanto entrou de Aula.",
            "Confira a taxa.",
        ]
    );
    assert_eq!(textos(&s, "2026-11", HOJE), ["3 contas de novembro ainda estão em aberto."]);
    assert_eq!(textos(&s, "2027-01", HOJE), ["Confira a taxa."]);

    s.alterar(|c| {
        pagar_mes(c, "2026-11")?;
        pagar_mes(c, ATUAL)?;
        resolver_aviso(c, "a")
    })
    .unwrap();
    assert_eq!(mes(&s, ATUAL).falta_pagar(), 0);
    assert_eq!(textos(&s, ATUAL, HOJE), ["Confirme quanto entrou de Aula."]);
    // No fim do mês, o que vence no começo do próximo já aparece.
    assert_eq!(textos(&s, ATUAL, "2026-12-30")[0], "Aluguel vence em 3 dias.");
    let ultima = pendencias(s.banco().conexao(), ATUAL, HOJE).unwrap().remove(0);
    assert!(matches!(ultima.acao, Acao::ValorReceita(_)));
}
