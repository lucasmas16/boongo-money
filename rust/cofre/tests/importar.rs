use cofre::{importar::*, lancamentos::*, patrimonio::*, planilha::Planilha, Conexao, Sessao};
use nucleo::arquivo::{
    claude::{montar, preparar, Citado, Resposta},
    ler, Extrato, Fatura, Formato, Lido, LinhaExtrato, Origem, Tipo,
};
use serde_json::{json, Value};

const HOJE: &str = "2026-12-20";

fn cofre() -> Sessao {
    Sessao::criar("Teste", &format!("a!{}", cofre::novo_id().unwrap())).unwrap().0
}
fn referencia() -> Value {
    serde_json::from_str(include_str!("referencia-importacao.json")).unwrap()
}
fn ler_doc(nome: &str, texto: &str) -> Lido {
    let formato = match nome.rsplit_once('.').unwrap().1 {
        "ofx" => Formato::Ofx,
        "csv" => Formato::Csv,
        _ => Formato::Pdf,
    };
    ler(formato, texto).unwrap()
}
fn doc(nome: &str) -> Lido {
    let r = referencia();
    let d = r["documentos"].as_array().unwrap().iter().find(|d| d["nome"] == nome).unwrap();
    ler_doc(nome, d["texto"].as_str().unwrap())
}
fn fatura(texto: &str) -> Fatura {
    match ler_doc("x.pdf", &format!("Nubank FATURA 08 JAN 2027\nTRANSAÇÕES DE 01 DEZ\n{texto}")) {
        Lido::Fatura(f) => f,
        l => panic!("{l:?}"),
    }
}
fn extrato(texto: &str) -> Extrato {
    match ler_doc("x.csv", &format!("Data Lançamento;Histórico;Descrição;Valor;Saldo\n{texto}")) {
        Lido::Extrato(e) => e,
        l => panic!("{l:?}"),
    }
}
fn cartao(s: &mut Sessao) -> String {
    let k = Cartao {
        nome: "Cartão Roxo".into(),
        emissor: Some("nubank".into()),
        ..Default::default()
    };
    s.alterar(|c| salvar_cartao(c, &k)).unwrap()
}
fn lancar_em(s: &mut Sessao, cartao: &str, onde: &str, valor: i64, data: Option<&str>, fatura: &str, total: u32, recorrente: bool) {
    let (primeira, demais) = nucleo::dinheiro::parcelas(valor * i64::from(total), total);
    let n = Compra {
        cartao: cartao.into(),
        onde: onde.into(),
        fatura: fatura.into(),
        data: data.map(String::from),
        valor: primeira,
        demais,
        inicio: 1,
        total,
        recorrente,
        ..Default::default()
    };
    s.alterar(|c| lancar(c, &n)).unwrap();
}
fn ver<T>(s: &Sessao, f: impl FnOnce(&Conexao) -> Result<T, cofre::Erro>) -> T {
    f(s.banco().conexao()).unwrap()
}
fn linhas(s: &Sessao, sql: &str) -> Value {
    use cofre::Conexao;
    fn todas(c: &Conexao, sql: &str) -> Value {
        let mut q = c.prepare(sql).unwrap();
        let n = q.column_count();
        let mut r = q.query([]).unwrap();
        let mut saida = Vec::new();
        while let Some(l) = r.next().unwrap() {
            let celula = |i| {
                l.get::<_, Option<i64>>(i)
                    .map(|v| json!(v))
                    .unwrap_or_else(|_| json!(l.get::<_, String>(i).unwrap()))
            };
            saida.push(Value::Array((0..n).map(celula).collect()));
        }
        Value::Array(saida)
    }
    todas(s.banco().conexao(), sql)
}
fn mes(s: &Sessao, mes: &str) -> Vec<(String, i64)> {
    ver(s, |c| gastos(c, mes)).into_iter().map(|g| (g.onde, g.valor)).collect()
}

#[test]
fn le_como_o_app_atual() {
    for d in referencia()["documentos"].as_array().unwrap() {
        let nome = d["nome"].as_str().unwrap();
        let mut esperado = d["lido"].clone();
        let lido = match ler_doc(nome, d["texto"].as_str().unwrap()) {
            Lido::Fatura(f) => json!({
                "banco": f.banco, "finais": f.finais, "vencimento": f.vencimento, "total": f.total, "limite": [f.limite, f.disponivel],
                "dias": [f.melhor_dia, f.fechamento],
                "linhas": f.linhas.iter().map(|l| json!([l.data, l.descricao, l.valor, l.parcela.map(|p| p.0), l.parcela.map(|p| p.1),
                    match l.tipo { Tipo::Compra => "compra", Tipo::Pagamento => "pagamento", Tipo::Encargo => "encargo", Tipo::Estorno => "estorno" },
                    l.final_])).collect::<Vec<_>>(),
            }),
            Lido::Extrato(e) => json!({
                "banco": e.banco, "periodo": [e.inicio, e.fim], "saldo": [e.saldo, e.saldo_em],
                "linhas": e.linhas.iter().map(|l| json!([l.data, l.descricao, l.valor, l.tipo, l.fitid, l.saldo, l.conferir, l.chave])).collect::<Vec<_>>(),
            }),
        };
        if nome == "conta.pdf" {
            // O app atual deixa os valores dentro da descrição; o novo tira, e a chave continua igual.
            esperado["linhas"][0][1] = "PIX RECEBIDO PESSOA EXEMPLO".into();
            esperado["linhas"][1][1] = "COMPRA DEBITO PADARIA EXEMPLO".into();
        }
        assert_eq!(lido, esperado, "{nome}");
    }
}

#[test]
fn grava_como_o_app_atual() {
    let certo = &referencia()["gravado"];
    let mut s = cofre();
    let k = cartao(&mut s);
    lancar_em(&mut s, &k, "Mercado", 18_740, Some("2026-12-02"), "2027-01", 1, false);
    lancar_em(&mut s, &k, "Notebook", 41_990, None, "2026-11", 10, false);
    lancar_em(&mut s, &k, "Presente Inventado", 9_900, Some("2026-12-19"), "2027-01", 1, false);
    let Lido::Fatura(f) = doc("nubank.pdf") else { panic!() };
    let p = ver(&s, |c| conferir_fatura(c, &f, &k, "2027-01"));
    // O total do banco mais o gasto que não veio na fatura.
    assert_eq!(p.soma(), 134_890 + 9_900);
    let feito = s.alterar(|c| importar_fatura(c, &f, &p, &k, "2027-01", "a")).unwrap();
    assert_eq!(
        feito,
        Importada {
            novas: 3,
            conferidas: 2,
            futuras: 3
        }
    );
    assert_eq!(
        linhas(
            &s,
            "SELECT invoice_mes, estabelecimento, descricao, data_compra, valor_parcela, parcela_num, parcela_total, origem,
               CASE WHEN invoice_mes = '2027-01' THEN status_conciliacao END,
               (SELECT COUNT(*) FROM card_expenses b WHERE b.grupo_parcelamento_id = a.grupo_parcelamento_id)
             FROM card_expenses a ORDER BY invoice_mes, estabelecimento"
        ),
        certo["gastos"]
    );
    assert_eq!(
        linhas(&s, "SELECT mes_ref, status, total_fatura, vencimento FROM invoices"),
        certo["faturas"]
    );
    assert_eq!(
        linhas(
            &s,
            "SELECT emissor, final, limite_total, limite_disponivel, melhor_dia_compra, dia_fechamento, dia_vencimento, dados_fatura_mes FROM cards"
        )[0],
        certo["cartao"]
    );
    assert!(s.alterar(|c| importar_fatura(c, &f, &p, &k, "2027-01", "a")).is_err());

    let conta = s
        .alterar(|c| {
            salvar_conta_bancaria(
                c,
                &ContaBancaria {
                    banco: "Inter".into(),
                    ..Default::default()
                },
                HOJE,
            )
        })
        .unwrap();
    s.alterar(|c| Ok(c.execute("UPDATE accounts SET saldo_data = NULL", [])?)).unwrap();
    for nome in ["conta.ofx", "conta-inter.csv"] {
        let Lido::Extrato(e) = doc(nome) else { panic!() };
        s.alterar(|c| importar_extrato(c, &e, &conta, nome)).unwrap();
        assert!(s.alterar(|c| importar_extrato(c, &e, &conta, nome)).is_err());
    }
    let movimentos = "SELECT mes_ref, data, descricao, valor, tipo, fitid, dedup_key, saldo_apos, suspeito, origem FROM account_transactions ORDER BY data, dedup_key";
    assert_eq!(linhas(&s, movimentos), certo["movimentos"]);
    assert_eq!(
        linhas(
            &s,
            "SELECT mes_ref, dt_start, dt_end, completo, saldo, saldo_data FROM account_statements ORDER BY mes_ref"
        ),
        certo["extratos"]
    );
    assert_eq!(linhas(&s, "SELECT saldo, saldo_data FROM accounts")[0], certo["conta"]);
    // O mesmo período em outro arquivo não duplica nada.
    let Lido::Extrato(e) = doc("conta.ofx") else { panic!() };
    assert_eq!(s.alterar(|c| importar_extrato(c, &e, &conta, "outro")).unwrap(), 0);
    assert_eq!(linhas(&s, "SELECT saldo, saldo_data FROM accounts")[0], certo["conta"]);
}

#[test]
fn planilhas_como_o_app_atual() {
    for p in referencia()["planilhas"].as_array().unwrap() {
        let (nome, certo) = (&p["nome"], &p["gravado"]);
        let mut s = cofre();
        let lida = Planilha::ler(&p["abas"].to_string()).unwrap();
        assert_eq!(lida.avisos.len(), usize::from(nome == "modelo"), "{:?}", lida.avisos);
        s.alterar(|c| lida.importar(c, b"um")).unwrap();
        for (chave, sql) in [
            ("cartoes", "SELECT nome, final, limite_total, dia_vencimento, melhor_dia_compra FROM cards ORDER BY nome"),
            ("gastos", "SELECT invoice_mes, estabelecimento, e.descricao, data_compra, valor_parcela, parcela_num, parcela_total, valor_total_compra, recorrente,
                origem, status_conciliacao, k.nome, (SELECT COUNT(*) FROM card_expenses b WHERE b.grupo_parcelamento_id = e.grupo_parcelamento_id)
                FROM card_expenses e LEFT JOIN categories k ON k.id = categoria_id ORDER BY 1, 2"),
            ("bancos", "SELECT banco, apelido, saldo, limite_cheque_especial FROM accounts"),
            ("series", "SELECT descricao, valor_previsto, dia_vencimento, recorrencia, valor_variavel, requer_confirmacao, ativo,
                (SELECT banco FROM accounts WHERE id = account_id) FROM provisioned_expenses ORDER BY descricao"),
            ("contas", "SELECT mes_ref, descricao, valor_previsto, vencimento, status, provisioned_id IS NOT NULL FROM expense_instances ORDER BY 1, 2"),
            ("receitas", "SELECT mes_ref, descricao, valor_previsto, valor_efetivo FROM incomes"),
            ("investimentos", "SELECT instituicao, tipo, indexador, valor_aportado, valor_atual, data_aporte, data_prevista_resgate FROM investments"),
        ] {
            assert_eq!(linhas(&s, sql), certo[chave], "{nome} {chave}");
        }
        // O mesmo arquivo é recusado; o mesmo conteúdo em outro arquivo não repete nada.
        assert!(s.alterar(|c| lida.importar(c, b"um")).is_err());
        let de_novo = s.alterar(|c| lida.importar(c, b"dois")).unwrap();
        assert_eq!(
            (de_novo.gastos, de_novo.contas, de_novo.receitas, de_novo.investimentos, de_novo.cartoes),
            (0, 0, 0, 0, 0)
        );
        assert!(de_novo.repetidos > 0);
        s.banco().conferir().unwrap();
    }
    assert!(Planilha::ler(r#"[["Plan1", []]]"#).is_err() && Planilha::ler("x").is_err());
}

#[test]
fn conta_da_planilha_so_se_repete_quando_continua() {
    let aba = |mes: &str, contas: &[&str]| {
        let mut l = vec![json!(["Conta", "", "Dia", "Valor"])];
        l.extend(contas.iter().map(|k| json!([k, null, 10, 100])));
        json!([mes, l])
    };
    let abas = json!([
        ["Cartão Azul", []],
        aba("2026-10", &["Aluguel", "Curso", "IPTU"]),
        aba("2026-11", &["Aluguel", "Curso"]),
        aba("2026-12", &["Aluguel", "IPTU"]),
    ]);
    let mut s = cofre();
    s.alterar(|c| Planilha::ler(&abas.to_string())?.importar(c, b"x")).unwrap();
    assert_eq!(
        linhas(&s, "SELECT descricao, mes_inicio, mes_fim FROM provisioned_expenses ORDER BY descricao"),
        json!([["Aluguel", "2026-10", null], ["Curso", "2026-10", "2026-11"]])
    );
    assert_eq!(s.banco().mes("2027-01").unwrap().recorrentes, 10_000);
}

#[test]
fn reconhece_o_que_ja_estava_lancado() {
    let mut s = cofre();
    let k = cartao(&mut s);
    lancar_em(&mut s, &k, "Táxi Modelo", 5_000, None, "2027-01", 1, false);
    lancar_em(&mut s, &k, "Streaming Fictício", 3_990, Some("2026-09-10"), "2026-10", 1, true);
    // R$ 100 em 3 vezes: 33,34 + 33,33 + 33,33. O banco costuma pôr o centavo em outra parcela.
    let n = Compra {
        cartao: k.clone(),
        onde: "Loja Fictícia".into(),
        fatura: "2027-01".into(),
        valor: 3_334,
        demais: 3_333,
        inicio: 1,
        total: 3,
        ..Default::default()
    };
    s.alterar(|c| lancar(c, &n)).unwrap();
    lancar_em(&mut s, &k, "Cinema Modelo", 6_000, Some("2026-12-01"), "2027-01", 1, false);
    let f = fatura(
        "05 DEZ PADARIA EXEMPLO R$ 50,00
06 DEZ TAXI MODELO SP R$ 50,00
10 DEZ Streaming Ficticio R$ 44,90
12 DEZ LOJA FICTICIA - Parcela 1/3 R$ 33,33
28 DEZ Cinema Modelo R$ 60,00",
    );
    let mut p = ver(&s, |c| conferir_fatura(c, &f, &k, "2027-01"));
    let visto: Vec<_> = p
        .itens
        .iter()
        .map(|i| match &i.situacao {
            Situacao::Igual(g) => format!("igual {}", g.onde),
            Situacao::Parecida(g) => format!("parecida {}", g.onde),
            outra => format!("{outra:?}"),
        })
        .collect();
    // O valor igual da padaria não toma o lugar do táxi, que tem o nome parecido.
    assert_eq!(
        visto,
        [
            "Nova",
            "igual Táxi Modelo",
            "parecida Streaming Fictício",
            "igual Loja Fictícia",
            "parecida Cinema Modelo"
        ]
    );
    assert!(p.sobrando.is_empty());
    assert_eq!(p.soma(), f.soma());
    // Os dois cinemas são gastos diferentes.
    p.itens[4].sim = false;
    assert_eq!(p.soma(), f.soma() + 6_000);
    let feito = s.alterar(|c| importar_fatura(c, &f, &p, &k, "2027-01", "a")).unwrap();
    assert_eq!(
        feito,
        Importada {
            novas: 2,
            conferidas: 3,
            futuras: 0
        }
    );
    // O nome que a pessoa deu fica; o preço novo da assinatura vale também para os próximos meses, e não para os anteriores.
    assert!(mes(&s, "2027-01").contains(&("Streaming Fictício".into(), 4_490)));
    assert_eq!(mes(&s, "2026-12"), [("Streaming Fictício".to_string(), 3_990)]);
    let mut fevereiro = mes(&s, "2027-02");
    fevereiro.sort();
    assert_eq!(fevereiro, [("Loja Fictícia".to_string(), 3_333), ("Streaming Fictício".into(), 4_490)]);
    // Uma compra anotada solta: as parcelas criadas seguem o nome dado por ela.
    lancar_em(&mut s, &k, "Meu fogão", 8_000, None, "2027-03", 1, false);
    let f = fatura("05 FEV LOJA QUALQUER - Parcela 2/3 R$ 80,00");
    let p = ver(&s, |c| conferir_fatura(c, &f, &k, "2027-03"));
    assert_eq!(s.alterar(|c| importar_fatura(c, &f, &p, &k, "2027-03", "b")).unwrap().futuras, 1);
    assert!(mes(&s, "2027-04").contains(&("Meu fogão".into(), 8_000)));
    // O separado vira aviso no Fechamento.
    let avisos = linhas(&s, "SELECT mensagem FROM alerts WHERE referencia LIKE '%:2027-01'");
    assert_eq!(avisos.as_array().unwrap().len(), 1);
    assert!(avisos[0][0].as_str().unwrap().contains("Cinema Modelo (R$ 60,00)"));
}

#[test]
fn o_que_sobra_e_a_pessoa_que_decide() {
    let mut s = cofre();
    let k = cartao(&mut s);
    for (onde, valor, total) in [("Fica Exemplo", 1_000, 1), ("Vai Exemplo", 2_000, 3), ("Sai Exemplo", 3_000, 1)] {
        lancar_em(&mut s, &k, onde, valor, None, "2027-01", total, false);
    }
    let f = fatura("05 DEZ Padaria Exemplo R$ 50,00\n06 DEZ PAGSEGURO *FEIRA R$ 7,00\n07 DEZ Multa de mora R$ 2,00");
    let mut p = ver(&s, |c| conferir_fatura(c, &f, &k, "2027-01"));
    for (g, destino) in &mut p.sobrando {
        *destino = match g.onde.as_str() {
            "Vai Exemplo" => Destino::Proxima,
            "Sai Exemplo" => Destino::Sai,
            _ => Destino::Fica,
        };
    }
    p.itens[0].sim = false;
    assert_eq!(p.soma(), 900 + 1_000);
    s.alterar(|c| importar_fatura(c, &f, &p, &k, "2027-01", "a")).unwrap();
    assert_eq!(mes(&s, "2027-01").iter().map(|g| g.1).sum::<i64>(), 1_900);
    // As parcelas seguintes andam junto.
    for m in ["2027-02", "2027-03", "2027-04"] {
        assert_eq!(mes(&s, m), [("Vai Exemplo".to_string(), 2_000)]);
    }
    let avisos = linhas(&s, "SELECT mensagem FROM alerts ORDER BY rowid");
    assert_eq!(avisos.as_array().unwrap().len(), 2, "{avisos}");
    assert!(avisos[0][0].as_str().unwrap().contains("Fica Exemplo (R$ 10,00)"));
    // PagSeguro é maquininha, e não seguro.
    assert!(avisos[1][0].as_str().unwrap().contains(": Multa de mora (R$ 2,00)."));
}

#[test]
fn parcelas_futuras_sao_conferidas_quando_a_fatura_chega() {
    let mut s = cofre();
    let k = s
        .alterar(|c| salvar_cartao(c, &cartao_da_fatura(&fatura("05 DEZ •••• 4321 X R$ 1,00"))))
        .unwrap();
    let c = &ver(&s, |c| cartoes(c, "2027-01"))[0];
    assert_eq!(
        (c.nome.as_str(), c.vencimento, c.final_.as_deref()),
        ("Nubank 4321", Some(8), Some("4321"))
    );
    // Duas compras iguais, no mesmo dia, são duas em todos os meses.
    let uma = "05 DEZ Loja Modelo - Parcela 1/3 R$ 90,00";
    let f = fatura(&format!("{uma}\n{uma}"));
    let p = ver(&s, |c| conferir_fatura(c, &f, &k, "2027-01"));
    let feito = s.alterar(|c| importar_fatura(c, &f, &p, &k, "2027-01", "a")).unwrap();
    assert_eq!(
        feito,
        Importada {
            novas: 2,
            conferidas: 0,
            futuras: 4
        }
    );
    assert_eq!(mes(&s, "2027-03").len(), 2);
    // Na próxima fatura só veio uma: a outra foi quitada antes, e o app pergunta.
    let f = fatura("05 DEZ Loja Modelo - Parcela 2/3 R$ 90,00");
    let p = ver(&s, |c| conferir_fatura(c, &f, &k, "2027-02"));
    assert!(matches!(p.itens[0].situacao, Situacao::Igual(_)));
    assert_eq!(p.sobrando.len(), 1);
    let feito = s.alterar(|c| importar_fatura(c, &f, &p, &k, "2027-02", "b")).unwrap();
    assert_eq!(
        feito,
        Importada {
            novas: 0,
            conferidas: 1,
            futuras: 0
        }
    );
    // A fatura mais nova manda nos dados do cartão; a paga continua paga.
    s.alterar(|c| Ok(c.execute("UPDATE invoices SET status = 'paga' WHERE mes_ref = '2027-01'", [])?))
        .unwrap();
    let f = fatura(&format!("{uma}\n{uma}\n09 DEZ Farmácia Modelo R$ 5,00"));
    let p = ver(&s, |c| conferir_fatura(c, &f, &k, "2027-01"));
    assert_eq!(s.alterar(|c| importar_fatura(c, &f, &p, &k, "2027-01", "c")).unwrap().novas, 1);
    assert_eq!(linhas(&s, "SELECT status FROM invoices WHERE mes_ref = '2027-01'"), json!([["paga"]]));
    assert_eq!(linhas(&s, "SELECT dados_fatura_mes FROM cards"), json!([["2027-02"]]));
}

#[test]
fn extrato_nao_perde_nem_repete() {
    let mut s = cofre();
    let cafes = "05/12/2026;Compra;Café Exemplo;-5,00;95,00\n05/12/2026;Compra;Café Exemplo;-5,00;90,00";
    let e = extrato(cafes);
    let conta = s.alterar(|c| conta_do_extrato(c, &e, HOJE)).unwrap();
    assert_eq!(s.alterar(|c| importar_extrato(c, &e, &conta, "a")).unwrap(), 2);
    let e = extrato(&format!("{cafes}\n06/12/2026;Compra;Café Exemplo;-5,00;85,00"));
    let p = ver(&s, |c| conferir_extrato(c, &e, &conta));
    assert_eq!((p.novas().count(), p.meses()), (1, vec!["2026-12".to_string()]));
    assert_eq!(s.alterar(|c| importar_extrato(c, &e, &conta, "b")).unwrap(), 1);
    // Saldo que a pessoa informou depois do fim do extrato continua valendo.
    let mut k = ver(&s, contas_bancarias).remove(0);
    assert_eq!((k.banco.as_str(), k.data.clone()), ("Inter", None));
    k.saldo = 7_000;
    s.alterar(|c| salvar_conta_bancaria(c, &k, HOJE)).unwrap();
    let velho = Extrato {
        saldo: Some(1),
        saldo_em: Some("2026-12-06".into()),
        ..e.clone()
    };
    assert_eq!(ver(&s, |c| conferir_extrato(c, &velho, &conta)).saldo, None);
    let novo = Extrato {
        saldo_em: Some(HOJE.into()),
        ..velho
    };
    assert_eq!(ver(&s, |c| conferir_extrato(c, &novo, &conta)).saldo, Some((1, Some(HOJE.into()))));
    // Sem data e sem período, a linha não tem mês e fica de fora.
    let solta = LinhaExtrato {
        data: None,
        ..e.linhas[0].clone()
    };
    let sem = Extrato {
        linhas: vec![solta],
        fim: None,
        ..e
    };
    assert!(ver(&s, |c| conferir_extrato(c, &sem, "")).linhas.is_empty());
}

#[test]
fn compra_que_cita_outro_banco_nao_troca_o_leitor() {
    // O aplicativo atual lê esta fatura do Nubank como se fosse do Mercado Pago ou do Inter, e não acha nada.
    let f = fatura("05 DEZ Mercado Pago *Loja Exemplo R$ 10,00\n06 DEZ Boleto Banco Inter R$ 5,00");
    assert_eq!((f.banco, f.linhas.len(), f.soma()), ("nubank", 2, 1_500));
    // Os dois leitores acham linhas: vale o que fecha com o total.
    let texto = "Itaú Unibanco\nVencimento 07/01/2027\nLançamentos no cartão 30,00\nLançamentos: compras e saques\n\
        05/12 MERCADO PAGO DETALHES DE CONSUMO 10,00\n06/12 LOJA MODELO 20,00\n07/12 BRINDE R$ 0,00";
    let Lido::Fatura(f) = ler_doc("x.pdf", texto) else { panic!() };
    assert_eq!((f.banco, f.soma()), ("itau", 3_000));
}

#[test]
fn banco_desconhecido_so_entra_se_a_soma_fechar() {
    for (vencimento, texto, certo) in [
        (
            "2027-01-12",
            "BANCO MODELO S.A. Fatura do cartão Platinum\n\
             Cliente PESSOA EXEMPLO Cartão 5555 **** **** 7788\n\
             Valor total desta fatura R$ 1.012,35 Vencimento 12/01/2027 Limite total R$ 9.500,00\n\
             Pagamento obrigatório R$ 151,85 Juros do rotativo 14,9% a.m. CET 480,1% a.a.\n\
             Resumo Fatura anterior R$ 640,00 Pagamentos -R$ 640,00\n\
             Lançamentos nacionais\n\
             Data Estabelecimento Parcela Valor (R$)\n\
             10/12 PAGAMENTO RECEBIDO - OBRIGADO -640,00\n\
             11/12 SUPERMERCADO FICTICIO 312,45\n\
             13/12 LOJA DE MOVEIS INVENTADA 03/08 220,00\n\
             18/12 FARMACIA MODELO 58,90\n\
             19/12 ESTORNO FARMACIA MODELO -18,90\n\
             Lançamentos internacionais\n\
             21/12 STREAMING EXEMPLO USD 12,00 Cotação 5,50 66,00\n\
             21/12 IOF COMPRA INTERNACIONAL 2,90\n\
             27/12 VIAGENS IMAGINARIAS 01/05 371,00\n\
             Total de lançamentos 1.012,35\n\
             Compras parceladas a vencer nas próximas faturas\n\
             13/12 LOJA DE MOVEIS INVENTADA 04/08 220,00\n\
             27/12 VIAGENS IMAGINARIAS 02/05 371,00\n\
             Encerramento da próxima fatura 03/02/2027",
            vec![
                (31245, None),
                (22000, Some((3, 8))),
                (5890, None),
                (-1890, None),
                (6600, None),
                (290, None),
                (37100, Some((1, 5))),
            ],
        ),
        (
            "2027-02-05",
            "Fintech Exemplo\n\
             Olá, Pessoa! Sua fatura fechou\n\
             Total a pagar\n\
             R$ 734,20\n\
             até 05 fev 2027\n\
             Limite 6.000,00 disponível 4.100,10\n\
             O que você comprou\n\
             Cartão virtual final 0021\n\
             sex, 08 jan Padaria Inventada R$ 24,30\n\
             sáb, 09 jan Curso Online Modelo (2 de 10) R$ 189,90\n\
             seg, 11 jan Pagamento de fatura + R$ 512,00\n\
             Cartão físico final 3344\n\
             ter, 12 jan Posto Fictício R$ 200,00\n\
             qui, 14 jan Loja Exemplo Eletrônicos (1 de 3) R$ 300,00\n\
             sex, 15 jan Crédito de cashback + R$ 10,00\n\
             sáb, 16 jan Seguro do cartão R$ 30,00\n\
             Parcelamento da fatura: 6x de R$ 141,20 Total R$ 847,20",
            vec![
                (2430, None),
                (18990, Some((2, 10))),
                (20000, None),
                (30000, Some((1, 3))),
                (-1000, None),
                (3000, None),
            ],
        ),
        (
            "2027-03-20",
            "COOPERATIVA DE CREDITO IMAGINARIA EXTRATO MENSAL CARTAO\n\
             VCTO 20.03.2027 TOTAL 1.480,07 LIM CRED 3.000,00\n\
             SALDO ANTERIOR 900,00 D\n\
             PGTO EFETUADO 22.02 900,00 C\n\
             MOVIMENTO\n\
             22.02 PGTO DEBITO EM CONTA 900,00 C\n\
             24.02 MERCEARIA EXEMPLO CIDADE FICTICIA 87,57 D\n\
             25.02 OFICINA MODELO PARC 02/04 CIDADE FICTICIA 412,50 D\n\
             26.02 LOJA 10 DE MAIO CIDADE FICTICIA 100,00 D\n\
             02.03 LOJA 10 DE MAIO CIDADE FICTICIA 100,00 D\n\
             05.03 ANUIDADE DIFERENCIADA PARC 05/12 30,00 D\n\
             08.03 HOSPEDAGEM INVENTADA CIDADE FICTICIA 760,00 D\n\
             09.03 DESCONTO ANUIDADE 10,00 C\n\
             TOTAL DEBITOS 1.490,07 TOTAL CREDITOS 910,00\n\
             SALDO DEVEDOR 1.480,07",
            vec![
                (8757, None),
                (41250, Some((2, 4))),
                (10000, None),
                (10000, None),
                (3000, Some((5, 12))),
                (76000, None),
                (-1000, None),
            ],
        ),
    ] {
        let Lido::Fatura(f) = ler_doc("x.pdf", texto) else { panic!("{texto}") };
        assert_eq!(f.origem, Origem::Geral);
        assert_eq!((f.banco, f.vencimento.as_deref()), ("outro", Some(vencimento)));
        let lidas: Vec<_> = f
            .linhas
            .iter()
            .filter(|l| l.tipo != Tipo::Pagamento)
            .map(|l| (l.valor, l.parcela))
            .collect();
        assert_eq!(lidas, certo);
        // Um valor a menos na leitura e o app não arrisca.
        let linha = texto
            .lines()
            .find(|l| l.to_lowercase().contains("cidade ficticia 87,57") || l.contains("312,45") || l.contains("24,30"))
            .unwrap();
        assert!(ler(Formato::Pdf, &texto.replace(linha, "")).is_err());
    }
    // Conta de luz também tem vencimento e total.
    assert!(ler(
        Formato::Pdf,
        "Energia Exemplo\nVencimento 10/01/2027\nTotal a pagar 90,00\n10/12 Consumo 90,00"
    )
    .is_err());
}

#[test]
fn arquivo_estranho_da_erro_claro() {
    for (formato, texto) in [
        (Formato::Pdf, ""),
        (Formato::Pdf, "Nubank\nqualquer coisa"),
        (Formato::Csv, "a,b,c\n1,2,3"),
        (Formato::Csv, ""),
        (Formato::Ofx, "<OFX>"),
        (Formato::Ofx, "OFXHEADER:100"),
    ] {
        assert!(ler(formato, texto).is_err(), "{texto}");
    }
    // Valores e datas impossíveis são pulados, sem travar.
    let f = fatura("99 DEZ Loja R$ 1,00\n05 XYZ Loja R$ 1,00\n05 DEZ Loja - Parcela 9/3 R$ 1,00\n05 DEZ Loja");
    assert_eq!((f.linhas.len(), f.linhas[0].data.clone(), f.linhas[1].parcela), (2, None, None));
}

const DIFICIL: &str = "COOPERATIVA MODELO Cartão Verde\nCliente PESSOA EXEMPLO\nRua Inventada, 123 CEP 00000-000\n\
    CPF 000.000\
    .000-00\nCartão 5555 4444 3333 7788\nVocê deve pagar\nR$ 512,35 até 12 de janeiro de 2027\n\n\
    11 de dezembro\nSUPERMERCADO FICTICIO\nR$ 312,45\n13 de dezembro\nLOJA DE MOVEIS INVENTADA\nparcela 3 de 8\nR$ 220,00\n\
    18 de dezembro\nESTORNO FARMACIA MODELO\nR$ 20,10\nPAGAMENTO RECEBIDO\nR$ 640,00";

fn citado(linha: usize, tipo: Tipo, data: &str, descricao: &str, valor: &str, parcela: &str) -> Citado {
    let talvez = |s: &str| (!s.is_empty()).then(|| s.to_string());
    Citado {
        linha,
        tipo,
        data: talvez(data),
        descricao: descricao.into(),
        valor: valor.into(),
        parcela: talvez(parcela),
    }
}

fn resposta() -> Resposta {
    Resposta {
        vencimento: "12/01/2027".into(),
        total: "512,35".into(),
        total_linha: 7,
        anterior: None,
        lancamentos: vec![
            citado(10, Tipo::Compra, "11/12", "SUPERMERCADO FICTICIO", "R$ 312,45", ""),
            citado(14, Tipo::Compra, "13/12", "LOJA DE MOVEIS INVENTADA", "220,00", "3/8"),
            citado(17, Tipo::Estorno, "18/12", "ESTORNO FARMACIA MODELO", "-20,10", ""),
            citado(19, Tipo::Pagamento, "", "PAGAMENTO RECEBIDO", "640,00", ""),
        ],
    }
}

/// Anuidade sem data, cartão isento e R$ 0,18 que ficaram da fatura anterior.
const CAIXA: &str = "CARTÕES CAIXA\nVENCIMENTO\n10/01/2027\nVALOR TOTAL DESTA FATURA\nR$ 224,09\n\
    05/12 TOTAL DA FATURA ANTERIOR 300,58D\nGuia de Consumo 06/12 OBRIGADO PELO PAGAMENTO 300,40C\n\
    07/12 AJUSTE CREDITO LOJISTA 0,09C\nTotal 0,09 D\nPESSOA EXEMPLO (Cartão 1111)\nANUIDADE\n\
    ANUIDADE DIFERENCIADA TIT 02/ 12 84,00D\nCOMPRAS PARCELADAS (Cartão 1111)\n10/12 LOJA INVENTADA 03 DE 12 CIDADE 90,00D\n\
    Total final (cartão 1111) 174,00D\nPESSOA EXEMPLO (Cartão 2222)\nROTATIVO 200,00% a.a 9,00% a.m ANUIDADE 0,00D\n\
    12/12 PADARIA MODELO CIDADE 50,00D\nTotal final (cartão 2222) 50,00D";

fn caixa(texto: &str) -> Fatura {
    match ler_doc("x.pdf", texto) {
        Lido::Fatura(f) => f,
        l => panic!("{l:?}"),
    }
}

#[test]
fn caixa_soma_anuidade_sem_data_e_saldo_anterior() {
    let f = caixa(CAIXA);
    assert_eq!((f.banco, f.origem, f.total, f.soma()), ("caixa", Origem::Banco, Some(22_409), 22_409));
    let l: Vec<_> = f
        .linhas
        .iter()
        .filter(|l| l.tipo != Tipo::Pagamento)
        .map(|l| (l.descricao.as_str(), l.valor, l.parcela, l.tipo, l.final_.as_deref()))
        .collect();
    assert_eq!(
        l,
        [
            ("AJUSTE CREDITO LOJISTA", -9, None, Tipo::Estorno, None),
            ("ANUIDADE DIFERENCIADA TIT", 8_400, Some((2, 12)), Tipo::Encargo, Some("1111")),
            ("LOJA INVENTADA CIDADE", 9_000, Some((3, 12)), Tipo::Compra, Some("1111")),
            ("PADARIA MODELO CIDADE", 5_000, None, Tipo::Compra, Some("2222")),
            ("Saldo da fatura anterior", 18, None, Tipo::Compra, None),
        ]
    );
    // Pago a mais vira crédito; pago certo não vira linha.
    let ultima = |pago: &str| caixa(&CAIXA.replace("300,40C", pago)).linhas.pop().unwrap();
    let l = ultima("300,61C");
    assert_eq!((l.descricao.as_str(), l.valor, l.tipo), ("Saldo da fatura anterior", -3, Tipo::Estorno));
    assert_eq!(ultima("300,58C").descricao, "PADARIA MODELO CIDADE");
}

#[test]
fn apagar_o_cartao_deixa_importar_a_mesma_fatura_de_novo() {
    let mut s = cofre();
    let f = caixa(CAIXA);
    let importar = |s: &mut Sessao| {
        let k = s.alterar(|c| salvar_cartao(c, &cartao_da_fatura(&f))).unwrap();
        let p = ver(s, |c| conferir_fatura(c, &f, &k, "2027-01"));
        s.alterar(|c| importar_fatura(c, &f, &p, &k, "2027-01", "a")).unwrap();
        // Em setembro, ainda há a anuidade e a loja parcelada.
        assert_eq!((mes(s, "2027-01").iter().map(|g| g.1).sum::<i64>(), mes(s, "2027-09").len()), (22_409, 2));
        k
    };
    let k = importar(&mut s);
    s.alterar(|c| cofre::cartao::apagar(c, &k)).unwrap();
    assert!(mes(&s, "2027-01").is_empty() && mes(&s, "2027-09").is_empty());
    importar(&mut s);
}

#[test]
fn claude_usa_o_saldo_anterior_so_quando_falta() {
    let r = Resposta {
        vencimento: "10/01/2027".into(),
        total: "224,09".into(),
        total_linha: 5,
        anterior: Some(("300,58D".into(), 6)),
        lancamentos: vec![
            citado(7, Tipo::Pagamento, "06/12", "OBRIGADO PELO PAGAMENTO", "300,40C", ""),
            citado(8, Tipo::Estorno, "07/12", "AJUSTE CREDITO LOJISTA", "0,09C", ""),
            citado(12, Tipo::Encargo, "", "ANUIDADE DIFERENCIADA TIT", "84,00D", "2/12"),
            citado(14, Tipo::Compra, "10/12", "LOJA INVENTADA", "90,00D", "3/12"),
            citado(18, Tipo::Compra, "12/12", "PADARIA MODELO", "50,00D", ""),
        ],
    };
    let f = montar(CAIXA, "Pessoa Exemplo", "caixa", &r).unwrap();
    let l = f.linhas.last().unwrap();
    assert_eq!((f.soma(), l.descricao.as_str(), l.valor), (22_409, "Saldo da fatura anterior", 18));
    // Sem o saldo, com um valor inventado ou com o de outra linha, a leitura é recusada.
    for anterior in [None, Some(("300,59".into(), 6)), Some(("300,40".into(), 7)), Some(("300,58".into(), 0))] {
        assert!(montar(CAIXA, "Pessoa Exemplo", "caixa", &Resposta { anterior, ..r.clone() }).is_err());
    }
    // Já fecha sem ele: é só informação.
    let texto = CAIXA.replace("224,09", "223,91");
    let f = montar(&texto, "Pessoa Exemplo", "caixa", &Resposta { total: "223,91".into(), ..r }).unwrap();
    assert_eq!((f.soma(), f.linhas.len()), (22_391, 5));
}

#[test]
fn claude_so_aproveita_o_que_esta_na_fatura() {
    assert!(ler(Formato::Pdf, DIFICIL).is_err());
    let f = montar(DIFICIL, "Pessoa Exemplo", "outro", &resposta()).unwrap();
    assert_eq!((f.origem, f.total, f.soma()), (Origem::Claude, Some(51235), 51235));
    assert_eq!(f.vencimento.as_deref(), Some("2027-01-12"));
    let l: Vec<_> = f
        .linhas
        .iter()
        .map(|l| (l.data.as_deref(), l.descricao.as_str(), l.valor, l.parcela))
        .collect();
    assert_eq!(
        l,
        [
            (Some("2026-12-11"), "SUPERMERCADO FICTICIO", 31245, None),
            (Some("2026-12-13"), "LOJA DE MOVEIS INVENTADA", 22000, Some((3, 8))),
            (Some("2026-12-18"), "ESTORNO FARMACIA MODELO", -2010, None),
            (None, "PAGAMENTO RECEBIDO", -64000, None),
        ]
    );

    // O sinal e a moeda variam de banco para banco, e valor zero não é gasto.
    let (mut r, texto) = (resposta(), format!("{DIFICIL}\nSaldo restante R$ 0,00"));
    r.lancamentos[2].valor = "−R$ 20,10".into();
    r.lancamentos[3].valor = "+ R$ 640,00".into();
    r.lancamentos.push(citado(20, Tipo::Encargo, "", "Saldo restante", "R$ 0,00", ""));
    assert_eq!(montar(&texto, "Pessoa Exemplo", "outro", &r).unwrap().linhas, f.linhas);

    // Nome, data e parcela inventados não entram; o valor continua valendo.
    let mut r = resposta();
    r.lancamentos[0] = citado(10, Tipo::Compra, "25/12", "PIX PARA FULANO", "312,45", "2/6");
    let f = montar(DIFICIL, "Pessoa Exemplo", "outro", &r).unwrap();
    let l = &f.linhas[0];
    assert_eq!((l.data.as_deref(), l.descricao.as_str(), l.parcela), (None, "Sem descrição", None));

    // Aqui a leitura inteira é recusada.
    type Mudar = fn(&mut Resposta);
    let erros: [(&str, Mudar); 10] = [
        ("dois valores em um", |r| r.lancamentos[0].valor = "312,45 220,00".into()),
        ("valor inventado", |r| r.lancamentos[0].valor = "312,46".into()),
        ("valor de outra linha", |r| r.lancamentos[0].linha = 14),
        ("linha que não existe", |r| r.lancamentos[0].linha = 999),
        ("linha zero", |r| r.lancamentos[0].linha = 0),
        ("o mesmo valor duas vezes", |r| r.lancamentos.push(r.lancamentos[0].clone())),
        ("falta um lançamento", |r| drop(r.lancamentos.remove(1))),
        ("total que não é total", |r| (r.total, r.total_linha) = ("312,45".into(), 10)),
        ("vencimento inventado", |r| r.vencimento = "13/02/2027".into()),
        ("não é fatura", |r| r.lancamentos.clear()),
    ];
    for (nome, mudar) in erros {
        let mut r = resposta();
        mudar(&mut r);
        assert!(montar(DIFICIL, "Pessoa Exemplo", "outro", &r).is_err(), "{nome}");
    }
}

#[test]
fn claude_nao_recebe_dados_pessoais() {
    let l = preparar(DIFICIL, "Pessoa Exemplo");
    assert_eq!(l.len(), 19);
    let texto = l.join("\n");
    for sai in ["PESSOA", "EXEMPLO", "Inventada, 123", "00000-000", "000.000", "4444", "7788"] {
        assert!(!texto.contains(sai), "{sai}\n{texto}");
    }
    for fica in [
        "7| R$ 512,35 até 12 de janeiro de 2027",
        "9| SUPERMERCADO FICTICIO",
        "13| parcela 3 de 8",
        "14| R$ 220,00",
    ] {
        assert!(texto.contains(fica), "{fica}\n{texto}");
    }
    // Valores, datas e parcelas de uma linha só continuam inteiros.
    let linha = "13/12 LOJA DE MOVEIS INVENTADA 03/08 1.371,00 USD 12,00 20.03.2027";
    assert_eq!(preparar(linha, "Pessoa Exemplo"), [format!("1| {linha}")]);
    let misto = "Pessoa Exemplo, final 7788, pessoa\
        @exemplo.com, (11) \
        90000-0000, 00000.00000 00000.000000, vence 12/01/2027";
    assert_eq!(
        preparar(misto, "Pessoa Exemplo"),
        ["1| [nome] [nome], final [cartão], [email], [telefone], [número] [número], vence 12/01/2027"]
    );
}

#[test]
fn claude_nome_de_loja_escondido_volta_do_texto_original() {
    // Nome antes do valor, depois do valor e na mesma linha.
    let antes = "Titular PESSOA EXEMPLO\nTotal a pagar R$ 60,00 até 12/01/2027\n11/12\nRUA DO PAO PADARIA\nR$ 10,00\n\
        12/12\nCLIENTE FELIZ PET SHOP\nparcela 1 de 2\nR$ 20,00\n13/12 BAR DO EXEMPLO E PESSOA R$ 30,00";
    let l = preparar(antes, "Pessoa Exemplo");
    assert_eq!((l[3].as_str(), l[6].as_str()), ("4| [oculto 4]", "7| [oculto 7]"));
    assert_eq!(l[9], "10| 13/12 BAR DO [nome] E [nome] R$ 30,00");
    let ler = |texto: &str, total_linha, lancamentos| {
        let r = Resposta {
            vencimento: "12/01/2027".into(),
            total: "60,00".into(),
            total_linha,
            anterior: None,
            lancamentos,
        };
        let f = montar(texto, "Pessoa Exemplo", "outro", &r).unwrap();
        f.linhas.into_iter().map(|l| l.descricao).collect::<Vec<_>>()
    };
    let compras = vec![
        citado(5, Tipo::Compra, "11/12", "[oculto 4]", "10,00", ""),
        citado(9, Tipo::Compra, "12/12", "[oculto 7]", "20,00", "1/2"),
        citado(10, Tipo::Compra, "13/12", "BAR DO [nome] E [nome]", "30,00", ""),
    ];
    let nomes = ["RUA DO PAO PADARIA", "CLIENTE FELIZ PET SHOP", "BAR DO EXEMPLO E PESSOA"];
    assert_eq!(ler(antes, 2, compras), nomes);

    let depois =
        "Total a pagar R$ 60,00 até 12/01/2027\nRua Inventada, 123\nR$ 10,00\nRUA DO PAO PADARIA\nR$ 20,00\nCLIENTE FELIZ PET SHOP\nR$ 30,00\nLOJA A";
    let compras = vec![
        citado(3, Tipo::Compra, "", "[oculto 4]", "10,00", ""),
        citado(5, Tipo::Compra, "", "[oculto 6]", "20,00", ""),
        citado(7, Tipo::Compra, "", "LOJA A", "30,00", ""),
    ];
    assert_eq!(ler(depois, 1, compras), ["RUA DO PAO PADARIA", "CLIENTE FELIZ PET SHOP", "LOJA A"]);

    // Valor, nome e parcela, cada um em uma linha.
    let texto = "Total a pagar R$ 60,00 até 12/01/2027\nR$ 60,00\nLOJA A\nparcela 1 de 2";
    let r = Resposta {
        vencimento: "12/01/2027".into(),
        total: "60,00".into(),
        total_linha: 1,
        anterior: None,
        lancamentos: vec![citado(2, Tipo::Compra, "", "LOJA A", "60,00", "1/2")],
    };
    assert_eq!(montar(texto, "Pessoa Exemplo", "outro", &r).unwrap().linhas[0].parcela, Some((1, 2)));

    // Linha coberta longe do valor não vira nome: a 1 é o titular.
    let compras = vec![
        citado(5, Tipo::Compra, "", "[oculto 1]", "10,00", ""),
        citado(9, Tipo::Compra, "", "[oculto 7]", "20,00", ""),
        citado(10, Tipo::Compra, "", "BAR", "30,00", ""),
    ];
    assert_eq!(ler(antes, 2, compras)[0], "Sem descrição");
}
