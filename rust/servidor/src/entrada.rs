//! Caixa de entrada: o que chega pelo WhatsApp espera aqui até a pessoa abrir o cofre.
//! Cada item já vem cifrado para a chave pública do cofre. O servidor não consegue ler nenhum.
use crate::guarda::{gravar, nomes, Guarda, Recusa};
use sha2::{Digest, Sha256};
use std::{
    fs, io,
    path::PathBuf,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

/// Um arquivo de 25 MB e o que o envelope acrescenta.
pub const LIMITE: usize = (25 << 20) + (64 << 10);
const MAIS_ITENS: usize = 200;
const PASTA: &str = "entrada";
const CHAVE: &str = "chave";
/// Marca, código da chave, chave descartável e o selo do AES-GCM.
const MENOR: usize = 4 + 8 + 65 + 16;
/// Item já tratado deixa um arquivo vazio, para a mesma mensagem não entrar de novo.
const LEMBRAR: Duration = Duration::from_secs(60 * 86_400);

pub struct Item {
    pub id: String,
    pub ms: u64,
}

fn item_valido(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn chave_valida(b: &[u8]) -> bool {
    b.len() == 65 && b[0] == 4
}

fn ausente(e: io::Error) -> Recusa {
    if e.kind() == io::ErrorKind::NotFound {
        Recusa::NaoExiste
    } else {
        e.into()
    }
}

impl Guarda {
    fn pasta_de_entrada(&self, id: &str) -> Result<PathBuf, Recusa> {
        let p = self.pasta(id)?;
        // Sem o cofre, não há de quem ser a entrada.
        if !p.is_dir() {
            return Err(Recusa::NaoExiste);
        }
        Ok(p.join(PASTA))
    }

    fn item(&self, id: &str, item: &str) -> Result<PathBuf, Recusa> {
        if !item_valido(item) {
            return Err(Recusa::Invalido("Identificador de item inválido.".into()));
        }
        Ok(self.pasta_de_entrada(id)?.join(item))
    }

    /// Guarda a chave pública. A que abre os itens fica só dentro do cofre.
    pub fn ligar_entrada(&self, id: &str, chave: &[u8]) -> Result<(), Recusa> {
        if !chave_valida(chave) {
            return Err(Recusa::Invalido("Chave inválida.".into()));
        }
        let _vez = self.minha_vez();
        let p = self.pasta_de_entrada(id)?;
        fs::create_dir_all(&p)?;
        Ok(gravar(&p.join(CHAVE), chave)?)
    }

    pub fn desligar_entrada(&self, id: &str) -> Result<(), Recusa> {
        let _vez = self.minha_vez();
        match fs::remove_dir_all(self.pasta_de_entrada(id)?) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }

    /// A chave pública e o que espera por conferência, do mais antigo ao mais novo.
    pub fn entrada(&self, id: &str) -> Result<(Option<Vec<u8>>, Vec<Item>), Recusa> {
        let p = self.pasta_de_entrada(id)?;
        let chave = fs::read(p.join(CHAVE)).ok().filter(|b| chave_valida(b));
        let mut itens = vec![];
        for id in nomes(&p)?.into_iter().filter(|n| item_valido(n)) {
            // Outro aparelho pode ter acabado de tratar este.
            let Ok(m) = fs::metadata(p.join(&id)) else { continue };
            if m.len() > 0 {
                let ms = m.modified()?.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
                itens.push(Item { id, ms });
            }
        }
        itens.sort_by(|a, b| (a.ms, &a.id).cmp(&(b.ms, &b.id)));
        Ok((chave, itens))
    }

    pub fn ler_item(&self, id: &str, item: &str) -> Result<Vec<u8>, Recusa> {
        let b = fs::read(self.item(id, item)?).map_err(ausente)?;
        if b.is_empty() {
            return Err(Recusa::NaoExiste);
        }
        Ok(b)
    }

    /// Devolve `false` se a mesma mensagem já tinha chegado, mesmo que ela já tenha sido tratada.
    pub fn receber_item(&self, id: &str, item: &str, bytes: &[u8]) -> Result<bool, Recusa> {
        let destino = self.item(id, item)?;
        if bytes.len() <= MENOR || !bytes.starts_with(b"BGE1") {
            return Err(Recusa::Invalido("O item não está cifrado para este cofre.".into()));
        }
        let _vez = self.minha_vez();
        let (chave, itens) = self.entrada(id)?;
        let Some(chave) = chave else { return Err(Recusa::NaoExiste) };
        if Sha256::digest(&chave)[..8] != bytes[4..12] {
            // Quem mandou usou uma chave antiga: basta buscar a atual e cifrar de novo.
            return Err(Recusa::Mudou("chave".into()));
        }
        if destino.exists() {
            return Ok(false);
        }
        if itens.len() >= MAIS_ITENS {
            return Err(Recusa::Invalido(
                "A caixa de entrada está cheia. Abra o app e confira o que já chegou.".into(),
            ));
        }
        gravar(&destino, bytes)?;
        self.esquecer(id)?;
        Ok(true)
    }

    pub fn tratar_item(&self, id: &str, item: &str) -> Result<(), Recusa> {
        let p = self.item(id, item)?;
        let _vez = self.minha_vez();
        if !p.exists() {
            return Err(Recusa::NaoExiste);
        }
        Ok(gravar(&p, b"")?)
    }

    fn esquecer(&self, id: &str) -> Result<(), Recusa> {
        let p = self.pasta_de_entrada(id)?;
        let limite = SystemTime::now() - LEMBRAR;
        for n in nomes(&p)?.iter().filter(|n| item_valido(n)) {
            let m = fs::metadata(p.join(n))?;
            if m.len() == 0 && m.modified()? < limite {
                // Sobrar uma marca velha não é falha.
                let _ = fs::remove_file(p.join(n));
            }
        }
        Ok(())
    }
}
