//! Sessions enregistrées, vues par l'interface.

use std::{collections::BTreeMap, path::PathBuf, sync::Mutex};

use jackin_core::Secret;
use jackin_store::{
    Auth, Backup, Folder, Imported, Item, SavedSession, Store, parse_mobaxterm, read_ssh_config,
};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::{
    sessions::lock,
    system::{pick, pick_new},
    vault,
};

/// En erreur si le fichier n'a pas pu être lu : rien n'est alors écrit par-dessus.
pub struct Library {
    store: Mutex<Result<Store, String>>,
    path: Result<PathBuf, String>,
}

impl Library {
    pub fn open(app: &AppHandle) -> Self {
        let path = app
            .path()
            .app_config_dir()
            .map(|dir| dir.join("sessions.toml"))
            .map_err(|e| e.to_string());
        let store = path
            .clone()
            .and_then(|path| Store::open(path).map_err(|e| e.to_string()));
        Self {
            store: Mutex::new(store),
            path,
        }
    }

    fn with<T>(
        &self,
        action: impl FnOnce(&mut Store) -> Result<T, jackin_store::Error>,
    ) -> Result<T, String> {
        match &mut *lock(&self.store) {
            Ok(store) => action(store).map_err(|e| e.to_string()),
            Err(message) => Err(message.clone()),
        }
    }

    pub fn sessions(&self) -> Result<Vec<SavedSession>, String> {
        self.with(|store| Ok(store.sessions().to_vec()))
    }

    pub fn session(&self, id: &str) -> Result<SavedSession, String> {
        let found = self.with(|store| Ok(store.sessions().iter().find(|s| s.id == id).cloned()))?;
        found.ok_or_else(|| "Cette session n'existe plus".into())
    }

    /// Clés privées dont une session ou un bastion se sert.
    pub fn key_paths(&self) -> Result<Vec<PathBuf>, String> {
        self.with(|store| {
            let hops = store
                .sessions()
                .iter()
                .flat_map(|session| session.jumps.iter().chain([&session.target]));
            Ok(hops
                .filter_map(|hop| match &hop.auth {
                    Auth::Key { path } => Some(path.into()),
                    _ => None,
                })
                .collect())
        })
    }
}

#[derive(Serialize)]
pub struct Content {
    folders: Vec<Folder>,
    sessions: Vec<SavedSession>,
}

#[tauri::command]
pub fn read_library(library: State<'_, Library>) -> Result<Content, String> {
    library.with(|store| {
        Ok(Content {
            folders: store.folders().to_vec(),
            sessions: store.sessions().to_vec(),
        })
    })
}

#[tauri::command]
pub fn save_session(
    library: State<'_, Library>,
    session: SavedSession,
) -> Result<SavedSession, String> {
    library.with(|store| store.save(session))
}

#[tauri::command]
pub fn delete_session(library: State<'_, Library>, id: String) -> Result<(), String> {
    library.with(|store| {
        let removed = store.delete(&id)?;
        forget_unused(removed.as_slice(), store.sessions());
        Ok(())
    })
}

/// `from` est l'emplacement actuel du dossier, absent pour une création.
#[tauri::command]
pub fn save_folder(
    library: State<'_, Library>,
    from: Option<Vec<String>>,
    folder: Folder,
) -> Result<(), String> {
    library.with(|store| store.save_folder(from.as_deref(), folder))
}

/// `order` range tout le niveau d'arrivée ; vide, il garde son ordre.
#[tauri::command]
pub fn move_item(
    library: State<'_, Library>,
    item: Item,
    folder: Vec<String>,
    order: Vec<Item>,
) -> Result<(), String> {
    library.with(|store| store.move_item(&item, &folder, &order))
}

#[tauri::command]
pub fn delete_folder(
    library: State<'_, Library>,
    path: Vec<String>,
    keep_content: bool,
) -> Result<(), String> {
    library.with(|store| {
        let removed = store.delete_folder(&path, keep_content)?;
        forget_unused(&removed, store.sessions());
        Ok(())
    })
}

/// Les secrets partent avec la dernière session qui s'en sert.
fn forget_unused(removed: &[SavedSession], kept: &[SavedSession]) {
    let used: Vec<Secret> = kept.iter().flat_map(secrets).collect();
    for secret in removed.iter().flat_map(secrets) {
        if !used.contains(&secret) {
            vault::forget(&secret);
        }
    }
}

fn secrets(session: &SavedSession) -> impl Iterator<Item = Secret> {
    session
        .jumps
        .iter()
        .chain([&session.target])
        .flat_map(|hop| {
            // Le mot de passe peut aussi servir de second facteur après une clé.
            let password = Secret::Password {
                user: hop.user.clone(),
                host: hop.host.clone(),
                port: hop.port,
            };
            let passphrase = match &hop.auth {
                Auth::Key { path } => Some(Secret::Passphrase { path: path.into() }),
                _ => None,
            };
            [Some(password), passphrase].into_iter().flatten()
        })
}

/// Possible même quand les sessions sont illisibles : c'est là qu'on en a besoin.
#[tauri::command]
pub fn list_backups(library: State<'_, Library>) -> Result<Vec<Backup>, String> {
    let path = library.path.as_ref()?;
    Store::backups(path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn restore_backup(library: State<'_, Library>, id: String) -> Result<(), String> {
    let mut store = lock(&library.store);
    match &mut *store {
        Ok(store) => store.restore(&id).map_err(|e| e.to_string())?,
        Err(_) => {
            let path = library.path.clone()?;
            *store = Ok(Store::recover(path, &id).map_err(|e| e.to_string())?);
        }
    }
    tracing::info!(id, "sauvegarde restaurée");
    Ok(())
}

/// Retourne le fichier écrit, `None` si l'utilisateur renonce.
#[tauri::command]
pub async fn export_library(
    app: AppHandle,
    library: State<'_, Library>,
) -> Result<Option<String>, String> {
    let dialog = app
        .dialog()
        .file()
        .set_title("Exporter les connexions")
        .set_file_name("connexions-jackin.toml")
        .add_filter("Connexions JackIn", &["toml"]);
    let Some(path) = pick_new(dialog).await else {
        return Ok(None);
    };
    library.with(|store| store.export(path.as_ref()))?;
    Ok(Some(path))
}

#[tauri::command]
pub async fn import_backup(
    app: AppHandle,
    library: State<'_, Library>,
) -> Result<Option<ImportReport>, String> {
    let dialog = app
        .dialog()
        .file()
        .set_title("Choisir un export de JackIn")
        .add_filter("Connexions JackIn", &["toml"]);
    let Some(path) = pick(dialog).await else {
        return Ok(None);
    };
    let (added, found) = library.with(|store| store.import_file(path.as_ref()))?;
    Ok(Some(ImportReport {
        added,
        known: found - added,
        skipped: BTreeMap::new(),
    }))
}

#[tauri::command]
pub async fn pick_import(app: AppHandle) -> Option<String> {
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Choisir un export MobaXterm")
        .add_filter("MobaXterm", &["mobaconf", "mxtsessions", "moba", "ini"])
        .add_filter("Tous les fichiers", &["*"]);
    if let Ok(documents) = app.path().document_dir() {
        dialog = dialog.set_directory(documents);
    }
    pick(dialog).await
}

#[derive(Serialize)]
pub struct ImportReport {
    added: usize,
    known: usize,
    skipped: BTreeMap<&'static str, usize>,
}

#[tauri::command]
pub fn import_sessions(
    app: AppHandle,
    library: State<'_, Library>,
    path: String,
) -> Result<ImportReport, String> {
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let bytes = std::fs::read(&path).map_err(|e| format!("Lecture de {path} impossible : {e}"))?;
    let imported = parse_mobaxterm(&bytes, &home);
    if imported.sessions.is_empty() && imported.skipped.is_empty() {
        return Err(
            "Aucune session dans ce fichier : l'export MobaXterm doit inclure les sessions".into(),
        );
    }
    add(&library, imported)
}

/// Serveurs de `~/.ssh/config`, qui n'est jamais modifié.
#[tauri::command]
pub fn import_ssh_config(
    app: AppHandle,
    library: State<'_, Library>,
) -> Result<ImportReport, String> {
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let imported = read_ssh_config(&home)
        .map_err(|e| format!("Lecture de .ssh\\config impossible : {e}"))?
        .ok_or("Il n'y a pas de fichier .ssh\\config sur ce PC")?;
    add(&library, imported)
}

fn add(library: &Library, imported: Imported) -> Result<ImportReport, String> {
    let found = imported.sessions.len();
    let added = library.with(|store| store.import(imported.sessions))?;
    let mut skipped = BTreeMap::new();
    for kind in imported.skipped {
        *skipped.entry(kind).or_default() += 1;
    }
    Ok(ImportReport {
        added,
        known: found - added,
        skipped,
    })
}
