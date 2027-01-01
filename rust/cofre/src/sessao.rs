//! Um cofre aberto: o banco na memória, a chave e o que ainda falta gravar.
use crate::{
    banco::{Banco, VERSAO},
    bgm::{self, Cabecalho, Chave, Chaves, Cifra, Kdf, Segredo},
    frase, novo_id, sortear, Erro,
};
use rusqlite::Connection;
use zeroize::Zeroizing;

pub struct Sessao {
    /// Cabeçalho da última versão gravada; é a ela que a próxima se encadeia.
    base: Cabecalho,
    chave: Chave,
    banco: Banco,
    revisao: u64,
    gravada: u64,
    /// Banco de antes da última ação que pode ser desfeita, e a revisão que ela criou.
    volta: Option<(u64, Vec<u8>)>,
    /// A senha ou a frase mudou, e as versões guardadas ainda abrem com a antiga.
    reproteger: bool,
    /// Chaves de antes da última nova frase, até todas as versões guardadas usarem a atual.
    antigas: Vec<Chave>,
}

/// Chave e frase novas, que só valem depois de `usar_frase`.
pub struct NovaFrase {
    pub frase: String,
    chave: Chave,
    keys: Chaves,
}

/// Dados de um arquivo já aberto, prontos para substituir os do cofre.
pub struct Copia {
    banco: Banco,
    pub nome: String,
    pub salvo_iso: String,
    pub lancamentos: i64,
}

fn lancamentos(b: &Banco) -> Result<i64, Erro> {
    ["card_expenses", "expense_instances", "incomes"]
        .iter()
        .try_fold(0, |n, t| Ok(n + b.total(t)?))
}

fn exigir_forte(senha: &str) -> Result<(), Erro> {
    if nucleo::senha::valida(senha) {
        Ok(())
    } else {
        Err(Erro::falha("A senha não atende às exigências."))
    }
}

/// Uma versão pronta para ir ao armazenamento.
pub struct Pacote {
    pub bytes: Vec<u8>,
    cabecalho: Cabecalho,
    revisao: u64,
}

impl Pacote {
    pub fn seq(&self) -> u64 {
        self.cabecalho.backup_seq
    }
}

impl Sessao {
    /// Cria um cofre vazio e devolve também a frase de recuperação, que não fica guardada.
    pub fn criar(nome: &str, senha: &str) -> Result<(Self, String), Erro> {
        exigir_forte(senha)?;
        let chave: Chave = Zeroizing::new(sortear()?);
        let kdf = Kdf::padrao();
        let frase = frase::gerar()?;
        let keys = Chaves {
            pw: bgm::envelopar(&chave, senha, &kdf)?,
            phrase: Some(bgm::envelopar(&chave, &frase, &kdf)?),
        };
        let banco = Banco::novo()?;
        banco.conexao().execute(
            "INSERT INTO profile (id, nome, moeda, created_at) VALUES (?1, ?2, 'BRL', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
            [&novo_id()?, nome],
        )?;
        banco.conexao().execute(
            "INSERT INTO app_meta (key, value) VALUES ('created_at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
            [],
        )?;
        crate::lancamentos::criar_categorias(banco.conexao())?;
        let base = Cabecalho {
            v: 1,
            app: "boongomoney".into(),
            app_version: String::new(),
            schema_version: VERSAO,
            profile_name: nome.into(),
            created_at: String::new(),
            device_id: String::new(),
            backup_seq: 0,
            parent_hash: None,
            payload_hash: String::new(),
            compression: "deflate".into(),
            kdf,
            cipher: Cifra {
                alg: "aes-256-gcm".into(),
                nonce: String::new(),
            },
            keys,
        };
        Ok((
            Self {
                base,
                chave,
                banco,
                revisao: 1,
                gravada: 0,
                volta: None,
                reproteger: false,
                antigas: vec![],
            },
            frase,
        ))
    }

    pub fn abrir(bytes: &[u8], segredo: Segredo) -> Result<Self, Erro> {
        // Antes da senha: não faz sentido processá-la para um arquivo que não dá para abrir.
        if bgm::cabecalho(bytes)?.0.schema_version > VERSAO {
            return Err(Erro::VersaoNova);
        }
        let a = bgm::abrir(bytes, segredo)?;
        let banco = Banco::carregar(&a.banco)?;
        // Como no app atual, cofre sem nenhuma categoria recebe as padrões.
        let mudou = crate::lancamentos::criar_categorias(banco.conexao())? || a.cabecalho.schema_version < VERSAO;
        Ok(Self {
            base: a.cabecalho,
            chave: a.chave,
            banco,
            revisao: mudou.into(),
            gravada: 0,
            volta: None,
            reproteger: false,
            antigas: vec![],
        })
    }

    /// Abre com a frase e troca a senha. A frase continua valendo.
    pub fn recuperar(bytes: &[u8], frase: &str, senha: &str) -> Result<Self, Erro> {
        exigir_forte(senha)?;
        let mut s = Self::abrir(bytes, Segredo::Frase(frase))?;
        s.usar_senha(senha)?;
        Ok(s)
    }

    fn usar_senha(&mut self, senha: &str) -> Result<(), Erro> {
        self.base.keys.pw = bgm::envelopar(&self.chave, senha, &self.base.kdf)?;
        self.reproteger = true;
        self.marcar();
        Ok(())
    }

    fn conferir_senha(&self, senha: &str) -> Result<(), Erro> {
        bgm::desenvelopar(&self.base.keys.pw, senha, &self.base.kdf).map(drop)
    }

    /// Pede a senha atual para que um cofre esquecido aberto não troque de dono.
    pub fn trocar_senha(&mut self, atual: &str, nova: &str) -> Result<(), Erro> {
        exigir_forte(nova)?;
        self.conferir_senha(atual)?;
        if atual == nova {
            return Err(Erro::falha("A senha nova é igual à atual."));
        }
        self.usar_senha(nova)
    }

    /// Gera outra frase, que só passa a valer com `usar_frase`, depois que a pessoa a guardar.
    /// A chave do cofre muda junto: quem tiver uma cópia e um segredo antigos não abre os arquivos novos.
    pub fn nova_frase(&self, senha: &str) -> Result<NovaFrase, Erro> {
        self.conferir_senha(senha)?;
        let chave: Chave = Zeroizing::new(sortear()?);
        let frase = frase::gerar()?;
        let keys = Chaves {
            pw: bgm::envelopar(&chave, senha, &self.base.kdf)?,
            phrase: Some(bgm::envelopar(&chave, &frase, &self.base.kdf)?),
        };
        Ok(NovaFrase { frase, chave, keys })
    }

    pub fn usar_frase(&mut self, nova: NovaFrase) {
        self.antigas.push(std::mem::replace(&mut self.chave, nova.chave));
        self.base.keys = nova.keys;
        self.reproteger = true;
        self.marcar();
    }

    /// Versão guardada com a senha e a frase de agora; `None` se ela já estiver assim.
    pub fn reenvelopar(&self, bytes: &[u8]) -> Result<Option<Vec<u8>>, Erro> {
        bgm::reenvelopar(bytes, &self.base, &self.chave, &self.antigas)
    }

    pub fn falta_reproteger(&self) -> bool {
        self.reproteger
    }

    pub fn reprotegido(&mut self) {
        self.reproteger = false;
        self.antigas.clear();
    }

    pub fn nome(&self) -> &str {
        &self.base.profile_name
    }

    pub fn seq(&self) -> u64 {
        self.base.backup_seq
    }

    pub fn banco(&self) -> &Banco {
        &self.banco
    }

    /// Há mudanças que ainda não foram gravadas.
    pub fn pendente(&self) -> bool {
        self.revisao != self.gravada
    }

    /// Pede uma nova gravação mesmo sem mudança no banco.
    pub fn marcar(&mut self) {
        self.revisao += 1;
    }

    /// Toda mudança passa por aqui: ou entra inteira, ou nada muda.
    pub fn alterar<T>(&mut self, f: impl FnOnce(&Connection) -> Result<T, Erro>) -> Result<T, Erro> {
        let t = self.banco.conexao().unchecked_transaction()?;
        let r = f(&t)?;
        t.commit()?;
        self.marcar();
        Ok(r)
    }

    /// Como `alterar`, mas guarda o estado de antes para `desfazer`.
    pub fn alterar_com_volta<T>(&mut self, f: impl FnOnce(&Connection) -> Result<T, Erro>) -> Result<T, Erro> {
        let antes = self.banco.copia()?;
        let r = self.alterar(f)?;
        self.volta = Some((self.revisao, antes));
        Ok(r)
    }

    /// Desfaz a última ação. Se algo mudou depois dela, não mexe em nada e devolve `false`.
    pub fn desfazer(&mut self) -> Result<bool, Erro> {
        match self.volta.take() {
            Some((revisao, antes)) if revisao == self.revisao => {
                let banco = Banco::carregar(&antes)?;
                crate::lancamentos::anotar(banco.conexao(), "vault", None, "update", serde_json::json!({ "desfeito": true }))?;
                self.banco = banco;
                self.marcar();
                Ok(true)
            }
            _ => Ok(false),
        }
    }

    pub fn renomear(&mut self, nome: &str) -> Result<(), Erro> {
        let nome = nome.trim();
        if nome.is_empty() {
            return Err(Erro::falha("Informe um nome."));
        }
        if nome == self.base.profile_name {
            return Ok(());
        }
        self.alterar(|c| Ok(c.execute("UPDATE profile SET nome = ?1", [nome])?))?;
        self.base.profile_name = nome.into();
        Ok(())
    }

    /// Volta os dados para uma versão guardada deste cofre.
    pub fn voltar_para(&mut self, bytes: &[u8]) -> Result<(), Erro> {
        let banco = Banco::carregar(&bgm::abrir_com_chave(bytes, &self.chave)?)?;
        self.substituir(banco)
    }

    /// Senha, frase e nome não mudam, e a versão atual continua guardada, porque a troca vira uma versão nova.
    fn substituir(&mut self, banco: Banco) -> Result<(), Erro> {
        banco.conexao().execute("UPDATE profile SET nome = ?1", [&self.base.profile_name])?;
        crate::lancamentos::criar_categorias(banco.conexao())?;
        // A caixa de entrada continua a mesma: com a chave da cópia, os itens que esperam não abririam.
        match crate::entrada::chaves(self.banco.conexao())? {
            Some(k) => crate::entrada::ligar(banco.conexao(), &k)?,
            None => crate::entrada::desligar(banco.conexao())?,
        }
        self.banco = banco;
        self.marcar();
        Ok(())
    }

    /// Passa para a versão que outro aparelho gravou, com a senha e a frase dela.
    /// `SegredoIncorreto` quer dizer que a chave do cofre mudou lá, e só a senha de agora abre.
    pub fn atualizar(&mut self, bytes: &[u8]) -> Result<(), Erro> {
        let (cab, _) = bgm::validar(bytes)?;
        if cab.schema_version > VERSAO {
            return Err(Erro::VersaoNova);
        }
        let banco = Banco::carregar(&bgm::abrir_com_chave(bytes, &self.chave).map_err(|_| Erro::SegredoIncorreto)?)?;
        self.banco = banco;
        self.base = cab;
        self.volta = None;
        self.revisao += 1;
        self.gravada = self.revisao;
        Ok(())
    }

    /// Mantém os dados daqui como a próxima versão depois da que outro aparelho gravou.
    /// Se a senha mudou lá, ela continua valendo.
    pub fn passar_a_frente(&mut self, bytes: &[u8]) -> Result<(), Erro> {
        let (cab, _) = bgm::validar(bytes)?;
        bgm::abrir_com_chave(bytes, &self.chave).map_err(|_| Erro::SegredoIncorreto)?;
        if !self.reproteger {
            self.base.keys = cab.keys;
            self.base.kdf = cab.kdf;
        }
        self.avancar(cab.backup_seq);
        self.marcar();
        Ok(())
    }

    /// Abre um arquivo para restaurar. Cópia deste mesmo cofre não precisa de senha;
    /// sem ela, um arquivo de outro cofre devolve `SegredoIncorreto`.
    pub fn ler_copia(&self, bytes: &[u8], segredo: Option<Segredo>) -> Result<Copia, Erro> {
        let (cab, _) = bgm::validar(bytes)?;
        if cab.schema_version > VERSAO {
            return Err(Erro::VersaoNova);
        }
        let banco = match segredo {
            Some(s) => bgm::abrir(bytes, s)?.banco,
            // O arquivo está inteiro: se a chave não serve, é de outro cofre.
            None => bgm::abrir_com_chave(bytes, &self.chave).map_err(|_| Erro::SegredoIncorreto)?,
        };
        let banco = Banco::carregar(&banco)?;
        Ok(Copia {
            nome: cab.profile_name,
            salvo_iso: cab.created_at,
            lancamentos: lancamentos(&banco)?,
            banco,
        })
    }

    /// O que muda entre os dados de agora e os da cópia.
    pub fn comparar(&self, copia: &Copia) -> Result<crate::diferenca::Diferenca, Erro> {
        crate::diferenca::comparar(self.banco.conexao(), copia.banco.conexao())
    }

    pub fn restaurar(&mut self, copia: Copia) -> Result<(), Erro> {
        self.substituir(copia.banco)
    }

    pub fn lancamentos(&self) -> Result<i64, Erro> {
        lancamentos(&self.banco)
    }

    /// Garante que a próxima versão fique à frente de qualquer arquivo já guardado,
    /// inclusive de um mais novo que esteja danificado.
    pub fn avancar(&mut self, seq: u64) {
        self.base.backup_seq = self.base.backup_seq.max(seq);
    }

    /// Cifra o estado atual. Nada é dado como gravado até `confirmar`.
    pub fn preparar(&mut self, agora_iso: &str, aparelho: &str) -> Result<Pacote, Erro> {
        let cab = Cabecalho {
            app_version: env!("CARGO_PKG_VERSION").into(),
            schema_version: VERSAO,
            created_at: agora_iso.into(),
            device_id: aparelho.into(),
            backup_seq: self.base.backup_seq + 1,
            parent_hash: Some(self.base.payload_hash.clone()).filter(|h| !h.is_empty()),
            ..self.base.clone()
        };
        let (bytes, cabecalho) = bgm::selar(cab, &self.chave, &self.banco.exportar()?)?;
        Ok(Pacote {
            bytes,
            cabecalho,
            revisao: self.revisao,
        })
    }

    /// Chamar só depois de o arquivo estar gravado e conferido.
    pub fn confirmar(&mut self, p: Pacote) {
        // O nome, a senha e a frase podem ter mudado enquanto a gravação corria.
        self.base = Cabecalho {
            profile_name: std::mem::take(&mut self.base.profile_name),
            keys: self.base.keys.clone(),
            ..p.cabecalho
        };
        self.gravada = p.revisao;
    }
}
