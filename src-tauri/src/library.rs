//! Sessions enregistrées, vues par l'interface.

use std::{collections::BTreeMap, path::PathBuf, sync::Mutex};

use jackin_core::Secret;
use jackin_store::{Auth, SavedSession, Store, parse_mobaxterm};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::{sessions::lock, system::pick, vault};

/// En erreur si le fichier n'a pas pu être lu : rien n'est alors écrit par-dessus.
pub struct Library(Mutex<Result<Store, String>>);

impl Library {
    pub fn open(app: &AppHandle) -> Self {
        let store = app
            .path()
            .app_config_dir()
            .map_err(|e| e.to_string())
            .and_then(|dir| Store::open(dir.join("sessions.toml")).map_err(|e| e.to_string()));
        Self(Mutex::new(store))
    }

    fn with<T>(
        &self,
        action: impl FnOnce(&mut Store) -> Result<T, jackin_store::Error>,
    ) -> Result<T, String> {
        match &mut *lock(&self.0) {
            Ok(store) => action(store).map_err(|e| e.to_string()),
            Err(message) => Err(message.clone()),
        }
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

#[tauri::command]
pub fn list_sessions(library: State<'_, Library>) -> Result<Vec<SavedSession>, String> {
    library.with(|store| Ok(store.sessions().to_vec()))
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
    let (removed, kept) = library.with(|store| {
        let removed = store.delete(&id)?;
        Ok((removed, store.sessions().to_vec()))
    })?;
    // Les secrets partent avec la dernière session qui s'en sert.
    let used: Vec<Secret> = kept.iter().flat_map(secrets).collect();
    for secret in removed.iter().flat_map(secrets) {
        if !used.contains(&secret) {
            vault::forget(&secret);
        }
    }
    Ok(())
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
