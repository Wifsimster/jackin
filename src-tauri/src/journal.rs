//! Journal de diagnostic. Contient des noms de serveurs et d'utilisateurs, jamais de secret : ni
//! mot de passe, ni passphrase, ni réponse à une question du serveur.

use std::{
    fs::{self, File},
    io,
    path::{Path, PathBuf},
    sync::Mutex,
};

use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;
use tracing::level_filters::LevelFilter;
use tracing_subscriber::{filter::Targets, layer::SubscriberExt, util::SubscriberInitExt};

/// Au-delà, le journal est mis de côté au démarrage suivant. Un seul ancien est gardé.
const MAX_BYTES: u64 = 1024 * 1024;

struct Journal(PathBuf);

/// Une application sans console n'a que ce fichier pour expliquer une panne.
pub fn start(app: &AppHandle) {
    let opened = app
        .path()
        .app_log_dir()
        .map_err(io::Error::other)
        .and_then(|dir| open(&dir));
    // Sans journal (disque plein, droits), l'application reste utilisable.
    let Ok((path, file)) = opened else { return };
    let ours = Targets::new()
        .with_target("jackin", LevelFilter::INFO)
        .with_default(LevelFilter::WARN);
    let started = tracing_subscriber::registry()
        .with(ours)
        .with(
            tracing_subscriber::fmt::layer()
                .with_ansi(false)
                .with_writer(Mutex::new(file)),
        )
        .try_init();
    if started.is_err() {
        return;
    }
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |panic| {
        tracing::error!("arrêt inattendu : {panic}");
        default(panic);
    }));
    app.manage(Journal(path));
    tracing::info!(version = env!("CARGO_PKG_VERSION"), "démarrage");
}

fn open(dir: &Path) -> io::Result<(PathBuf, File)> {
    fs::create_dir_all(dir)?;
    let path = dir.join("jackin.log");
    if fs::metadata(&path).is_ok_and(|file| file.len() > MAX_BYTES) {
        fs::rename(&path, dir.join("jackin.ancien.log"))?;
    }
    let file = File::options().create(true).append(true).open(&path)?;
    Ok((path, file))
}

/// Montre le journal dans l'Explorateur, prêt à être joint à un message.
#[tauri::command]
pub async fn show_journal(app: AppHandle) -> Result<(), String> {
    let journal = app
        .try_state::<Journal>()
        .ok_or("Le journal n'a pas pu être créé")?;
    app.opener()
        .reveal_item_in_dir(&journal.0)
        .map_err(|e| e.to_string())
}
