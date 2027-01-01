//! O que fazer quando o aparelho e o servidor têm versões diferentes do mesmo cofre.

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Passo {
    Igual,
    /// O servidor está uma ou mais versões atrás deste aparelho.
    Enviar,
    /// Só o servidor mudou: esta é a versão a trazer.
    Trazer(String),
    /// Os dois mudaram, e a pessoa escolhe. Esta é a versão do servidor.
    Conflito(String),
    /// Já esteve no servidor e não está mais.
    Sumiu,
}

/// As listas vão da versão mais nova para a mais antiga. `base` é a última que o servidor e este aparelho tiveram em comum.
pub fn decidir(aqui: &[String], base: Option<&str>, la: &[String]) -> Passo {
    match (aqui.first(), la.first()) {
        (None, None) => Passo::Igual,
        (Some(_), None) if base.is_some() => Passo::Sumiu,
        (Some(_), None) => Passo::Enviar,
        (None, Some(s)) => Passo::Trazer(s.clone()),
        (Some(a), Some(s)) if a == s => Passo::Igual,
        (Some(_), Some(s)) if base == Some(s) => Passo::Enviar,
        // Sem mudança aqui, inclusive quando a anotação de base se perdeu mas a versão ainda está no servidor.
        (Some(a), Some(s)) if base == Some(a) || la.contains(a) => Passo::Trazer(s.clone()),
        (Some(_), Some(s)) if base.is_none() && aqui.contains(s) => Passo::Enviar,
        (Some(_), Some(s)) => Passo::Conflito(s.clone()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(aqui: &[&str], base: Option<&str>, la: &[&str]) -> Passo {
        let v = |l: &[&str]| l.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        decidir(&v(aqui), base, &v(la))
    }

    #[test]
    fn so_um_lado_mudou() {
        assert_eq!(d(&["b", "a"], Some("b"), &["b", "a"]), Passo::Igual);
        assert_eq!(d(&["c", "b"], Some("b"), &["b", "a"]), Passo::Enviar);
        assert_eq!(d(&["b", "a"], Some("b"), &["c", "b"]), Passo::Trazer("c".into()));
        // O servidor já descartou a versão deste aparelho, que ficou muito tempo parado.
        assert_eq!(d(&["b"], Some("b"), &["z", "y"]), Passo::Trazer("z".into()));
    }

    #[test]
    fn os_dois_mudaram() {
        assert_eq!(d(&["c1", "b"], Some("b"), &["c2", "b"]), Passo::Conflito("c2".into()));
        assert_eq!(d(&["x"], None, &["y"]), Passo::Conflito("y".into()));
    }

    #[test]
    fn primeira_vez_e_apagado() {
        assert_eq!(d(&["a"], None, &[]), Passo::Enviar);
        assert_eq!(d(&[], None, &["a"]), Passo::Trazer("a".into()));
        assert_eq!(d(&["a"], Some("a"), &[]), Passo::Sumiu);
        assert_eq!(d(&[], None, &[]), Passo::Igual);
    }

    #[test]
    fn sem_a_anotacao_de_base() {
        assert_eq!(d(&["b", "a"], None, &["b"]), Passo::Igual);
        assert_eq!(d(&["b", "a"], None, &["c", "b"]), Passo::Trazer("c".into()));
        assert_eq!(d(&["c", "b"], None, &["b", "a"]), Passo::Enviar);
    }
}
