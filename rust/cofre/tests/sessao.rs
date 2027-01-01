use cofre::{
    banco::VERSAO,
    bgm, frase,
    lancamentos::{salvar_avulso, Avulso},
    Erro, Segredo, Sessao,
};
use std::fs;

const AGORA: &str = "2099-01-01T00:00:00.000Z";

fn gravar(s: &mut Sessao) -> Vec<u8> {
    let p = s.preparar(AGORA, "teste").unwrap();
    let bytes = p.bytes.clone();
    s.confirmar(p);
    bytes
}

fn cartoes(s: &Sessao) -> i64 {
    s.banco().total("cards").unwrap()
}

fn novo_cartao(s: &mut Sessao, id: &str) {
    s.alterar(|c| Ok(c.execute("INSERT INTO cards (id, nome) VALUES (?1, 'Cartão Exemplo')", [id])?))
        .unwrap();
}

/// Senha sorteada: os testes não guardam credenciais.
fn senha() -> String {
    format!("a!{}", cofre::novo_id().unwrap())
}

#[test]
fn migracoes_iguais_as_da_pasta_drizzle() {
    let pasta = format!("{}/../../drizzle", std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let n = fs::read_dir(pasta)
        .unwrap()
        .filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().ends_with(".sql"))
        .count();
    assert_eq!(VERSAO as usize, n, "inclua a migração nova em banco.rs");
}

#[test]
fn ciclo_de_vida() {
    let (senha, outra) = (senha(), senha());
    assert!(Sessao::criar("Teste", "fraca").is_err());
    let (mut s, f) = Sessao::criar("Teste", &senha).unwrap();
    assert!(frase::valida(&f) && s.pendente());
    let v1 = gravar(&mut s);
    assert!(!s.pendente());

    // Uma falha no meio desfaz tudo e não marca mudança.
    let r = s.alterar(|c| {
        c.execute("INSERT INTO cards (id, nome) VALUES ('x', 'Some')", [])?;
        c.execute("INSERT INTO tabela_que_nao_existe VALUES (1)", [])?;
        Ok(())
    });
    assert!(r.is_err() && cartoes(&s) == 0 && !s.pendente());

    // Mudança feita durante a gravação continua pendente.
    novo_cartao(&mut s, "a");
    let p = s.preparar(AGORA, "teste").unwrap();
    novo_cartao(&mut s, "b");
    s.renomear("  Nome novo ").unwrap();
    s.confirmar(p);
    assert!(s.pendente() && s.nome() == "Nome novo");
    let v3 = gravar(&mut s);
    let (c1, _) = bgm::validar(&v1).unwrap();
    let (c3, _) = bgm::validar(&v3).unwrap();
    assert_eq!((c1.backup_seq, c1.parent_hash.is_none()), (1, true));
    assert_eq!((c3.backup_seq, c3.profile_name.as_str()), (3, "Nome novo"));

    // Voltar a uma versão antiga vira uma versão nova, sem perder o nome atual.
    s.voltar_para(&v1).unwrap();
    assert_eq!((cartoes(&s), s.pendente(), s.nome()), (0, true, "Nome novo"));
    s.avancar(40);
    let v41 = gravar(&mut s);
    assert_eq!(bgm::validar(&v41).unwrap().0.backup_seq, 41);
    let (outro, _) = Sessao::criar("Outro", &senha).unwrap();
    let mut outro = outro;
    assert!(outro.voltar_para(&v1).is_err(), "versão de outro cofre é recusada");

    // Recuperar troca a senha e mantém a frase.
    assert_eq!(Sessao::recuperar(&v3, "palavra errada", &outra).err(), Some(Erro::SegredoIncorreto));
    let mut r = Sessao::recuperar(&v3, &f.to_uppercase(), &outra).unwrap();
    assert!(r.pendente() && cartoes(&r) == 2);
    let v4 = gravar(&mut r);
    assert_eq!(Sessao::abrir(&v4, Segredo::Senha(&senha)).err(), Some(Erro::SegredoIncorreto));
    assert!(!Sessao::abrir(&v4, Segredo::Senha(&outra)).unwrap().pendente());
    assert!(Sessao::abrir(&v4, Segredo::Frase(&f)).is_ok());
}

#[test]
fn recusa_arquivo_alterado_ou_de_versao_nova() {
    let senha = senha();
    let (mut s, _) = Sessao::criar("Teste", &senha).unwrap();
    let bytes = gravar(&mut s);
    let mut mexido = bytes.clone();
    *mexido.last_mut().unwrap() ^= 1;
    assert!(bgm::validar(&mexido).is_err());
    for corte in [0, 3, 7, 50, bytes.len() - 1] {
        assert!(bgm::validar(&bytes[..corte]).is_err(), "corte {corte}");
    }
    s.alterar(|c| Ok(c.execute("INSERT INTO schema_migrations VALUES ('9999_futura.sql', 'x')", [])?))
        .unwrap();
    let futura = gravar(&mut s);
    assert_eq!(Sessao::abrir(&futura, Segredo::Senha(&senha)).err(), Some(Erro::VersaoNova));
}

#[test]
fn frase_de_recuperacao() {
    let f = frase::gerar().unwrap();
    assert!(frase::valida(&format!("  {} ", f.replace(' ', "  "))));
    let mut p: Vec<_> = f.split(' ').collect();
    p.pop();
    assert!(!frase::valida(&p.join(" ")));
    assert!(!frase::valida("um dois três"));
    // O verificador tem 4 bits: trocar a ordem passa por acaso em cerca de 1 a cada 16 frases.
    let aceitas = (0..800)
        .filter(|_| {
            let mut p: Vec<_> = frase::gerar().unwrap().split(' ').map(String::from).collect();
            p.reverse();
            frase::valida(&p.join(" "))
        })
        .count();
    assert!((15..=100).contains(&aceitas), "{aceitas} de 800");
}

#[test]
fn trocar_senha_e_frase() {
    let (velha, nova) = (senha(), senha());
    let (mut s, f1) = Sessao::criar("Teste", &velha).unwrap();
    let v1 = gravar(&mut s);
    assert_eq!(s.trocar_senha("errada", &nova), Err(Erro::SegredoIncorreto));
    assert!(s.trocar_senha(&velha, "fraca").is_err() && s.trocar_senha(&velha, &velha).is_err());
    assert!(!s.pendente() && !s.falta_reproteger());

    // Trocada no meio de uma gravação, a senha nova não se perde.
    novo_cartao(&mut s, "a");
    let p = s.preparar(AGORA, "teste").unwrap();
    s.trocar_senha(&velha, &nova).unwrap();
    s.confirmar(p);
    assert!(s.pendente() && s.falta_reproteger());
    let v3 = gravar(&mut s);
    assert_eq!(Sessao::abrir(&v3, Segredo::Senha(&velha)).err(), Some(Erro::SegredoIncorreto));
    assert_eq!(cartoes(&Sessao::abrir(&v3, Segredo::Senha(&nova)).unwrap()), 1);

    // As versões de antes passam a abrir só com a nova, com os mesmos dados.
    let v1 = s.reenvelopar(&v1).unwrap().unwrap();
    assert!(s.reenvelopar(&v1).unwrap().is_none());
    assert_eq!(Sessao::abrir(&v1, Segredo::Senha(&velha)).err(), Some(Erro::SegredoIncorreto));
    assert_eq!(cartoes(&Sessao::abrir(&v1, Segredo::Senha(&nova)).unwrap()), 0);
    let (mut outro, _) = Sessao::criar("Outro", &velha).unwrap();
    assert!(s.reenvelopar(&gravar(&mut outro)).is_err(), "versão de outro cofre é recusada");

    // Frase: a nova só vale depois de confirmada, e a antiga deixa de valer.
    assert_eq!(s.nova_frase(&velha).err(), Some(Erro::SegredoIncorreto));
    let n = s.nova_frase(&nova).unwrap();
    let f2 = n.frase.clone();
    assert!(!s.pendente() && f1 != f2);
    s.usar_frase(n);
    let v4 = gravar(&mut s);
    assert_eq!(Sessao::abrir(&v4, Segredo::Frase(&f1)).err(), Some(Erro::SegredoIncorreto));
    assert!(Sessao::abrir(&v4, Segredo::Frase(&f2)).is_ok() && Sessao::abrir(&v4, Segredo::Senha(&nova)).is_ok());

    // A chave mudou: a de uma cópia antiga não abre o arquivo novo, e as versões guardadas passam para a nova.
    let antiga = bgm::abrir(&v3, Segredo::Frase(&f1)).unwrap().chave;
    assert!(bgm::abrir_com_chave(&v3, &antiga).is_ok() && bgm::abrir_com_chave(&v4, &antiga).is_err());
    assert!(s.voltar_para(&v3).is_err());
    let v3 = s.reenvelopar(&v3).unwrap().unwrap();
    assert!(bgm::abrir_com_chave(&v3, &antiga).is_err());
    assert_eq!(cartoes(&Sessao::abrir(&v3, Segredo::Frase(&f2)).unwrap()), 1);
    s.reprotegido();
    s.voltar_para(&v3).unwrap();
    assert!(s.reenvelopar(&v3).unwrap().is_none() && !s.falta_reproteger());
}

#[test]
fn restaurar_copia() {
    let (a, b) = (senha(), senha());
    let (mut s, _) = Sessao::criar("Atual", &a).unwrap();
    novo_cartao(&mut s, "a");
    let mesma = gravar(&mut s);
    let (mut outro, _) = Sessao::criar("Outro", &b).unwrap();
    novo_cartao(&mut outro, "x");
    novo_cartao(&mut outro, "y");
    let arquivo = gravar(&mut outro);

    // Do mesmo cofre, sem senha; de outro, com a senha dele.
    novo_cartao(&mut s, "b");
    let c = s.ler_copia(&mesma, None).unwrap();
    s.restaurar(c).unwrap();
    assert_eq!(cartoes(&s), 1);
    assert_eq!(s.ler_copia(&arquivo, None).err().unwrap(), Erro::SegredoIncorreto);
    assert_eq!(s.ler_copia(&arquivo, Some(Segredo::Senha(&a))).err().unwrap(), Erro::SegredoIncorreto);
    let c = s.ler_copia(&arquivo, Some(Segredo::Senha(&b))).unwrap();
    assert_eq!((c.nome.as_str(), c.salvo_iso.as_str(), c.lancamentos), ("Outro", AGORA, 0));
    assert_eq!(cartoes(&s), 1, "ler não troca nada");
    s.restaurar(c).unwrap();
    assert!(s.pendente() && s.nome() == "Atual" && cartoes(&s) == 2);
    // Continua sendo o mesmo cofre, com a mesma senha.
    let v = gravar(&mut s);
    assert_eq!(cartoes(&Sessao::abrir(&v, Segredo::Senha(&a)).unwrap()), 2);
    assert!(s
        .ler_copia(&arquivo[..arquivo.len() - 1], None)
        .is_err_and(|e| e != Erro::SegredoIncorreto));
}

#[test]
fn primeiros_passos() {
    use cofre::{fechamento::*, lancamentos::*, passos::*};
    let (mut s, _) = Sessao::criar("Teste", &senha()).unwrap();
    let ver = |s: &Sessao| passos(s.banco().conexao()).unwrap();
    let nada = Passos {
        receita: false,
        conta: false,
        cartao: false,
        gasto: false,
    };
    assert_eq!(ver(&s), Some(nada));
    let conta = Conta {
        mes: "2026-12".into(),
        descricao: "Aluguel".into(),
        valor: 1,
        ..Default::default()
    };
    s.alterar(|c| criar_conta(c, &conta)).unwrap();
    novo_cartao(&mut s, "a");
    // Pagar uma conta mensal não conta como gasto lançado.
    let k = fechamento(s.banco().conexao(), "2026-12", "2026-12").unwrap().contas.remove(0);
    s.alterar(|c| pagar_conta(c, &k, true)).unwrap();
    assert_eq!(
        ver(&s),
        Some(Passos {
            conta: true,
            cartao: true,
            ..nada
        })
    );
    s.alterar_com_volta(dispensar).unwrap();
    assert_eq!(ver(&s), None);
    assert!(s.desfazer().unwrap() && ver(&s).is_some());
    let pix = Avulso {
        mes: "2026-12".into(),
        onde: "Pix".into(),
        valor: 1,
        ..Default::default()
    };
    s.alterar(|c| (0..20).try_for_each(|_| salvar_avulso(c, &pix))).unwrap();
    assert_eq!(ver(&s), None, "cofre em uso não mostra os passos");
}

#[test]
fn outro_aparelho_mudou_o_cofre() {
    let (senha1, senha2) = (senha(), senha());
    let pix = |onde: &str, valor| Avulso {
        mes: "2026-12".into(),
        onde: onde.into(),
        valor,
        ..Default::default()
    };
    let (mut a, _) = Sessao::criar("Teste", &senha1).unwrap();
    a.alterar(|c| salvar_avulso(c, &pix("Igual", 100))).unwrap();
    let comum = gravar(&mut a);
    let mut b = Sessao::abrir(&comum, Segredo::Senha(&senha1)).unwrap();

    a.alterar(|c| salvar_avulso(c, &pix("Aqui", 4500))).unwrap();
    b.alterar(|c| {
        salvar_avulso(c, &pix("Lá", 9900))?;
        Ok(c.execute("UPDATE expense_instances SET valor_confirmado = 150 WHERE descricao = 'Igual'", [])?)
    })
    .unwrap();
    b.trocar_senha(&senha1, &senha2).unwrap();
    let do_outro = gravar(&mut b);

    let d = a.comparar(&a.ler_copia(&do_outro, None).unwrap()).unwrap();
    assert_eq!(d.so_na_primeira, [("Aqui".to_string(), 4500)]);
    assert_eq!(d.so_na_segunda, [("Lá".to_string(), 9900)]);
    assert_eq!(d.mudaram, [("Igual".to_string(), 100, 150)]);
    assert!(!d.outros);

    // Ficar com os daqui: a próxima versão passa à frente, e a senha trocada lá continua valendo.
    a.passar_a_frente(&do_outro).unwrap();
    assert!(a.pendente());
    let daqui = gravar(&mut a);
    assert_eq!(a.seq(), b.seq() + 1);
    assert!(Sessao::abrir(&daqui, Segredo::Senha(&senha1)).is_err());
    let c = Sessao::abrir(&daqui, Segredo::Senha(&senha2)).unwrap();
    assert_eq!(c.lancamentos().unwrap(), 2);

    // Ficar com os de lá: nada a gravar, nada a desfazer.
    b.atualizar(&daqui).unwrap();
    assert!(!b.pendente() && !b.desfazer().unwrap() && b.seq() == a.seq());
    let d = b.comparar(&b.ler_copia(&daqui, None).unwrap()).unwrap();
    assert_eq!(d, Default::default());

    // A frase nova troca a chave: a sessão antiga não abre mais, e não muda nada nela.
    let nova = a.nova_frase(&senha2).unwrap();
    a.usar_frase(nova);
    let outra_chave = gravar(&mut a);
    assert_eq!(b.atualizar(&outra_chave), Err(Erro::SegredoIncorreto));
    assert_eq!(b.passar_a_frente(&outra_chave), Err(Erro::SegredoIncorreto));
    assert!(!b.pendente() && b.lancamentos().unwrap() == 2);
}
