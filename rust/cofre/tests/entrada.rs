use cofre::{entrada::*, lancamentos::*, Sessao};
use rusqlite::Connection;

const DIA: &str = "2026-12-24";

fn segredo() -> String {
    format!("a!{}", cofre::novo_id().unwrap())
}

fn cartao(nome: &str, emissor: &str, final_: Option<&str>) -> Cartao {
    Cartao {
        nome: nome.into(),
        emissor: Some(emissor.into()),
        final_: final_.map(String::from),
        fechamento: Some(3),
        vencimento: Some(10),
        ..Default::default()
    }
}

fn aberto(sql: &Sessao) -> &Connection {
    sql.banco().conexao()
}

/// Um item como a ponte monta, já decifrado.
fn item(json: serde_json::Value, corpo: &[u8]) -> Vec<u8> {
    let j = json.to_string();
    [&(j.len() as u32).to_le_bytes()[..], j.as_bytes(), corpo].concat()
}

fn gasto(json: serde_json::Value) -> Dados {
    let r = ler(&item(serde_json::json!({ "v": 1, "recebido": DIA, "gasto": json }), b"")).unwrap();
    match r.conteudo {
        Conteudo::Gasto(d) => d,
        c => panic!("{c:?}"),
    }
}

#[test]
fn le_o_que_a_ponte_manda_e_recusa_o_resto() {
    let r = ler(&item(
        serde_json::json!({ "v": 1, "recebido": DIA, "texto": " mercado\n hoje ", "novidade": 1,
            "gasto": { "onde": "  Mercado   Exemplo ", "valor": 15990, "forma": "credito", "data": "2026-13-40", "cartao_final": "12a4", "parcelas": 0 } }),
        b"",
    ))
    .unwrap();
    assert_eq!((r.dia.as_str(), r.texto.as_deref()), (DIA, Some("mercado hoje")));
    let Conteudo::Gasto(d) = r.conteudo else { panic!() };
    // O que não faz sentido é tratado como se não tivesse vindo.
    assert_eq!(
        (d.onde.as_str(), d.valor, d.data, d.cartao_final, d.parcelas),
        ("Mercado Exemplo", 15990, None, None, None)
    );

    let r = ler(&item(serde_json::json!({ "v": 1, "recebido": DIA, "arquivo": "fatura.pdf" }), b"%PDF-")).unwrap();
    assert_eq!(r.conteudo, Conteudo::Arquivo("fatura.pdf".into(), std::rc::Rc::new(b"%PDF-".to_vec())));

    let ruim = |j, c: &[u8]| ler(&item(j, c)).unwrap_err().to_string();
    assert!(ruim(serde_json::json!({ "v": 2, "recebido": DIA }), b"").contains("versão mais nova"));
    for j in [
        serde_json::json!({ "v": 1, "recebido": DIA }),
        serde_json::json!({ "v": 1, "recebido": "ontem", "gasto": { "valor": 1 } }),
        serde_json::json!({ "v": 1, "recebido": DIA, "gasto": { "valor": 0 } }),
        serde_json::json!({ "v": 1, "recebido": DIA, "gasto": { "valor": -5 } }),
        serde_json::json!({ "v": 1, "recebido": DIA, "gasto": { "valor": 9_000_000_000_000_i64 } }),
        serde_json::json!({ "v": 1, "recebido": DIA, "gasto": { "valor": 1.5 } }),
        serde_json::json!({ "v": 1, "recebido": DIA, "arquivo": "vazio.pdf" }),
    ] {
        assert!(ruim(j, b"").contains("não entendeu"));
    }
    for b in [&b""[..], b"\x01", b"\xff\xff\xff\xff{}", b"\x02\0\0\0{"] {
        assert!(ler(b).is_err());
    }
}

#[test]
fn propoe_o_cartao_certo_e_so_lanca_com_certeza() {
    let (mut s, _) = Sessao::criar("Teste", &segredo()).unwrap();
    let g = |j| gasto(j);
    let base = serde_json::json!({ "onde": "Mercado Exemplo", "valor": 10000, "forma": "credito", "data": "2026-12-20" });
    let com = |k: &str, v: serde_json::Value| {
        let mut j = base.clone();
        j[k] = v;
        g(j)
    };
    let falta = |s: &Sessao, d: &Dados| propor(aberto(s), d, DIA).unwrap().falta;
    assert_eq!(falta(&s, &g(base.clone())), Some("Falta cadastrar o cartão."));

    let ids = s
        .alterar(|c| {
            Ok([
                salvar_cartao(c, &cartao("Roxo", "nubank", Some("1234")))?,
                salvar_cartao(c, &cartao("Laranja", "itau", Some("5678")))?,
                salvar_cartao(c, &cartao("Pão de Mel", "mercadopago", None))?,
            ])
        })
        .unwrap();

    // Pelo final, parcelado, na fatura certa.
    let mut d = com("cartao_final", "1234".into());
    d.parcelas = Some(3);
    let p = propor(aberto(&s), &d, DIA).unwrap();
    assert_eq!(
        (p.falta, p.compra.cartao.as_str(), p.compra.fatura.as_str()),
        (None, ids[0].as_str(), "2027-01")
    );
    assert_eq!((p.compra.valor, p.compra.demais, p.compra.total), (3334, 3333, 3));
    assert_eq!(p.resumo.replace('\u{a0}', " "), "Roxo · 3x de R$ 33,33 · fatura de janeiro de 2027");

    // Sem certeza, a pessoa escolhe.
    assert_eq!(falta(&s, &g(base.clone())), Some("Falta escolher o cartão."));
    assert_eq!(falta(&s, &com("cartao_final", "9999".into())), Some("Falta escolher o cartão."));
    assert_eq!(falta(&s, &com("banco", "Itaú".into())), None);
    assert_eq!(falta(&s, &com("banco", "Mercado Pago".into())), None);
    assert_eq!(falta(&s, &com("banco", "Caixa".into())), Some("Falta escolher o cartão."));
    let mut d = com("banco", "Nubank".into());
    d.cartao_final = Some("9999".into());
    assert_eq!(falta(&s, &d), Some("Falta escolher o cartão."), "outro cartão do mesmo banco");
    assert_eq!(falta(&s, &com("onde", "".into())), Some("Falta dizer onde foi."));

    // Fora do cartão
    let p = propor(aberto(&s), &com("forma", "pix".into()), DIA).unwrap();
    assert_eq!((p.falta, p.resumo.as_str(), p.avulso.unwrap().mes.as_str()), (None, "Pix", "2026-12"));
    assert_eq!(falta(&s, &com("forma", "".into())), Some("Falta dizer como foi pago."));
    // Sem data no comprovante, vale o dia da mensagem.
    let p = propor(
        aberto(&s),
        &g(serde_json::json!({ "onde": "Feira", "valor": 500, "forma": "dinheiro" })),
        DIA,
    )
    .unwrap();
    assert_eq!(p.avulso.unwrap().data.as_deref(), Some(DIA));
    // Categoria pelo nome, sem ligar para acento.
    let casa = categorias(aberto(&s)).unwrap().into_iter().find(|k| k.1 == "Alimentação").unwrap().0;
    let p = propor(aberto(&s), &com("categoria", "alimentacao".into()), DIA).unwrap();
    assert_eq!(p.compra.categoria, Some(casa));
}

#[test]
fn lancar_marca_o_item_e_desfazer_devolve_os_dois() {
    let (mut s, _) = Sessao::criar("Teste", &segredo()).unwrap();
    s.alterar(|c| salvar_cartao(c, &cartao("Roxo", "nubank", Some("1234")))).unwrap();
    let d = gasto(
        serde_json::json!({ "onde": "Mercado Exemplo", "valor": 10000, "forma": "credito", "data": "2026-12-20", "cartao_final": "1234", "parcelas": 2 }),
    );
    let p = propor(aberto(&s), &d, DIA).unwrap();
    assert_eq!(p.parecido, None);
    s.alterar_com_volta(|c| aceitar(c, "item-1", &p)).unwrap();
    assert_eq!(gastos(aberto(&s), "2027-01").unwrap().len(), 1);
    let t = tratados(aberto(&s)).unwrap();
    assert!(t.len() == 1 && t[0].0 == "item-1" && (0..60).contains(&t[0].1), "{t:?}");

    // O mesmo gasto por outra mensagem avisa; valor ou data distantes, não.
    assert_eq!(propor(aberto(&s), &d, DIA).unwrap().parecido.as_deref(), Some("Mercado Exemplo, 20/12"));
    let mut outro = d.clone();
    outro.data = Some("2026-12-24".into());
    assert_eq!(propor(aberto(&s), &outro, DIA).unwrap().parecido, None);
    outro.data = Some("2026-12-23".into());
    outro.forma = "pix".into();
    assert_eq!(propor(aberto(&s), &outro, DIA).unwrap().parecido, None, "uma parcela não é o valor cheio");
    outro.valor = 5000;
    assert!(propor(aberto(&s), &outro, DIA).unwrap().parecido.is_some());

    assert!(s.desfazer().unwrap());
    assert!(gastos(aberto(&s), "2027-01").unwrap().is_empty() && tratados(aberto(&s)).unwrap().is_empty());

    // Uma proposta incompleta não grava nada, nem a marca.
    let mut p = p;
    p.falta = Some("Falta escolher o cartão.");
    assert!(s.alterar(|c| aceitar(c, "item-2", &p)).is_err());
    assert!(tratados(aberto(&s)).unwrap().is_empty());

    // Vários de uma vez: o que se repete fica para a pessoa decidir.
    let mut feira = d.clone();
    (feira.onde, feira.valor) = ("Feira Exemplo".into(), 4200);
    let varios = [("a", &d), ("b", &d), ("c", &feira)].map(|(id, d)| (id.to_string(), d.clone(), DIA.to_string()));
    assert_eq!(s.alterar_com_volta(|c| aceitar_varios(c, &varios)).unwrap(), 2);
    let mut feitos: Vec<_> = tratados(aberto(&s)).unwrap().into_iter().map(|t| t.0).collect();
    feitos.sort();
    assert_eq!(feitos, ["a", "c"]);
    assert!(s.desfazer().unwrap());

    // Marcas antigas saem quando outra entra.
    s.alterar(|c| {
        c.execute("INSERT INTO app_meta (key, value) VALUES ('entrada:feita:velha', '1000')", [])?;
        tratar(c, "nova")
    })
    .unwrap();
    assert_eq!(tratados(aberto(&s)).unwrap().iter().map(|t| t.0.as_str()).collect::<Vec<_>>(), ["nova"]);
}

#[test]
fn a_chave_fica_no_cofre_e_sobrevive_a_voltar_no_tempo() {
    let (mut s, _) = Sessao::criar("Teste", &segredo()).unwrap();
    let grava = |s: &mut Sessao| {
        let p = s.preparar("2026-12-24T03:00:00.000Z", "teste").unwrap();
        let b = p.bytes.clone();
        s.confirmar(p);
        b
    };
    let antes = grava(&mut s);
    assert_eq!(chaves(aberto(&s)).unwrap(), None);
    let k = Chaves {
        publica: vec![4; 65],
        privada: vec![9; 138],
    };
    s.alterar(|c| ligar(c, &k)).unwrap();
    let com_chave = grava(&mut s);
    s.voltar_para(&antes).unwrap();
    assert_eq!(chaves(aberto(&s)).unwrap(), Some(k), "a versão antiga não tinha a chave");
    s.alterar(desligar).unwrap();
    s.voltar_para(&com_chave).unwrap();
    assert_eq!(chaves(aberto(&s)).unwrap(), None, "desligada continua desligada");
}
