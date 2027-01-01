//! Cofres guardados pelo servidor: uma pasta por cofre, um arquivo cifrado por versão.
//! Aqui não existe senha nem chave; só o cabeçalho em claro do arquivo é lido.
use cofre::bgm;
use nucleo::versoes::{civil, dispensaveis, ordenar, Versao};
use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
};

const TEMPORARIO: &str = ".gravando";
const APAGANDO: &str = ".apagando-";

#[derive(Debug)]
pub enum Recusa {
    Invalido(String),
    NaoExiste,
    /// Outro aparelho gravou antes. Traz a versão mais nova.
    Mudou(String),
    Falha(io::Error),
}

impl From<io::Error> for Recusa {
    fn from(e: io::Error) -> Self {
        Recusa::Falha(e)
    }
}

pub struct Resumo {
    pub id: String,
    pub nome: String,
    pub versao: String,
}

pub struct Guarda {
    dados: PathBuf,
    /// Pasta fora do Docker, com uma cópia de cada versão.
    copias: Option<PathBuf>,
    vez: Mutex<()>,
}

fn invalido<T>(m: &str) -> Result<T, Recusa> {
    Err(Recusa::Invalido(m.into()))
}

/// Só aceita o formato exato que o app gera, então nome nenhum sai da pasta.
pub fn id_valido(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => matches!(b, b'0'..=b'9' | b'a'..=b'f'),
        })
}

fn versao_valida(nome: &str) -> Result<Versao, Recusa> {
    match Versao::ler(nome) {
        Some(v) if Versao::nova(v.seq, v.ms).nome == nome && v.ms >= 0 => Ok(v),
        _ => invalido("Nome de versão inválido."),
    }
}

/// Grava ao lado, confere e só então troca o nome: uma queda no meio não deixa arquivo pela metade.
pub(crate) fn gravar(destino: &Path, bytes: &[u8]) -> io::Result<()> {
    let pasta = destino.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let temporario = pasta.join(TEMPORARIO);
    let r = (|| {
        let mut f = File::create(&temporario)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        if fs::read(&temporario)? != bytes {
            return Err(io::Error::other("o arquivo gravado não passou na conferência"));
        }
        fs::rename(&temporario, destino)
    })();
    if r.is_err() {
        let _ = fs::remove_file(&temporario);
    }
    r?;
    // Sem isto, a troca de nome pode se perder numa queda de energia. Nem toda pasta do Windows aceita.
    let _ = File::open(pasta).and_then(|d| d.sync_all());
    Ok(())
}

pub(crate) fn nomes(pasta: &Path) -> io::Result<Vec<String>> {
    match fs::read_dir(pasta) {
        Ok(l) => l.map(|e| Ok(e?.file_name().to_string_lossy().into_owned())).collect(),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e),
    }
}

/// Nome da pessoa sem nada que o Windows recuse em pasta.
fn nome_de_pasta(nome: &str) -> String {
    let limpo: String = nome
        .chars()
        .map(|c| if c.is_alphanumeric() || "-_".contains(c) { c } else { ' ' })
        .take(40)
        .collect();
    let limpo = limpo.split_whitespace().collect::<Vec<_>>().join(" ");
    if limpo.is_empty() {
        "Cofre".into()
    } else {
        limpo
    }
}

/// "2026-12-24 03h12 - 0000000042-1766500000000.bgm", na hora de quem usa.
fn nome_da_copia(v: &Versao, fuso: i64) -> String {
    format!("{} - {}", quando(v, fuso), v.nome)
}

/// "2026-12-24 03h12", na hora de quem usa.
fn quando(v: &Versao, fuso: i64) -> String {
    let minutos = v.ms.div_euclid(60_000) + fuso;
    let (ano, mes, dia) = civil(minutos.div_euclid(1440));
    let hoje = minutos.rem_euclid(1440);
    format!("{ano:04}-{mes:02}-{dia:02} {:02}h{:02}", hoje / 60, hoje % 60)
}

/// O fim do nome da cópia é o nome da versão.
fn versao_da_copia(nome: &str) -> Option<Versao> {
    Versao::ler(nome.rsplit_once(" - ")?.1)
}

impl Guarda {
    pub fn nova(dados: PathBuf, copias: Option<PathBuf>) -> io::Result<Self> {
        fs::create_dir_all(&dados)?;
        // Termina exclusões interrompidas.
        for n in nomes(&dados)?.iter().filter(|n| n.starts_with(APAGANDO)) {
            fs::remove_dir_all(dados.join(n))?;
        }
        Ok(Self {
            dados,
            copias,
            vez: Mutex::new(()),
        })
    }

    /// Uma mudança por vez: conferir a versão e gravar precisam ser um passo só.
    pub(crate) fn minha_vez(&self) -> MutexGuard<'_, ()> {
        self.vez.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(crate) fn pasta(&self, id: &str) -> Result<PathBuf, Recusa> {
        if id_valido(id) {
            Ok(self.dados.join(id))
        } else {
            invalido("Identificador de cofre inválido.")
        }
    }

    fn lista(&self, pasta: &Path) -> io::Result<Vec<Versao>> {
        let mut v: Vec<_> = nomes(pasta)?.iter().filter_map(|n| versao_valida(n).ok()).collect();
        ordenar(&mut v);
        Ok(v)
    }

    pub fn cofres(&self) -> io::Result<Vec<Resumo>> {
        let mut r = vec![];
        for id in nomes(&self.dados)?.into_iter().filter(|n| id_valido(n)) {
            let pasta = self.dados.join(&id);
            for v in self.lista(&pasta)? {
                // Uma versão ilegível não pode esconder o cofre.
                if let Some(cab) = fs::read(pasta.join(&v.nome)).ok().and_then(|b| Some(bgm::cabecalho(&b).ok()?.0)) {
                    r.push(Resumo {
                        id,
                        nome: cab.profile_name,
                        versao: v.nome,
                    });
                    break;
                }
            }
        }
        Ok(r)
    }

    /// Da mais nova para a mais antiga.
    pub fn versoes(&self, id: &str) -> Result<Vec<String>, Recusa> {
        let v = self.lista(&self.pasta(id)?)?;
        if v.is_empty() {
            return Err(Recusa::NaoExiste);
        }
        Ok(v.into_iter().map(|v| v.nome).collect())
    }

    pub fn ler(&self, id: &str, versao: &str) -> Result<Vec<u8>, Recusa> {
        let arquivo = self.pasta(id)?.join(versao_valida(versao)?.nome);
        fs::read(arquivo).map_err(|e| {
            if e.kind() == io::ErrorKind::NotFound {
                Recusa::NaoExiste
            } else {
                e.into()
            }
        })
    }

    /// Aceita só o que foi feito sobre a versão mais nova. `base` vazia é um cofre que ainda não está aqui.
    pub fn receber(&self, id: &str, versao: &str, base: &str, bytes: &[u8], fuso: i64) -> Result<(), Recusa> {
        let (pasta, v) = (self.pasta(id)?, versao_valida(versao)?);
        let (cab, _) = bgm::validar(bytes).map_err(|e| Recusa::Invalido(e.to_string()))?;
        if cab.backup_seq != v.seq {
            return invalido("O nome da versão não combina com o arquivo.");
        }
        let _vez = self.minha_vez();
        let lista = self.lista(&pasta)?;
        match lista.first() {
            None if !base.is_empty() => return Err(Recusa::NaoExiste),
            // O aparelho não recebeu a resposta da primeira vez e mandou de novo.
            Some(ultima) if ultima.nome == v.nome && fs::read(pasta.join(&v.nome))? == bytes => return Ok(()),
            Some(ultima) if ultima.nome != base || ultima.seq >= v.seq => return Err(Recusa::Mudou(ultima.nome.clone())),
            _ => {}
        }
        fs::create_dir_all(&pasta)?;
        gravar(&pasta.join(&v.nome), bytes)?;
        for nome in dispensaveis(&self.lista(&pasta)?, fuso) {
            // Sobrar um arquivo velho não é falha: a próxima gravação tenta de novo.
            let _ = fs::remove_file(pasta.join(nome));
        }
        Ok(())
    }

    /// Troca uma versão guardada pela mesma versão protegida com a senha ou a frase nova.
    pub fn reproteger(&self, id: &str, versao: &str, bytes: &[u8]) -> Result<(), Recusa> {
        let destino = self.pasta(id)?.join(versao_valida(versao)?.nome);
        let (novo, _) = bgm::validar(bytes).map_err(|e| Recusa::Invalido(e.to_string()))?;
        let _vez = self.minha_vez();
        let atual = self.ler(id, versao)?;
        let (antigo, _) = bgm::cabecalho(&atual).map_err(|e| Recusa::Invalido(e.to_string()))?;
        if (novo.backup_seq, &novo.created_at) != (antigo.backup_seq, &antigo.created_at) {
            return invalido("Não é a mesma versão.");
        }
        gravar(&destino, bytes)?;
        // A cópia de fora também não pode continuar abrindo com o segredo antigo.
        for (caminho, v) in self.copias_de(id)? {
            if v.nome == versao {
                gravar(&caminho, bytes)?;
            }
        }
        Ok(())
    }

    /// Apaga do servidor. As cópias da pasta de fora ficam, para um engano ter volta.
    pub fn apagar(&self, id: &str) -> Result<(), Recusa> {
        let pasta = self.pasta(id)?;
        let _vez = self.minha_vez();
        let fora = self.dados.join(format!("{APAGANDO}{id}"));
        match fs::rename(&pasta, &fora) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Err(Recusa::NaoExiste),
            r => Ok(r.and_then(|_| fs::remove_dir_all(fora))?),
        }
    }

    fn pasta_de_copias(&self, id: &str) -> io::Result<Option<PathBuf>> {
        let Some(raiz) = &self.copias else { return Ok(None) };
        let fim = format!(" ({})", &id[..8]);
        Ok(nomes(raiz)?.into_iter().find(|n| n.ends_with(&fim)).map(|n| raiz.join(n)))
    }

    /// Grava em `destino` a versão mais nova de cada cofre, para a pessoa levar. Devolve os arquivos gravados
    /// e os cofres que não deu para salvar.
    pub fn salvar(&self, destino: &Path, fuso: i64) -> io::Result<(Vec<String>, Vec<String>)> {
        let (mut salvos, mut falhas) = (vec![], vec![]);
        for id in nomes(&self.dados)?.into_iter().filter(|n| id_valido(n)) {
            let pasta = self.dados.join(&id);
            let lista = self.lista(&pasta)?;
            let inteira = lista.iter().find_map(|v| {
                let b = fs::read(pasta.join(&v.nome)).ok()?;
                let nome = bgm::validar(&b).ok()?.0.profile_name;
                Some((format!("{} ({}) {}.bgm", nome_de_pasta(&nome), &id[..8], quando(v, fuso)), b))
            });
            match inteira {
                Some((nome, b)) if gravar(&destino.join(&nome), &b).is_ok() => salvos.push(nome),
                // Uma pasta vazia não é um cofre.
                None if lista.is_empty() => {}
                _ => falhas.push(id),
            }
        }
        Ok((salvos, falhas))
    }

    fn copias_de(&self, id: &str) -> io::Result<Vec<(PathBuf, Versao)>> {
        let Some(pasta) = self.pasta_de_copias(id)? else { return Ok(vec![]) };
        Ok(nomes(&pasta)?
            .into_iter()
            .filter_map(|n| Some((pasta.join(&n), versao_da_copia(&n)?)))
            .collect())
    }

    /// Deixa a pasta de fora em dia. Ela segue a própria lista, e não a do servidor:
    /// se os dados do Docker se perderem, as cópias antigas continuam lá.
    pub fn copiar(&self, id: &str, fuso: i64) -> Result<(), Recusa> {
        let Some(raiz) = &self.copias else { return Ok(()) };
        let origem = self.pasta(id)?;
        let _vez = self.minha_vez();
        let aqui = self.lista(&origem)?;
        let Some(ultima) = aqui.first() else { return Err(Recusa::NaoExiste) };
        let la = self.copias_de(id)?;
        if la.iter().any(|(_, v)| v == ultima) {
            return Ok(());
        }
        let pasta = match self.pasta_de_copias(id)? {
            Some(p) => p,
            None => {
                let (cab, _) = bgm::cabecalho(&fs::read(origem.join(&ultima.nome))?)
                    .map(|(c, _)| (c, ()))
                    .map_err(|e| Recusa::Invalido(e.to_string()))?;
                raiz.join(format!("{} ({})", nome_de_pasta(&cab.profile_name), &id[..8]))
            }
        };
        fs::create_dir_all(&pasta)?;
        let faltam: Vec<_> = aqui.into_iter().filter(|v| !la.iter().any(|(_, x)| x == v)).collect();
        let todas: Vec<_> = la.iter().map(|(_, v)| v.clone()).chain(faltam.iter().cloned()).collect();
        let sobram = dispensaveis(&todas, fuso);
        for v in faltam.iter().filter(|v| !sobram.contains(&v.nome)) {
            gravar(&pasta.join(nome_da_copia(v, fuso)), &fs::read(origem.join(&v.nome))?)?;
        }
        for (caminho, _) in la.iter().filter(|(_, v)| sobram.contains(&v.nome)) {
            let _ = fs::remove_file(caminho);
        }
        Ok(())
    }
}
