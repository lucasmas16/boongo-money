//! Lê um cofre inventado criado pelo app atual (app.mjs gerar) e grava outro para ele conferir.
use cofre::{banco::{Banco, Mes}, bgm::{abrir, selar, validar, Erro, Segredo}};
use std::{fs, time::Instant};

/// Lida ao rodar: o cargo pode reaproveitar o binário de outra pasta.
fn arquivo(nome: &str) -> String {
    format!("{}/../test-output/{nome}", std::env::var("CARGO_MANIFEST_DIR").unwrap())
}

#[test]
fn ida_e_volta_com_o_app_atual() {
    let bytes = fs::read(arquivo("teste.bgm")).expect("rode antes: node app.mjs gerar");
    let esperado: serde_json::Value = serde_json::from_slice(&fs::read(arquivo("esperado.json")).unwrap()).unwrap();
    let texto = |c: &str| esperado[c].as_str().unwrap().to_string();

    let t = Instant::now();
    let a = abrir(&bytes, Segredo::Senha(&texto("senha"))).unwrap();
    println!("abrir com senha: {:?}", t.elapsed());
    let frase_baguncada = format!("  {} ", texto("frase").to_uppercase().replace(' ', "   "));
    assert_eq!(abrir(&bytes, Segredo::Frase(&frase_baguncada)).unwrap().banco, a.banco);
    assert_eq!(abrir(&bytes, Segredo::Senha("senha errada")).err(), Some(Erro::SegredoIncorreto));

    let mut b = Banco::carregar(&a.banco).unwrap();
    let meses: Vec<Mes> = serde_json::from_value(esperado["meses"].clone()).unwrap();
    assert_eq!(b.meses(&meses[0].mes, 12).unwrap(), meses);
    for (tabela, n) in esperado["tabelas"].as_object().unwrap() {
        assert_eq!(b.total(tabela).unwrap(), n.as_i64().unwrap(), "{tabela}");
    }

    // Uma mudança real, para o app atual ler de volta.
    b.conexao().execute("UPDATE cards SET nome = 'Cartão Azul (Rust)' WHERE nome = 'Cartão Azul'", []).unwrap();
    let novo = selar(&a.cabecalho, &a.chave, &b.exportar().unwrap(), b.versao().unwrap(), "2099-01-01T00:00:00.000Z").unwrap();
    fs::write(arquivo("rust.bgm"), novo).unwrap();
}

#[test]
fn recusa_arquivo_alterado() {
    let bytes = fs::read(arquivo("teste.bgm")).unwrap();
    let mut corpo = bytes.clone();
    *corpo.last_mut().unwrap() ^= 1;
    assert!(matches!(validar(&corpo), Err(Erro::Invalido(_))));
    for corte in [0, 3, 7, 50, bytes.len() - 1] {
        assert!(validar(&bytes[..corte]).is_err(), "corte {corte}");
    }
}
