use cofre::{fechamento::*, lancamentos::*, planejamento::*, Sessao};
use nucleo::mes::somar;

const ATUAL: &str = "2026-12";

fn cofre() -> (Sessao, String) {
    let (mut s, _) = Sessao::criar("Teste", &format!("a!{}", cofre::novo_id().unwrap())).unwrap();
    let azul = Cartao {
        nome: "Cartão Azul".into(),
        ..Default::default()
    };
    let id = s.alterar(|c| salvar_cartao(c, &azul)).unwrap();
    (s, id)
}

fn compra(cartao: &str, onde: &str, fatura: &str, valor: i64) -> Compra {
    Compra {
        cartao: cartao.into(),
        onde: onde.into(),
        fatura: fatura.into(),
        valor,
        demais: valor,
        inicio: 1,
        total: 1,
        ..Default::default()
    }
}

fn categoria(s: &Sessao, nome: &str) -> Option<String> {
    categorias(s.banco().conexao()).unwrap().into_iter().find(|k| k.1 == nome).map(|k| k.0)
}

fn conta(descricao: &str, mes: &str, valor: i64, anual: bool) -> Conta {
    Conta {
        mes: mes.into(),
        descricao: descricao.into(),
        valor,
        anual,
        dia: Some(31),
        ..Default::default()
    }
}

fn do_mes(s: &Sessao, mes: &str) -> Vec<Conta> {
    fechamento(s.banco().conexao(), mes, ATUAL).unwrap().contas
}
fn ver(s: &Sessao) -> Fixos {
    fixos(s.banco().conexao(), ATUAL).unwrap()
}

#[test]
fn conta_anual() {
    let (mut s, _) = cofre();
    s.alterar(|c| criar_conta(c, &conta("IPVA", "2027-02", 120_000, true))).unwrap();
    s.alterar(|c| criar_conta(c, &conta("Aluguel", "2026-01", 100_000, false))).unwrap();
    // Cai só em fevereiro, todo ano, no gráfico e no fechamento.
    for i in 0..30 {
        let mes = somar(ATUAL, i);
        let tem = do_mes(&s, &mes).iter().any(|k| k.descricao == "IPVA");
        assert_eq!(tem, mes.ends_with("-02"), "{mes}");
        assert_eq!(s.banco().mes(&mes).unwrap().recorrentes, 100_000 + if tem { 120_000 } else { 0 }, "{mes}");
    }
    let f = ver(&s);
    assert_eq!((f.mensais.len(), f.anuais.len(), f.anuais[0].mes.as_str()), (1, 1, "2027-02"));
    assert_eq!(f.anuais[0].vencimento.as_deref(), Some("2027-02-28"));
    assert_eq!((f.reserva(), f.por_mes()), (10_000, 110_000));

    // Paga a deste ano: a próxima é a do ano seguinte. Reajuste vale dali em diante e não muda a paga.
    let k = f.anuais[0].clone();
    s.alterar(|c| pagar_conta(c, &k, true)).unwrap();
    let k = ver(&s).anuais.remove(0);
    assert_eq!(k.mes, "2028-02");
    let n = Conta { valor: 130_000, ..k.clone() };
    s.alterar(|c| editar_conta(c, &k, &n, Alcance::Seguintes)).unwrap();
    let valor = |mes: &str| do_mes(&s, mes).iter().find(|k| k.descricao == "IPVA").map(|k| k.valor);
    assert_eq!(
        (valor("2027-02"), valor("2028-02"), valor("2029-02")),
        (Some(120_000), Some(130_000), Some(130_000))
    );
    assert_eq!(valor("2027-12"), None, "mudar a série não cria a conta em outros meses");

    // Encerrar e recomeçar mantém o mês do ano.
    s.alterar(|c| encerrar_conta(c, &k)).unwrap();
    assert!(ver(&s).anuais.is_empty() && do_mes(&s, "2027-02").len() == 2 && do_mes(&s, "2028-02").len() == 1);
    let serie = encerradas(s.banco().conexao()).unwrap()[0].0.clone();
    s.alterar(|c| recomecar_conta(c, &serie, "2027-05")).unwrap();
    assert_eq!(ver(&s).anuais[0].mes, "2028-02");
}

#[test]
fn assinaturas_pelo_preco_de_agora() {
    let (mut s, azul) = cofre();
    let assina = |s: &mut Sessao, onde: &str, desde: &str, valor| {
        let n = Compra {
            recorrente: true,
            ..compra(&azul, onde, desde, valor)
        };
        s.alterar(|c| lancar(c, &n)).unwrap();
    };
    let linha = |s: &Sessao, onde: &str, mes: &str| gastos(s.banco().conexao(), mes).unwrap().into_iter().find(|g| g.onde == onde).unwrap();
    assina(&mut s, "Streaming", "2026-06", 3_990);
    assina(&mut s, "Academia", "2026-10", 9_000);
    assina(&mut s, "Revista", "2026-08", 2_000);
    assina(&mut s, "Jornal", "2025-06", 1_500);
    // Streaming ficou mais caro em novembro e vai mudar de novo em março.
    for (mes, valor) in [("2026-11", 4_990), ("2027-03", 5_490)] {
        let g = linha(&s, "Streaming", mes);
        let n = Compra {
            recorrente: true,
            ..compra(&azul, "Streaming", mes, valor)
        };
        s.alterar(|c| editar(c, &g.id, &n, Alcance::Seguintes)).unwrap();
    }
    // Revista cancelada depois deste mês; Jornal acabou no ano passado.
    let g = linha(&s, "Revista", "2027-01");
    s.alterar(|c| excluir(c, &g.id, Alcance::Seguintes)).unwrap();

    let f = ver(&s);
    let l: Vec<_> = f.assinaturas.iter().map(|a| (a.gasto.onde.as_str(), a.gasto.valor, a.segue)).collect();
    assert_eq!(l, [("Academia", 9_000, true), ("Streaming", 4_990, true), ("Revista", 2_000, false)]);
    assert_eq!(f.assinaturas[1].depois, Some(("2027-03".into(), 5_490)));
    assert_eq!((f.total_assinaturas(), f.assinaturas[1].ate.as_str()), (13_990, "2027-05"));

    // Depois de 12 faturas ela acabaria; renovar continua com o último preço, sem repetir mês.
    let g = f.assinaturas[1].gasto.clone();
    s.alterar(|c| renovar_assinatura(c, &g)).unwrap();
    assert_eq!(ver(&s).assinaturas[1].ate, "2028-05");
    assert_eq!(linha(&s, "Streaming", "2028-05").valor, 5_490);
    let meses: Vec<_> = (0..18)
        .map(|i| {
            gastos(s.banco().conexao(), &somar(ATUAL, i))
                .unwrap()
                .iter()
                .filter(|g| g.onde == "Streaming")
                .count()
        })
        .collect();
    assert_eq!(meses, [1; 18]);
}

#[test]
fn cobrancas_que_parecem_assinatura() {
    let (mut s, azul) = cofre();
    let mut cobrar = |onde: &str, valores: &[(i32, i64)]| {
        for (i, v) in valores {
            s.alterar(|c| lancar(c, &compra(&azul, onde, &somar(ATUAL, *i), *v))).unwrap();
        }
    };
    cobrar("Nuvem", &[(-3, 990), (-2, 990), (-1, 1_290)]);
    cobrar("Mercado", &[(-2, 10_000), (-1, 25_000), (0, 18_000)]);
    cobrar("Padaria", &[(-2, 500), (-1, 500), (-1, 500), (0, 500)]);
    cobrar("Cancelada", &[(-5, 700), (-4, 700), (-3, 700)]);
    cobrar("Salteada", &[(-4, 700), (-2, 700), (0, 700)]);
    let f = ver(&s);
    let l: Vec<_> = f.parecem.iter().map(|g| (g.onde.as_str(), g.valor)).collect();
    assert_eq!(l, [("Nuvem", 1_290)]);
    assert_eq!(f.por_mes(), 0, "só entra na conta o que a pessoa confirmou");
}

#[test]
fn orcamento_por_categoria() {
    let (mut s, azul) = cofre();
    let (mercado, casa, lazer) = (categoria(&s, "Mercado"), categoria(&s, "Casa"), categoria(&s, "Lazer"));
    let com = |n: Compra, k: &Option<String>| Compra { categoria: k.clone(), ..n };
    s.alterar(|c| {
        lancar(c, &com(compra(&azul, "Feira", ATUAL, 30_000), &mercado))?;
        lancar(c, &com(compra(&azul, "Estorno Feira", ATUAL, -5_000), &mercado))?;
        lancar(c, &com(compra(&azul, "Feira", "2026-11", 20_000), &mercado))?;
        lancar(c, &com(compra(&azul, "Feira", "2026-10", 40_000), &mercado))?;
        lancar(c, &compra(&azul, "Sem nome conhecido", ATUAL, 700))?;
        let aluguel = Conta {
            categoria: casa.clone(),
            ..conta("Aluguel", ATUAL, 100_000, false)
        };
        criar_conta(c, &aluguel)?;
        let pix = Avulso {
            mes: ATUAL.into(),
            onde: "Pix da quitanda".into(),
            valor: 2_500,
            categoria: mercado.clone(),
            ..Default::default()
        };
        salvar_avulso(c, &pix)
    })
    .unwrap();
    let limite = |s: &mut Sessao, id: &Option<String>, nome: &str, limite| {
        let k = Categoria {
            id: id.clone().unwrap_or_default(),
            nome: nome.into(),
            limite,
            ..Default::default()
        };
        s.alterar(|c| salvar_categoria(c, &k))
    };
    limite(&mut s, &casa, "Casa", Some(200_000)).unwrap();
    limite(&mut s, &mercado, "Mercado", Some(27_000)).unwrap();
    let o = orcamento(s.banco().conexao(), ATUAL).unwrap();
    let l: Vec<_> = o.com_limite().map(|k| (k.nome.as_str(), k.gasto, k.uso(), k.passou())).collect();
    assert_eq!(l, [("Mercado", 27_500, 101, true), ("Casa", 100_000, 50, false)]);
    assert_eq!(
        (o.categorias[0].media, o.sem_categoria),
        (30_000, 700),
        "a média usa só os 2 meses com gastos"
    );
    // O mês seguinte já conta o aluguel previsto.
    let o = orcamento(s.banco().conexao(), "2027-01").unwrap();
    assert_eq!(o.com_limite().map(|k| k.gasto).collect::<Vec<_>>(), [100_000, 0]);

    // Criar, repetir, renomear, tirar o limite e excluir.
    assert!(limite(&mut s, &None, " mercado ", None).is_err() && limite(&mut s, &None, "!!", None).is_err());
    limite(&mut s, &None, "Pets", None).unwrap();
    let pets = categoria(&s, "Pets");
    limite(&mut s, &pets, "Animais", Some(1)).unwrap();
    limite(&mut s, &pets, "Animais", None).unwrap();
    assert!(orcamento(s.banco().conexao(), ATUAL).unwrap().com_limite().count() == 2);
    s.alterar(|c| excluir_categoria(c, pets.as_ref().unwrap())).unwrap();
    assert_eq!(categoria(&s, "Animais"), None);
    assert!(s.alterar(|c| excluir_categoria(c, casa.as_ref().unwrap())).is_err());
    assert!(s.alterar(|c| excluir_categoria(c, mercado.as_ref().unwrap())).is_err());

    // Trocar a categoria de um Pix ensina a regra; excluir o gasto não deixa sobra.
    let mut pix = avulsos(s.banco().conexao(), ATUAL).unwrap().remove(0);
    assert_eq!(pix.categoria, mercado);
    pix.categoria = lazer.clone();
    s.alterar(|c| salvar_avulso(c, &pix)).unwrap();
    s.alterar(|c| {
        let outro = Avulso {
            id: String::new(),
            categoria: None,
            ..pix.clone()
        };
        salvar_avulso(c, &outro)
    })
    .unwrap();
    for a in avulsos(s.banco().conexao(), ATUAL).unwrap() {
        assert_eq!(a.categoria, lazer);
        s.alterar(|c| excluir_avulso(c, &a.id)).unwrap();
    }
    assert!(!categoria_em_uso(s.banco().conexao(), lazer.as_ref().unwrap()).unwrap());

    // A categoria da conta vale para a série inteira.
    let k = do_mes(&s, ATUAL).remove(0);
    let n = Conta {
        categoria: lazer.clone(),
        ..k.clone()
    };
    s.alterar(|c| editar_conta(c, &k, &n, Alcance::SoEste)).unwrap();
    assert_eq!(do_mes(&s, "2027-06")[0].categoria, lazer);
}
