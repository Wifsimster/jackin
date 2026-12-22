use std::time::Duration;

use tauri::{AppHandle, Emitter, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;

const INTERVAL: Duration = Duration::from_secs(6 * 3600);

/// Mise à jour téléchargée et vérifiée, en attente de l'accord de l'utilisateur.
#[derive(Default)]
pub struct Updates(Mutex<Option<(Update, Vec<u8>)>>);

/// Cherche et télécharge en arrière-plan. N'installe jamais seul : cela couperait les sessions.
pub fn watch(app: AppHandle) {
    if cfg!(debug_assertions) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            // Hors ligne ou GitHub indisponible : on réessaiera au prochain passage.
            if let Err(error) = fetch(&app).await {
                tracing::warn!("recherche de mise à jour impossible : {error}");
            }
            tokio::time::sleep(INTERVAL).await;
        }
    });
}

async fn fetch(app: &AppHandle) -> Result<Option<String>, String> {
    use tauri::Manager;
    let updates = app.state::<Updates>();
    // Le verrou couvre le téléchargement : une recherche manuelle ne le lance pas deux fois.
    let mut ready = updates.0.lock().await;
    let found = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    let Some(update) = found else {
        return Ok(None);
    };
    let version = update.version.clone();
    let downloaded = ready
        .as_ref()
        .is_some_and(|(known, _)| known.version == version);
    if !downloaded {
        // La signature est vérifiée par le plugin avant de rendre les octets.
        let bytes = update
            .download(|_, _| {}, || {})
            .await
            .map_err(|e| e.to_string())?;
        tracing::info!(version, "mise à jour téléchargée");
        *ready = Some((update, bytes));
    }
    let _ = app.emit("update-ready", &version);
    Ok(Some(version))
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<Option<String>, String> {
    fetch(&app).await
}

#[tauri::command]
pub async fn install_update(app: AppHandle, updates: State<'_, Updates>) -> Result<(), String> {
    let ready = updates.0.lock().await;
    let (update, bytes) = ready.as_ref().ok_or("Aucune mise à jour téléchargée")?;
    tracing::info!(version = update.version, "installation de la mise à jour");
    // Sous Windows, l'installeur ferme l'application puis la relance.
    update.install(bytes).map_err(|e| e.to_string())?;
    app.restart();
}
