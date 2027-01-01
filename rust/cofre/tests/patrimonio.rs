use cofre::{fechamento::*, lancamentos::*, metas::*, patrimonio::*, simular::*, Conexao, Sessao};
use serde_json::{json, Value};

const HOJE: &str = "2026-12-20";
const ATUAL: &str = "2026-12";

fn cofre() -> Sessao {
    Sessao::criar("Teste", &format!("a!{}", cofre::novo_id().unwrap())).unwrap().0
}
fn cartao(nome: &str, limite: Option<i64>, fechamento: u32, vencimento: u32) -> Cartao {
    Cartao {
        nome: nome.into(),
        limite,
        fechamento: Some(fechamento),
        vencimento: Some(vencimento),
        ..Default::default()
    }
}
fn compra(cartao: &str, valor: i64, fatura: &str, total: u32, recorrente: bool) -> Compra {
    Compra {
        cartao: cartao.into(),
        onde: "Notebook Fictício".into(),
        fatura: fatura.into(),
        valor,
        demais: valor,
        inicio: 1,
        total,
        recorrente,
        ..Default::default()
    }
}
fn banco(nome: &str, saldo: i64) -> ContaBancaria {
    ContaBancaria {
        banco: nome.into(),
        saldo,
        ..Default::default()
    }
}
fn investir(s: &mut Sessao, nome: &str, aplicado: i64, atual: Option<i64>) -> Parte {
    let n = Investimento {
        nome: nome.into(),
        tipo: "renda_fixa".into(),
        aplicado,
        atual,
        ..Default::default()
    };
    s.alterar(|c| salvar_investimento(c, &n)).unwrap();
    let i = investimentos(s.banco().conexao()).unwrap().into_iter().find(|i| i.nome == nome).unwrap();
    Parte {
        valor: i.valor(),
        investimento: i.id,
        percentual: 100,
    }
}
fn parte(p: &Parte, percentual: i64) -> Parte {
    Parte { percentual, ..p.clone() }
}
fn meta(descricao: &str, alvo: i64, data: &str, partes: Vec<Parte>) -> Meta {
    Meta {
        descricao: descricao.into(),
        alvo,
        data: Some(data.into()),
        partes,
        ..Default::default()
    }
}
fn ver<T>(s: &Sessao, f: impl FnOnce(&Conexao) -> Result<T, cofre::Erro>) -> T {
    f(s.banco().conexao()).unwrap()
}

/// O mesmo cenário montado pelo app atual (app-atual.mjs referencia).
#[test]
fn igual_ao_app_atual() {
    let r: Value = serde_json::from_str(include_str!("referencia-patrimonio.json")).unwrap();
    let mut s = cofre();
    let azul = s.alterar(|c| salvar_cartao(c, &cartao("Cartão Azul", Some(800_000), 25, 5))).unwrap();
    s.alterar(|c| salvar_cartao(c, &cartao("Cartão Verde", None, 3, 10))).unwrap();
    s.alterar(|c| lancar(c, &compra(&azul, 41_990, "2027-01", 10, false))).unwrap();
    let aluguel = Conta {
        mes: ATUAL.into(),
        descricao: "Aluguel Exemplo".into(),
        valor: 165_000,
        ..Default::default()
    };
    let reforma = Avulso {
        mes: ATUAL.into(),
        onde: "Reforma Modelo".into(),
        valor: 300_000,
        ..Default::default()
    };
    let salario = Receita {
        mes: ATUAL.into(),
        descricao: "Salário Fictício".into(),
        valor: 400_000,
        ..Default::default()
    };
    s.alterar(|c| criar_conta(c, &aluguel)).unwrap();
    s.alterar(|c| salvar_avulso(c, &reforma)).unwrap();
    s.alterar(|c| criar_receita(c, &salario, true, ATUAL)).unwrap();
    s.alterar(|c| salvar_conta_bancaria(c, &banco("Banco Exemplo", 150_000), HOJE)).unwrap();
    s.alterar(|c| salvar_conta_bancaria(c, &banco("Banco Modelo", -20_000), HOJE)).unwrap();
    let tesouro = investir(&mut s, "Tesouro Inventado", 1_000_000, Some(1_100_005));
    let cdb = investir(&mut s, "CDB Fictício", 500_000, None);

    s.alterar(|c| salvar_meta(c, &meta("Viagem Exemplo", 900_000, "2027-07-31", vec![parte(&tesouro, 50)])))
        .unwrap();
    let carro = |p| meta("Carro Modelo", 3_000_000, "2028-12-31", vec![parte(&tesouro, p), cdb.clone()]);
    let recusou = s.alterar(|c| salvar_meta(c, &carro(60))).unwrap_err().to_string();
    assert_eq!(recusou, "Só 50% de Tesouro Inventado está livre. O resto já está em outras metas.");
    s.alterar(|c| salvar_meta(c, &carro(33))).unwrap();
    assert_eq!(r["recusas"], json!([false, true, false, false]));

    let p = ver(&s, |c| patrimonio(c, ATUAL));
    assert_eq!(
        r["patrimonio"],
        json!({ "contas": p.contas, "investimentos": p.investido, "divida": p.a_pagar, "total": p.total() })
    );
    let m = ver(&s, metas);
    assert_eq!(
        r["metas"],
        json!(m.iter().map(|m| json!([m.descricao, m.alcancado()])).collect::<Vec<_>>())
    );
    // As metas arredondam uma a uma; pode faltar um centavo.
    let guardado = ver(&s, |c| reserva(c, ATUAL)).guardado;
    assert!((r["disponivelParaReserva"].as_i64().unwrap() - guardado).abs() <= 1, "{guardado}");
    let proj = ver(&s, |c| projecao(c, ATUAL));
    assert!((r["sobraMedia"].as_i64().unwrap() - proj.sobra_media()).abs() <= 1);
    let juntar: Vec<Value> = [100_000, 1_000_000, 2_500_000]
        .iter()
        .map(|v| proj.juntar(*v).map(|(a, b)| json!([v, a, b])).unwrap())
        .collect();
    assert_eq!(r["juntar"], json!(juntar));
    let mut l = ver(&s, |c| opcoes(c, HOJE));
    ordenar(&mut l, 250_000);
    let vistas: Vec<Value> = l
        .iter()
        .map(|o| json!([o.nome, o.fatura, o.dias, o.esperar.as_ref().map(|_| nucleo::mes::somar(&o.fatura, 1))]))
        .collect();
    assert_eq!(r["cartoes"], json!(vistas));
}

#[test]
fn conta_bancaria() {
    let mut s = cofre();
    s.alterar(|c| salvar_conta_bancaria(c, &banco("Banco Exemplo", 10_000), "2026-12-01"))
        .unwrap();
    assert!(s.alterar(|c| salvar_conta_bancaria(c, &banco("  ", 1), HOJE)).is_err());
    let k = ver(&s, contas_bancarias).remove(0);
    assert_eq!(k.data.as_deref(), Some("2026-12-01"));
    // Mudar só o nome não faz o saldo parecer novo.
    let n = ContaBancaria {
        apelido: Some("Principal".into()),
        ..k.clone()
    };
    s.alterar(|c| salvar_conta_bancaria(c, &n, HOJE)).unwrap();
    assert_eq!(ver(&s, contas_bancarias)[0], n);
    let n = ContaBancaria { saldo: -5_000, ..n };
    s.alterar(|c| salvar_conta_bancaria(c, &n, HOJE)).unwrap();
    assert_eq!(ver(&s, contas_bancarias)[0].data.as_deref(), Some(HOJE));

    // Conta fixa que sai do banco, e um extrato como o que o app atual importa.
    let luz = Conta {
        mes: ATUAL.into(),
        descricao: "Luz".into(),
        valor: 9_000,
        banco: Some(k.id.clone()),
        ..Default::default()
    };
    s.alterar(|c| criar_conta(c, &luz)).unwrap();
    let da_vez = |s: &Sessao, mes: &str| ver(s, |c| fechamento(c, mes, ATUAL)).contas.remove(0);
    assert_eq!(da_vez(&s, "2027-01").banco, luz.banco);
    let id = k.id.clone();
    s.alterar(|c| {
        for (n, dia, valor) in [(1, "05", 20_000), (2, "09", -3_000), (3, "07", -500)] {
            c.execute(
                "INSERT INTO account_transactions (id, account_id, mes_ref, data, descricao, valor, dedup_key, suspeito, created_at) VALUES (?1, ?2, '2026-12', ?3, 'Inventado', ?4, ?1, ?5, '')",
                (n.to_string(), &id, format!("2026-12-{dia}"), valor, n == 3),
            )?;
        }
        c.execute("INSERT INTO account_statements (id, account_id, mes_ref, completo) VALUES ('1', ?1, '2026-12', 1)", [&id])?;
        Ok(())
    })
    .unwrap();
    let e = ver(&s, |c| extrato(c, &k.id, ATUAL));
    assert_eq!((e.entradas(), e.saidas(), e.completo), (20_000, 3_500, true));
    assert_eq!(e.movimentos.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["2", "3", "1"]);
    assert!(e.movimentos[1].conferir);
    assert_eq!(ver(&s, |c| extrato(c, &k.id, "2026-11")), Extrato::default());
    s.alterar(|c| excluir_movimento(c, "2")).unwrap();
    assert_eq!(ver(&s, |c| extrato(c, &k.id, ATUAL)).saidas(), 500);

    // Excluir leva o extrato, mas a conta de luz continua.
    s.alterar(|c| excluir_conta_bancaria(c, &k.id)).unwrap();
    s.banco().conferir().unwrap();
    assert!(ver(&s, contas_bancarias).is_empty() && da_vez(&s, ATUAL).banco.is_none());
    assert_eq!(s.banco().total("account_transactions").unwrap(), 0);
}

#[test]
fn metas_e_partes() {
    let mut s = cofre();
    let cdb = investir(&mut s, "CDB", 100_000, Some(120_000));
    let viagem = meta("Viagem", 200_000, "2027-03-10", vec![parte(&cdb, 70)]);
    s.alterar(|c| salvar_meta(c, &viagem)).unwrap();
    let m = ver(&s, metas).remove(0);
    assert_eq!((m.alcancado(), m.falta()), (84_000, 116_000));
    // Dezembro, janeiro e fevereiro.
    assert_eq!(m.por_mes(ATUAL), Some(38_667));
    assert_eq!((m.por_mes("2027-03"), m.por_mes("2027-04")), (Some(116_000), None));
    let i = ver(&s, investimentos).remove(0);
    assert_eq!((i.livre, i.metas.as_slice()), (30, ["Viagem".to_string()].as_slice()));

    // Editar a própria meta não disputa com ela mesma.
    let n = Meta {
        partes: vec![parte(&cdb, 100)],
        ..m.clone()
    };
    s.alterar(|c| salvar_meta(c, &n)).unwrap();
    let outra = meta("Curso", 50_000, "2027-06-01", vec![parte(&cdb, 1)]);
    assert_eq!(
        s.alterar(|c| salvar_meta(c, &outra)).unwrap_err().to_string(),
        "CDB já está todo em outras metas."
    );

    // Concluída libera o investimento; reabrir volta a conferir.
    let feita = Meta {
        concluida: true,
        ..n.clone()
    };
    s.alterar(|c| salvar_meta(c, &feita)).unwrap();
    assert_eq!(ver(&s, investimentos)[0].livre, 100);
    s.alterar(|c| salvar_meta(c, &outra)).unwrap();
    let l = ver(&s, metas);
    assert_eq!(l.iter().map(|m| m.descricao.as_str()).collect::<Vec<_>>(), ["Curso", "Viagem"]);
    assert_eq!(l[1].por_mes(ATUAL), None);
    assert!(s.alterar(|c| salvar_meta(c, &n)).is_err());
    assert!(ver(&s, metas)[1].concluida, "a recusa não muda nada");

    // Excluir o investimento tira das metas.
    s.alterar(|c| excluir_investimento(c, &cdb.investimento)).unwrap();
    s.banco().conferir().unwrap();
    assert!(ver(&s, metas).iter().all(|m| m.partes.is_empty()));
    s.alterar(|c| excluir_meta(c, &n.id)).unwrap();
    assert_eq!(ver(&s, metas).len(), 1);
}

#[test]
fn reserva_de_emergencia() {
    let mut s = cofre();
    assert_eq!(ver(&s, |c| reserva(c, ATUAL)), Reserva::default());
    let conta = |mes: &str, valor| Avulso {
        mes: mes.into(),
        onde: "Mercado".into(),
        valor,
        pago: true,
        ..Default::default()
    };
    // Sem histórico, vale o que já está comprometido.
    s.alterar(|c| salvar_avulso(c, &conta("2027-01", 50_000))).unwrap();
    let r = ver(&s, |c| reserva(c, ATUAL));
    assert_eq!((r.gasto, r.do_historico), (50_000, false));
    // Outubro sem nada não puxa a média para baixo.
    s.alterar(|c| salvar_avulso(c, &conta("2026-11", 100_000))).unwrap();
    s.alterar(|c| salvar_avulso(c, &conta("2026-09", 80_000))).unwrap();
    s.alterar(|c| salvar_conta_bancaria(c, &banco("Banco", 200_000), HOJE)).unwrap();
    let cdb = investir(&mut s, "CDB", 100_000, None);
    s.alterar(|c| salvar_meta(c, &meta("Viagem", 100_000, "2027-06-01", vec![parte(&cdb, 75)])))
        .unwrap();
    let r = ver(&s, |c| reserva(c, ATUAL));
    assert_eq!((r.gasto, r.guardado, r.do_historico), (90_000, 225_000, true));
    assert_eq!((r.decimos(), r.falta(MINIMO), r.falta(RECOMENDADO)), (25, 45_000, 315_000));
}

#[test]
fn posso_comprar() {
    let mut s = cofre();
    let azul = s.alterar(|c| salvar_cartao(c, &cartao("Azul", Some(300_000), 25, 5))).unwrap();
    s.alterar(|c| lancar(c, &compra(&azul, 50_000, "2026-12", 4, false))).unwrap();
    s.alterar(|c| lancar(c, &compra(&azul, 4_000, "2026-12", 1, true))).unwrap();
    let ver_opcao = |s: &Sessao, hoje: &str| ver(s, |c| opcoes(c, hoje)).remove(0);
    // As quatro parcelas ocupam o limite; da assinatura, só este mês e o próximo.
    let o = ver_opcao(&s, HOJE);
    assert_eq!(o.livre, Some(300_000 - 200_000 - 8_000));
    assert_eq!((o.cabe(92_000), o.cabe(92_001)), (Some(true), Some(false)));
    assert_eq!(
        (o.fatura.as_str(), o.dias, o.esperar.as_deref()),
        ("2027-01", Some(16), Some("2026-12-26"))
    );
    let o = ver_opcao(&s, "2026-12-26");
    assert_eq!((o.fatura.as_str(), o.esperar), ("2027-02", None));
    // Fatura paga devolve o limite.
    let f = ver(&s, |c| fechamento(c, ATUAL, ATUAL)).faturas.remove(0);
    s.alterar(|c| pagar_fatura(c, &f, true)).unwrap();
    assert_eq!(ver_opcao(&s, HOJE).livre, Some(300_000 - 150_000 - 4_000));
    // Fechamento no fim do mês: a fatura seguinte começa no dia 1º.
    let roxo = s.alterar(|c| salvar_cartao(c, &cartao("Roxo", None, 31, 10))).unwrap();
    let l = ver(&s, |c| opcoes(c, HOJE));
    let o = l.iter().find(|o| o.cartao == roxo).unwrap();
    assert_eq!((o.livre, o.cabe(1), o.esperar.as_deref()), (None, None, Some("2027-01-01")));

    // Sem receita não há resposta.
    assert!(!ver(&s, |c| projecao(c, ATUAL)).tem_receita());
    let salario = Receita {
        mes: ATUAL.into(),
        descricao: "Salário".into(),
        valor: 100_000,
        fim: Some("2027-04".into()),
        ..Default::default()
    };
    s.alterar(|c| criar_receita(c, &salario, true, ATUAL)).unwrap();
    let p = ver(&s, |c| projecao(c, ATUAL));
    // Depois de abril vale a média.
    assert!(p.estimada && p.meses.iter().all(|m| m.receita_prevista == 100_000));
    // Janeiro a março têm 54 mil comprometidos; à vista, 90 mil não cabem.
    let (m, sobra) = p.pior("2027-01", 90_000, 1).unwrap();
    assert_eq!((m.mes.as_str(), sobra), ("2027-01", -44_000));
    assert_eq!(p.vezes_que_cabem("2027-01", 90_000, 24), Some(2));
    assert_eq!(
        p.com_compra("2027-01", 100_001, 3).iter().map(|x| x.1).collect::<Vec<_>>(),
        [12_665, 12_667, 12_667]
    );
    assert_eq!(p.com_compra("2027-01", 48_000, MAIOR_PARCELAMENTO).len(), 48);
    assert_eq!(p.vezes_que_cabem("2027-01", 100_000_000, 48), None);
    // Fechado no dia 26, a última parcela ainda está na projeção.
    assert_eq!(p.com_compra("2027-02", 48_000, MAIOR_PARCELAMENTO).len(), 48);
    assert_eq!(p.juntar(130_000), Some(("2026-12", "2027-02")));
    assert_eq!(p.juntar(100_000_000), None);
}
