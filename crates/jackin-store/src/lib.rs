//! Sessions enregistrées. Aucun secret ici : ils vont dans le coffre de Windows.

mod backups;
mod history;
mod mobaxterm;
mod ssh_config;

use std::{
    collections::HashSet,
    fs, io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use backups::Backups;
pub use backups::{Backup, Reason};
pub use history::{Action, Ending, Entry, History};
pub use mobaxterm::{Imported, parse as parse_mobaxterm};
pub use ssh_config::read as read_ssh_config;

/// Une JackIn qui ne connaît que la 1 ouvrirait une session RDP en SSH, puis perdrait ses réglages.
const VERSION: u32 = 2;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("Accès à {path} impossible : {source}")]
    Io { path: String, source: io::Error },
    #[error("{path} est illisible et n'a pas été modifié : {reason}")]
    Corrupt { path: String, reason: String },
    #[error("{0} vient d'une version plus récente de JackIn et n'a pas été modifié")]
    TooRecent(String),
    #[error("Le dossier « {0} » existe déjà à cet endroit")]
    FolderExists(String),
    #[error("Cette sauvegarde n'existe plus")]
    UnknownBackup,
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

/// Ce qu'une session du Bureau à distance a de plus.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rdp {
    /// Le serveur vérifie le mot de passe avant d'ouvrir l'écran.
    pub nla: bool,
    /// Lancé à la place du bureau ; vide pour le bureau.
    #[serde(default)]
    pub program: String,
    /// Le texte copié passe d'un côté à l'autre.
    #[serde(default = "shared")]
    pub clipboard: bool,
}

/// Les sessions d'avant ce réglage partagent le presse-papiers, comme les nouvelles.
fn shared() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedSession {
    /// Vide pour une session pas encore enregistrée.
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    /// Nom choisi dans l'interface ; vide pour l'icône par défaut.
    #[serde(default)]
    pub icon: String,
    /// Du dossier le plus haut au plus profond.
    #[serde(default)]
    pub folder: Vec<String>,
    /// Place dans son dossier ; absente, l'élément suit ceux qui en ont une.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position: Option<u32>,
    #[serde(flatten)]
    pub target: Hop,
    #[serde(default)]
    pub jumps: Vec<Hop>,
    /// Absent pour une session SSH.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rdp: Option<Rdp>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Folder {
    /// Du dossier le plus haut à celui-ci.
    pub path: Vec<String>,
    #[serde(default)]
    pub icon: String,
    /// Comme celle d'une session, avec qui elle se partage le niveau.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position: Option<u32>,
}

/// Une session par son identifiant, ou un dossier par son chemin.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Item {
    Session(String),
    Folder(Vec<String>),
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub(crate) struct File {
    version: u32,
    #[serde(default)]
    folders: Vec<Folder>,
    #[serde(default)]
    sessions: Vec<SavedSession>,
}

impl File {
    /// Sans session RDP, le fichier reste lisible par les versions précédentes.
    fn stamp(&mut self) {
        let is_first = self.sessions.iter().all(|s| s.rdp.is_none());
        self.version = if is_first { 1 } else { VERSION };
    }

    /// Chaque dossier cité par une session existe une seule fois, avec ses parents.
    fn complete(&mut self) {
        let folders = self.folders.iter().map(|f| &f.path);
        let cited: Vec<Folder> = folders
            .chain(self.sessions.iter().map(|s| &s.folder))
            .flat_map(|path| (1..=path.len()).map(|depth| path[..depth].to_vec()))
            .map(|path| Folder {
                path,
                icon: String::new(),
                position: None,
            })
            .collect();
        self.folders.extend(cited);
        let mut seen = HashSet::new();
        self.folders.retain(|f| seen.insert(f.path.clone()));
    }

    /// Déplace le contenu d'un dossier, sous-dossiers compris.
    fn rebase(&mut self, from: &[String], to: &[String]) {
        let folders = self.folders.iter_mut().map(|f| &mut f.path);
        for path in folders.chain(self.sessions.iter_mut().map(|s| &mut s.folder)) {
            if let Some(rest) = path.strip_prefix(from) {
                *path = [to, rest].concat();
            }
        }
    }

    /// Échoue si la place est prise. Un dossier ne va pas dans lui-même.
    fn move_folder(&mut self, from: &[String], to: &[String]) -> Result<(), Error> {
        if to.starts_with(from) {
            return Ok(());
        }
        self.check_free(to)?;
        self.rebase(from, to);
        if parent(from) != parent(to) {
            self.place(&Item::Folder(to.to_vec()), None);
        }
        Ok(())
    }

    /// Ajoute les sessions absentes et retourne leur nombre.
    fn add(&mut self, sessions: impl IntoIterator<Item = SavedSession>) -> usize {
        let before = self.sessions.len();
        for mut session in sessions {
            if !self.sessions.iter().any(|s| same(s, &session)) {
                session.id = new_id();
                self.sessions.push(session);
            }
        }
        self.sessions.len() - before
    }

    fn check_free(&self, path: &[String]) -> Result<(), Error> {
        if self.folders.iter().any(|f| f.path == path) {
            let name = path.last().cloned().unwrap_or_default();
            return Err(Error::FolderExists(name));
        }
        Ok(())
    }

    fn place(&mut self, item: &Item, position: Option<u32>) {
        let slot = match item {
            Item::Session(id) => {
                let session = self.sessions.iter_mut().find(|s| s.id == *id);
                session.map(|s| &mut s.position)
            }
            Item::Folder(path) => {
                let folder = self.folders.iter_mut().find(|f| f.path == *path);
                folder.map(|f| &mut f.position)
            }
        };
        if let Some(slot) = slot {
            *slot = position;
        }
    }
}

pub struct Store {
    path: PathBuf,
    file: File,
}

impl Store {
    pub fn open(path: PathBuf) -> Result<Self, Error> {
        let file = read_file(&path)?.unwrap_or_default();
        Ok(Self { path, file })
    }

    /// Copies du fichier `path`, de la plus récente à la plus ancienne, même s'il est illisible.
    pub fn backups(path: &Path) -> Result<Vec<Backup>, Error> {
        Backups::beside(path).list()
    }

    /// Remplace tout par une copie. L'état actuel est lui-même gardé.
    pub fn restore(&mut self, backup: &str) -> Result<(), Error> {
        let file = Backups::beside(&self.path).read(backup)?;
        self.replace_after(Reason::Precaution, file)
    }

    /// Repart d'une copie quand le fichier est illisible. Il est mis de côté, jamais effacé.
    pub fn recover(path: PathBuf, backup: &str) -> Result<Self, Error> {
        let file = Backups::beside(&path).read(backup)?;
        let aside = (1..)
            .map(|n| path.with_extension(format!("illisible-{n}.toml")))
            .find(|aside| !aside.exists())
            .expect("un nom est toujours libre");
        let failed = |source| Error::Io {
            path: path.display().to_string(),
            source,
        };
        if path.exists() {
            fs::rename(&path, aside).map_err(failed)?;
        }
        let mut store = Self {
            path,
            file: File::default(),
        };
        store.replace(file)?;
        Ok(store)
    }

    /// Écrit les sessions et les dossiers dans un fichier que `import_file` relit. Sans secret.
    pub fn export(&self, path: &Path) -> Result<(), Error> {
        let mut file = self.file.clone();
        file.stamp();
        write_new(path, &toml::to_string_pretty(&file)?).map_err(|source| Error::Io {
            path: path.display().to_string(),
            source,
        })
    }

    /// Ajoute ce qui manque d'un export. Retourne le nombre de sessions ajoutées et trouvées.
    pub fn import_file(&mut self, path: &Path) -> Result<(usize, usize), Error> {
        let imported = read_file(path)?.unwrap_or_default();
        let found = imported.sessions.len();
        // L'ordre choisi à la main ne vaut que dans une bibliothèque vierge.
        let is_new = self.file.sessions.is_empty() && self.file.folders.is_empty();
        let place = |position: Option<u32>| position.filter(|_| is_new);
        let mut file = self.file.clone();
        for folder in imported.folders {
            if file.check_free(&folder.path).is_ok() {
                file.folders.push(Folder {
                    position: place(folder.position),
                    ..folder
                });
            }
        }
        let sessions = imported.sessions.into_iter().map(|session| SavedSession {
            position: place(session.position),
            ..session
        });
        let added = file.add(sessions);
        if added > 0 || file.folders.len() > self.file.folders.len() {
            self.replace_after(Reason::Precaution, file)?;
        }
        Ok((added, found))
    }

    pub fn sessions(&self) -> &[SavedSession] {
        &self.file.sessions
    }

    /// Tous les dossiers, y compris vides.
    pub fn folders(&self) -> &[Folder] {
        &self.file.folders
    }

    /// Ajoute ou remplace. Une session sans identifiant qui existe déjà à l'identique est réutilisée.
    pub fn save(&mut self, mut session: SavedSession) -> Result<SavedSession, Error> {
        if session.id.is_empty() {
            match self.file.sessions.iter().find(|s| same(s, &session)) {
                Some(known) if session.icon.is_empty() => return Ok(known.clone()),
                Some(known) => session.id.clone_from(&known.id),
                None => session.id = new_id(),
            }
        }
        let mut file = self.file.clone();
        match file.sessions.iter_mut().find(|s| s.id == session.id) {
            Some(slot) => {
                session.position = slot.position.filter(|_| slot.folder == session.folder);
                *slot = session.clone();
            }
            None => {
                session.position = None;
                file.sessions.push(session.clone());
            }
        }
        self.replace(file)?;
        Ok(session)
    }

    pub fn delete(&mut self, id: &str) -> Result<Option<SavedSession>, Error> {
        let mut file = self.file.clone();
        let Some(index) = file.sessions.iter().position(|s| s.id == id) else {
            return Ok(None);
        };
        let removed = file.sessions.remove(index);
        self.replace_after(Reason::Precaution, file)?;
        Ok(Some(removed))
    }

    /// Crée un dossier, ou renomme et déplace celui qui se trouvait à `from`, avec son contenu.
    pub fn save_folder(&mut self, from: Option<&[String]>, folder: Folder) -> Result<(), Error> {
        let mut file = self.file.clone();
        match from {
            Some(from) => file.move_folder(from, &folder.path)?,
            None => file.check_free(&folder.path)?,
        }
        match file.folders.iter_mut().find(|f| f.path == folder.path) {
            Some(known) => known.icon = folder.icon,
            None => file.folders.push(Folder {
                position: None,
                ..folder
            }),
        }
        self.replace(file)
    }

    /// Met une session ou un dossier dans `folder`. `order` est l'ordre voulu pour tout ce
    /// niveau, l'arrivant compris ; vide, le niveau garde le sien.
    pub fn move_item(
        &mut self,
        item: &Item,
        folder: &[String],
        order: &[Item],
    ) -> Result<(), Error> {
        let mut file = self.file.clone();
        match item {
            Item::Session(id) => {
                if let Some(session) = file.sessions.iter_mut().find(|s| s.id == *id) {
                    session.folder = folder.to_vec();
                }
                file.place(item, None);
            }
            Item::Folder(from) => {
                let to = [folder, from.last().map_or(&[], std::slice::from_ref)].concat();
                file.move_folder(from, &to)?;
                file.place(&Item::Folder(to), None);
            }
        }
        for (position, item) in (0..).zip(order) {
            file.place(item, Some(position));
        }
        self.replace(file)
    }

    /// Le contenu remonte d'un niveau avec `keep_content`, sinon il est supprimé.
    /// Retourne les sessions supprimées.
    pub fn delete_folder(
        &mut self,
        path: &[String],
        keep_content: bool,
    ) -> Result<Vec<SavedSession>, Error> {
        let Some(above) = parent(path) else {
            return Ok(Vec::new());
        };
        let mut file = self.file.clone();
        let mut removed = Vec::new();
        if keep_content {
            file.folders.retain(|f| f.path != path);
            // Les positions de ce niveau ne valent rien dans celui du dessus.
            for folder in &mut file.folders {
                if parent(&folder.path) == Some(path) {
                    folder.position = None;
                }
            }
            for session in &mut file.sessions {
                if session.folder == path {
                    session.position = None;
                }
            }
            file.rebase(path, above);
        } else {
            file.folders.retain(|f| !f.path.starts_with(path));
            (removed, file.sessions) = file
                .sessions
                .into_iter()
                .partition(|s| s.folder.starts_with(path));
        }
        self.replace_after(Reason::Precaution, file)?;
        Ok(removed)
    }

    /// Ajoute les sessions absentes et retourne leur nombre : réimporter ne crée pas de doublons.
    pub fn import(&mut self, imported: Vec<SavedSession>) -> Result<usize, Error> {
        let mut file = self.file.clone();
        let added = file.add(imported);
        if added > 0 {
            self.replace_after(Reason::Precaution, file)?;
        }
        Ok(added)
    }

    fn replace(&mut self, file: File) -> Result<(), Error> {
        self.replace_after(Reason::Daily, file)
    }

    /// La mémoire ne change que si le disque a suivi, et rien n'est remplacé sans copie.
    fn replace_after(&mut self, reason: Reason, mut file: File) -> Result<(), Error> {
        Backups::beside(&self.path).keep(&self.file, reason)?;
        file.stamp();
        file.complete();
        write(&self.path, &toml::to_string_pretty(&file)?).map_err(|source| Error::Io {
            path: self.path.display().to_string(),
            source,
        })?;
        self.file = file;
        Ok(())
    }
}

fn parent(path: &[String]) -> Option<&[String]> {
    path.split_last().map(|(_, parent)| parent)
}

fn new_id() -> String {
    Uuid::new_v4().to_string()
}

fn same(a: &SavedSession, b: &SavedSession) -> bool {
    a.name == b.name
        && a.folder == b.folder
        && a.target == b.target
        && a.jumps == b.jumps
        && a.rdp == b.rdp
}

/// `None` si le fichier n'existe pas.
fn read_file(path: &Path) -> Result<Option<File>, Error> {
    let shown = path.display().to_string();
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        // Un fichier coupé ou écrasé n'est souvent même plus du texte.
        Err(e) if e.kind() == io::ErrorKind::InvalidData => {
            return Err(Error::Corrupt {
                path: shown,
                reason: "ce n'est pas du texte".into(),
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
    let mut file: File = toml::from_str(&text).map_err(corrupt)?;
    file.complete();
    Ok(Some(file))
}

/// Garde aussi la version précédente dans `.bak`.
fn write(path: &Path, text: &str) -> io::Result<()> {
    if path.exists() {
        fs::copy(path, path.with_extension("bak"))?;
    }
    write_new(path, text)
}

/// Écrit à côté puis remplace d'un coup : une coupure ne laisse jamais un fichier à moitié écrit.
fn write_new(path: &Path, text: &str) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let temporary = path.with_extension("tmp");
    let mut file = fs::File::create(&temporary)?;
    io::Write::write_all(&mut file, text.as_bytes())?;
    file.sync_all()?;
    drop(file);
    fs::rename(temporary, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn path(text: &str) -> Vec<String> {
        text.split('/').map(Into::into).collect()
    }

    fn folder(text: &str, icon: &str) -> Folder {
        Folder {
            path: path(text),
            icon: icon.into(),
            position: None,
        }
    }

    /// Dossiers et sessions relus du disque, triés : `Prod:icône`, `Prod/web`.
    fn content(store: &Store) -> (Vec<String>, Vec<String>) {
        let store = Store::open(store.path.clone()).unwrap();
        let folders = store.folders().iter();
        let mut folders: Vec<_> = folders
            .map(|f| format!("{}:{}", f.path.join("/"), f.icon))
            .collect();
        let sessions = store.sessions().iter();
        let mut sessions: Vec<_> = sessions
            .map(|s| {
                [&s.folder[..], std::slice::from_ref(&s.name)]
                    .concat()
                    .join("/")
            })
            .collect();
        folders.sort();
        sessions.sort();
        (folders, sessions)
    }

    fn session(name: &str, host: &str) -> SavedSession {
        SavedSession {
            id: String::new(),
            name: name.into(),
            icon: String::new(),
            folder: path("Prod/Web"),
            position: None,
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
            rdp: None,
        }
    }

    #[test]
    fn only_rdp_sessions_raise_the_file_version() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sessions.toml");
        let mut store = Store::open(path.clone()).unwrap();
        store.save(session("web", "10.0.0.12")).unwrap();
        let text = || fs::read_to_string(&path).unwrap();
        assert!(text().starts_with("version = 1\n") && !text().contains("rdp"));

        let desktop = SavedSession {
            rdp: Some(Rdp {
                nla: false,
                program: "psm /u bob /a win /c PSM-RDP".into(),
                clipboard: false,
            }),
            jumps: Vec::new(),
            ..session("bureau", "10.0.0.13")
        };
        let saved = store.save(desktop).unwrap();
        assert!(text().starts_with("version = 2\n"));
        assert_eq!(Store::open(path.clone()).unwrap().sessions()[1], saved);
        // Une session de la 0.10.0, sans ce réglage.
        fs::write(&path, text().replace("clipboard = false\n", "")).unwrap();
        let old = Store::open(path.clone()).unwrap().sessions()[1].rdp.clone();
        assert!(old.unwrap().clipboard);
        store.delete(&saved.id).unwrap();
        assert!(text().starts_with("version = 1\n"));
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
    fn a_deleted_folder_comes_back_after_other_changes() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("s.toml");
        let mut store = Store::open(file.clone()).unwrap();
        store.save(session("web", "h")).unwrap();
        store.delete_folder(&path("Prod"), false).unwrap();
        let mut other = session("autre", "x");
        other.folder.clear();
        store.save(other).unwrap();

        let backups = Store::backups(&file).unwrap();
        let before = backups.iter().find(|b| b.sessions == 1).unwrap();
        store.restore(&before.id).unwrap();
        assert_eq!(content(&store).1, ["Prod/Web/web"]);
        // Restaurer se défait aussi.
        let undo = &Store::backups(&file).unwrap()[0];
        store.restore(&undo.id).unwrap();
        assert_eq!(content(&store).1, ["autre"]);
    }

    #[test]
    fn an_unreadable_file_is_set_aside() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("s.toml");
        let mut store = Store::open(file.clone()).unwrap();
        store.save(session("web", "h")).unwrap();
        store.save(session("base", "b")).unwrap();
        fs::write(&file, [0xff, 0xfe, 0, 0]).unwrap();
        assert!(matches!(
            Store::open(file.clone()),
            Err(Error::Corrupt { .. })
        ));
        let backups = Store::backups(&file).unwrap();
        let store = Store::recover(file.clone(), &backups[0].id).unwrap();
        assert_eq!(content(&store).1, ["Prod/Web/web"]);
        let aside = dir.path().join("s.illisible-1.toml");
        assert_eq!(fs::read(aside).unwrap(), [0xff, 0xfe, 0, 0]);
    }

    #[test]
    fn an_export_is_complete_and_adds_no_duplicates() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(dir.path().join("s.toml")).unwrap();
        let web = store.save(session("web", "h")).unwrap();
        store.save_folder(None, folder("Vide", "box")).unwrap();
        store
            .move_item(&Item::Session(web.id), &path("Vide"), &[])
            .unwrap();
        let export = dir.path().join("export.toml");
        store.export(&export).unwrap();

        let mut other = Store::open(dir.path().join("autre").join("s.toml")).unwrap();
        assert_eq!(other.import_file(&export).unwrap(), (1, 1));
        assert_eq!(content(&other), content(&store));
        assert_eq!(other.import_file(&export).unwrap(), (0, 1));
        assert_eq!(content(&other), content(&store));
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
    fn an_icon_is_kept_without_making_a_session_different() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(dir.path().join("s.toml")).unwrap();
        let first = store.save(session("a", "a")).unwrap();
        let mut again = session("a", "a");
        again.icon = "database".into();
        assert_eq!(store.save(again).unwrap().id, first.id);
        assert_eq!(store.import(vec![session("a", "a")]).unwrap(), 0);
        assert_eq!(store.save(session("a", "a")).unwrap().icon, "database");
        assert_eq!(store.sessions().len(), 1);
    }

    #[test]
    fn folders_come_from_older_files_and_outlive_their_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("s.toml");
        let older = "version = 1\n[[sessions]]\nid = \"1\"\nname = \"web\"\n\
                     folder = [\"Prod\", \"Web\"]\nhost = \"h\"\nport = 22\nuser = \"u\"\n\
                     [sessions.auth]\nkind = \"agent\"\n";
        fs::write(&file, older).unwrap();
        let mut store = Store::open(file).unwrap();
        assert_eq!(
            store.folders(),
            [folder("Prod", ""), folder("Prod/Web", "")]
        );
        store.delete("1").unwrap();
        assert_eq!(content(&store).0, ["Prod/Web:", "Prod:"]);
    }

    #[test]
    fn a_folder_moves_with_its_content() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(dir.path().join("s.toml")).unwrap();
        store.save(session("a", "a")).unwrap();
        store.save_folder(None, folder("Client/Vide", "")).unwrap();
        // « Production » commence comme « Prod » sans être dedans.
        store.save_folder(None, folder("Production", "")).unwrap();

        store
            .save_folder(Some(&path("Prod/Web")), folder("Prod/Web", "globe"))
            .unwrap();
        store
            .save_folder(Some(&path("Prod")), folder("Client/Prod", "server"))
            .unwrap();
        let (folders, sessions) = content(&store);
        assert_eq!(
            folders,
            [
                "Client/Prod/Web:globe",
                "Client/Prod:server",
                "Client/Vide:",
                "Client:",
                "Production:",
            ]
        );
        assert_eq!(sessions, ["Client/Prod/Web/a"]);

        for from in [None, Some(&path("Production")[..])] {
            assert!(matches!(
                store.save_folder(from, folder("Client/Vide", "")),
                Err(Error::FolderExists(name)) if name == "Vide"
            ));
        }
        assert_eq!(content(&store).0, folders);
    }

    #[test]
    fn a_deleted_folder_takes_its_content_or_leaves_it_to_its_parent() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(dir.path().join("s.toml")).unwrap();
        for (name, place) in [
            ("a", "Prod"),
            ("b", "Prod/Prod"),
            ("c", "Prod/Web"),
            ("d", "Test"),
        ] {
            let mut session = session(name, name);
            session.folder = path(place);
            store.save(session).unwrap();
        }
        assert_eq!(store.delete_folder(&path("Prod"), true).unwrap(), []);
        let (folders, sessions) = content(&store);
        assert_eq!(folders, ["Prod:", "Test:", "Web:"]);
        assert_eq!(sessions, ["Prod/b", "Test/d", "Web/c", "a"]);

        let removed = store.delete_folder(&path("Prod"), false).unwrap();
        assert_eq!(removed.len(), 1);
        assert_eq!(removed[0].name, "b");
        let (folders, sessions) = content(&store);
        assert_eq!(folders, ["Test:", "Web:"]);
        assert_eq!(sessions, ["Test/d", "Web/c", "a"]);
    }

    /// Éléments d'un niveau qui ont une position, dans l'ordre, relus du disque.
    fn placed(store: &Store, level: &[String]) -> Vec<String> {
        let store = Store::open(store.path.clone()).unwrap();
        let folders = store.folders().iter();
        let folders = folders
            .filter(|f| parent(&f.path) == Some(level))
            .map(|f| (f.position, f.path.last().unwrap().clone()));
        let sessions = store.sessions().iter();
        let sessions = sessions
            .filter(|s| s.folder == level)
            .map(|s| (s.position, s.name.clone()));
        let mut placed: Vec<_> = folders
            .chain(sessions)
            .filter(|(position, _)| position.is_some())
            .collect();
        placed.sort();
        placed.into_iter().map(|(_, name)| name).collect()
    }

    #[test]
    fn sessions_and_folders_keep_the_place_they_are_given() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(dir.path().join("s.toml")).unwrap();
        let [a, b, c] = [("a", "Prod"), ("b", "Prod"), ("c", "Test")].map(|(name, place)| {
            let mut session = session(name, name);
            session.folder = path(place);
            store.save(session).unwrap()
        });
        store.save_folder(None, folder("Prod/Web", "")).unwrap();
        let item = |session: &SavedSession| Item::Session(session.id.clone());
        let web = |place: &str| Item::Folder(path(place));
        let prod = path("Prod");

        // Une session venue d'ailleurs, puis un dossier, entre les autres.
        let order = [item(&b), item(&c), web("Prod/Web"), item(&a)];
        store.move_item(&item(&c), &prod, &order).unwrap();
        assert_eq!(placed(&store, &prod), ["b", "c", "Web", "a"]);

        // Modifier une session ou un dossier sur place ne le déplace pas.
        let mut edited = b.clone();
        edited.name = "b2".into();
        store.save(edited.clone()).unwrap();
        store
            .save_folder(Some(&path("Prod/Web")), folder("Prod/Site", "globe"))
            .unwrap();
        assert_eq!(placed(&store, &prod), ["b2", "c", "Site", "a"]);

        // Ailleurs, l'ancienne position ne vaut plus rien.
        edited.folder = path("Test");
        store.save(edited).unwrap();
        store.move_item(&web("Prod/Site"), &[], &[]).unwrap();
        assert!(placed(&store, &path("Test")).is_empty());
        assert!(placed(&store, &[]).is_empty());
        assert_eq!(content(&store).0, ["Prod:", "Site:globe", "Test:"]);
        store.delete_folder(&prod, true).unwrap();
        assert!(placed(&store, &[]).is_empty());
        assert_eq!(content(&store).1, ["Test/b2", "a", "c"]);
    }

    #[test]
    fn a_folder_never_moves_into_itself_or_over_another() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(dir.path().join("s.toml")).unwrap();
        store.save(session("a", "a")).unwrap();
        store.save_folder(None, folder("Test/Prod", "")).unwrap();
        let before = content(&store);
        let prod = Item::Folder(path("Prod"));
        store.move_item(&prod, &path("Prod/Web"), &[]).unwrap();
        assert_eq!(content(&store), before);
        assert!(matches!(
            store.move_item(&prod, &path("Test"), &[]),
            Err(Error::FolderExists(name)) if name == "Prod"
        ));
        assert_eq!(content(&store), before);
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
        fs::write(&path, "version = 3\nautre = true").unwrap();
        assert!(matches!(Store::open(path), Err(Error::TooRecent(_))));
    }
}
