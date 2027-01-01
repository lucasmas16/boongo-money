use cofre::{busca::*, fechamento::*, lancamentos::*, Sessao};

const ATUAL: &str = "2026-12";

/// Cartão Azul com mercado, compra em 3x e assinatura; Cartão Verde com um estorno; contas, Pix e salário.
fn cofre() -> (Sessao, Vec<String>) {
    let (mut s, _) = Sessao::criar("Teste", &format!("a!{}", cofre::novo_id().unwrap())).unwrap();
    let ids = s
        .alterar(|c| {
            let ids = ["Cartão Azul", "Cartão Verde"]
                .map(|nome| {
                    salvar_cartao(
                        c,
                        &Cartao {
                            nome: nome.into(),
                            ..Default::default()
                        },
                    )
                })
                .into_iter()
                .collect::<Result<Vec<_>, _>>()?;
            let casa = categorias(c)?.into_iter().find(|k| k.1 == "Casa").map(|k| k.0);
            let compra = |i: usize, onde: &str, fatura: &str, valor| Compra {
                cartao: ids[i].clone(),
                onde: onde.into(),
                fatura: fatura.into(),
                data: Some("2026-11-20".into()),
                valor,
                demais: valor,
                inicio: 1,
                total: 1,
                ..Default::default()
            };
            lancar(c, &compra(0, "Açougue São João", "2025-11", 8_000))?;
            lancar(
                c,
                &Compra {
                    descricao: Some("cadeira do escritório".into()),
                    categoria: casa,
                    total: 3,
                    ..compra(0, "Loja Fictícia", ATUAL, 10_000)
                },
            )?;
            lancar(
                c,
                &Compra {
                    recorrente: true,
                    ..compra(0, "Streaming", "2026-10", 3_990)
                },
            )?;
            lancar(c, &compra(1, "Estorno Loja", "2027-01", -2_500))?;
            let conta = Conta {
                mes: "2026-11".into(),
                descricao: "Aluguel".into(),
                valor: 165_000,
                dia: Some(10),
                ..Default::default()
            };
            criar_conta(c, &conta)?;
            salvar_avulso(
                c,
                &Avulso {
                    mes: ATUAL.into(),
                    onde: "Pix Loja".into(),
                    valor: 3_990,
                    ..Default::default()
                },
            )?;
            let salario = Receita {
                mes: ATUAL.into(),
                descricao: "Salário".into(),
                valor: 620_000,
                ..Default::default()
            };
            criar_receita(c, &salario, true, ATUAL)?;
            Ok(ids)
        })
        .unwrap();
    (s, ids)
}

fn achar(s: &Sessao, f: Filtro) -> Achados {
    let r = registros(s.banco().conexao(), ATUAL).unwrap();
    buscar(&r, &f, ATUAL)
}
fn por(texto: &str) -> Filtro {
    Filtro {
        texto: texto.into(),
        ..Default::default()
    }
}
fn nomes(a: &Achados) -> Vec<(&str, usize, i64)> {
    a.grupos.iter().map(|g| (g.itens[0].nome(), g.itens.len(), g.total)).collect()
}

#[test]
fn acha_por_nome_descricao_e_valor() {
    let (s, _) = cofre();
    assert_eq!(nomes(&achar(&s, por("  sao JOAO acougue"))), [("Açougue São João", 1, 8_000)]);
    assert_eq!(nomes(&achar(&s, por("escritorio"))), [("Loja Fictícia", 3, 30_000)]);
    let a = achar(&s, por("loja"));
    assert_eq!(
        nomes(&a),
        [("Estorno Loja", 1, -2_500), ("Loja Fictícia", 3, 30_000), ("Pix Loja", 1, 3_990)]
    );
    assert_eq!((a.quantos, a.gastos.ate_agora, a.gastos.depois), (5, 13_990, 17_500));
    // Valor, com ou sem R$, e estorno pelo número que aparece na tela.
    assert_eq!(nomes(&achar(&s, por("39,90"))), [("Streaming", 12, 47_880), ("Pix Loja", 1, 3_990)]);
    assert_eq!(nomes(&achar(&s, por("R$ 25,00"))), [("Estorno Loja", 1, -2_500)]);
    assert_eq!(nomes(&achar(&s, por("1.650")))[0].0, "Aluguel");
    assert!(achar(&s, por("inexistente")).grupos.is_empty());
    assert!(achar(&s, por("??")).grupos.is_empty());
    assert!(por("  ").vazio() && !por("a").vazio());
}

#[test]
fn filtra_por_cartao_categoria_e_periodo() {
    let (s, ids) = cofre();
    let onde = |onde| Filtro { onde, ..Default::default() };
    assert_eq!(nomes(&achar(&s, onde(Onde::Cartao(ids[1].clone())))), [("Estorno Loja", 1, -2_500)]);
    let fora = achar(&s, onde(Onde::ForaDoCartao));
    // De novembro até 12 meses contando o atual.
    assert_eq!(nomes(&fora), [("Aluguel", 13, 165_000 * 13), ("Pix Loja", 1, 3_990)]);
    let r = achar(&s, onde(Onde::Receitas));
    assert_eq!((r.receitas.ate_agora, r.receitas.depois), (620_000, 620_000 * 11));
    assert_eq!(r.gastos, Soma::default());

    let casa = categorias(s.banco().conexao()).unwrap().into_iter().find(|k| k.1 == "Casa").unwrap().0;
    let de = |categoria| Filtro {
        categoria,
        ..Default::default()
    };
    assert_eq!(nomes(&achar(&s, de(Categoria::Uma(casa)))), [("Loja Fictícia", 3, 30_000)]);
    let sem = achar(&s, de(Categoria::Nenhuma));
    assert_eq!(sem.grupos.len(), 5, "receita não tem categoria: {:?}", nomes(&sem));

    let f = Filtro {
        de: Some("2026-11".into()),
        ate: Some(ATUAL.into()),
        onde: Onde::Cartao(ids[0].clone()),
        ..Default::default()
    };
    assert_eq!(nomes(&achar(&s, f)), [("Loja Fictícia", 1, 10_000), ("Streaming", 2, 7_980)]);
}

/// A soma da busca em um mês é a mesma do Fechamento, inclusive depois de tirar uma conta do mês.
#[test]
fn soma_igual_ao_fechamento() {
    let (mut s, _) = cofre();
    let k = fechamento(s.banco().conexao(), "2027-01", ATUAL).unwrap().contas.remove(0);
    s.alterar(|c| tirar_conta(c, &k, true)).unwrap();
    for i in -2..12 {
        let mes = nucleo::mes::somar(ATUAL, i);
        let f = fechamento(s.banco().conexao(), &mes, ATUAL).unwrap();
        let a = achar(
            &s,
            Filtro {
                de: Some(mes.clone()),
                ate: Some(mes.clone()),
                ..Default::default()
            },
        );
        assert_eq!(
            (a.gastos.ate_agora + a.gastos.depois, a.receitas.ate_agora + a.receitas.depois),
            (f.total_faturas() + f.total_contas(), f.receita()),
            "{mes}"
        );
    }
}
