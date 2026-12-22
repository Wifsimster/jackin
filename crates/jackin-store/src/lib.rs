//! Sessions enregistrées. Aucun secret ici : ils vont dans le coffre de Windows.

mod mobaxterm;

use std::{
    fs, io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub use mobaxterm::{Imported, parse as parse_mobaxterm};

const VERSION: u32 = 1;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("Accès à {path} impossible : {source}")]
    Io { path: String, source: io::Error },
    #[error("{path} est illisible et n'a pas été modifié : {reason}")]
    Corrupt { path: String, reason: String },
    #[error("{0} vient d'une version plus récente de JackIn et n'a pas été modifié")]
    TooRecent(String),
    #[error("Encodage des sessions impossible : {0}")]
    Encode(#[from] toml::ser::Error),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Auth {
    Password,
    Key { path: String },
    Agent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hop {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub auth: Auth,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedSession {
    /// Vide pour une session pas encore enregistrée.
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    /// Du dossier le plus haut au plus profond.
    #[serde(default)]
    pub folder: Vec<String>,
    #[serde(flatten)]
    pub target: Hop,
    #[serde(default)]
    pub jumps: Vec<Hop>,
}

#[derive(Default, Serialize, Deserialize)]
struct File {
    version: u32,
    #[serde(default)]
    sessions: Vec<SavedSession>,
}

pub struct Store {
    path: PathBuf,
    sessions: Vec<SavedSession>,
}

impl Store {
    pub fn open(path: PathBuf) -> Result<Self, Error> {
        let shown = path.display().to_string();
        let text = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                return Ok(Self {
                    path,
                    sessions: Vec::new(),
                });
            }
            Err(source) => {
                return Err(Error::Io {
                    path: shown,
                    source,
                });
            }
        };
        #[derive(Deserialize)]
        struct Header {
            version: u32,
        }
        let corrupt = |e: toml::de::Error| Error::Corrupt {
            path: shown.clone(),
            reason: e.message().into(),
        };
        // La version d'abord : un format futur ne doit pas passer pour un fichier abîmé.
        if toml::from_str::<Header>(&text).map_err(corrupt)?.version > VERSION {
            return Err(Error::TooRecent(shown));
        }
        let file: File = toml::from_str(&text).map_err(corrupt)?;
        Ok(Self {
            path,
            sessions: file.sessions,
        })
    }

    pub fn sessions(&self) -> &[SavedSession] {
        &self.sessions
    }

    /// Ajoute ou remplace. Une session sans identifiant qui existe déjà à l'identique est réutilisée.
    pub fn save(&mut self, mut session: SavedSession) -> Result<SavedSession, Error> {
        if session.id.is_empty() {
            if let Some(known) = self.sessions.iter().find(|s| same(s, &session)) {
                return Ok(known.clone());
            }
            session.id = new_id();
        }
        let mut sessions = self.sessions.clone();
        match sessions.iter_mut().find(|s| s.id == session.id) {
            Some(slot) => *slot = session.clone(),
            None => sessions.push(session.clone()),
        }
        self.replace(sessions)?;
        Ok(session)
    }

    pub fn delete(&mut self, id: &str) -> Result<Option<SavedSession>, Error> {
        let mut sessions = self.sessions.clone();
        let Some(index) = sessions.iter().position(|s| s.id == id) else {
            return Ok(None);
        };
        let removed = sessions.remove(index);
        self.replace(sessions)?;
        Ok(Some(removed))
    }

    /// Ajoute les sessions absentes et retourne leur nombre : réimporter ne crée pas de doublons.
    pub fn import(&mut self, imported: Vec<SavedSession>) -> Result<usize, Error> {
        let mut sessions = self.sessions.clone();
        for mut session in imported {
            if !sessions.iter().any(|s| same(s, &session)) {
                session.id = new_id();
                sessions.push(session);
            }
        }
        let added = sessions.len() - self.sessions.len();
        if added > 0 {
            self.replace(sessions)?;
        }
        Ok(added)
    }

    /// La mémoire ne change que si le disque a suivi.
    fn replace(&mut self, sessions: Vec<SavedSession>) -> Result<(), Error> {
        let file = File {
            version: VERSION,
            sessions,
        };
        write(&self.path, &toml::to_string_pretty(&file)?).map_err(|source| Error::Io {
            path: self.path.display().to_string(),
            source,
        })?;
        self.sessions = file.sessions;
        Ok(())
    }
}

fn new_id() -> String {
    Uuid::new_v4().to_string()
}

fn same(a: &SavedSession, b: &SavedSession) -> bool {
    a.name == b.name && a.folder == b.folder && a.target == b.target && a.jumps == b.jumps
}

/// Écrit à côté puis remplace d'un coup : une coupure ne laisse jamais un fichier à moitié écrit.
/// La version précédente reste dans `.bak`.
fn write(path: &Path, text: &str) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let temporary = path.with_extension("tmp");
    let mut file = fs::File::create(&temporary)?;
    io::Write::write_all(&mut file, text.as_bytes())?;
    file.sync_all()?;
    drop(file);
    if path.exists() {
        fs::copy(path, path.with_extension("bak"))?;
    }
    fs::rename(temporary, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(name: &str, host: &str) -> SavedSession {
        SavedSession {
            id: String::new(),
            name: name.into(),
            folder: vec!["Prod".into(), "Web".into()],
            target: Hop {
                host: host.into(),
                port: 2222,
                user: "bob".into(),
                auth: Auth::Key {
                    path: r"C:\Users\bob\.ssh\id_ed25519".into(),
                },
            },
            jumps: vec![Hop {
                host: "bastion".into(),
                port: 22,
                user: "bob".into(),
                auth: Auth::Agent,
            }],
        }
    }

    #[test]
    fn sessions_survive_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nouveau").join("sessions.toml");
        let mut store = Store::open(path.clone()).unwrap();
        let mut saved = store.save(session("démo", "10.0.0.12")).unwrap();
        assert!(!saved.id.is_empty());
        assert_eq!(
            Store::open(path.clone()).unwrap().sessions(),
            [saved.clone()]
        );

        saved.name = "autre".into();
        store.save(saved.clone()).unwrap();
        assert_eq!(
            Store::open(path.clone()).unwrap().sessions(),
            [saved.clone()]
        );

        assert_eq!(store.delete(&saved.id).unwrap(), Some(saved));
        assert!(Store::open(path).unwrap().sessions().is_empty());
    }

    #[test]
    fn identical_sessions_are_not_duplicated() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(dir.path().join("s.toml")).unwrap();
        let first = store.save(session("a", "a")).unwrap();
        assert_eq!(store.save(session("a", "a")).unwrap().id, first.id);
        let import = vec![session("a", "a"), session("b", "b"), session("b", "b")];
        assert_eq!(store.import(import.clone()).unwrap(), 1);
        assert_eq!(store.import(import).unwrap(), 0);
        assert_eq!(store.sessions().len(), 2);
    }

    #[test]
    fn unreadable_files_are_reported_and_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.toml");
        fs::write(&path, "version = 1\n[[sessions]").unwrap();
        assert!(matches!(
            Store::open(path.clone()),
            Err(Error::Corrupt { .. })
        ));
        fs::write(&path, "version = 2\nautre = true").unwrap();
        assert!(matches!(Store::open(path), Err(Error::TooRecent(_))));
    }
}
