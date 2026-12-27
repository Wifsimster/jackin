use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath};

// Le presse-papiers passe par Rust : WebView2 demanderait une autorisation à chaque lecture.
#[tauri::command]
pub async fn read_clipboard(app: AppHandle) -> String {
    // Une erreur signifie surtout que le presse-papiers contient autre chose que du texte.
    app.clipboard().read_text().unwrap_or_default()
}

#[tauri::command]
pub async fn write_clipboard(app: AppHandle, text: String) -> Result<(), String> {
    app.clipboard().write_text(text).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn default_key(app: AppHandle) -> Option<String> {
    let ssh = app.path().home_dir().ok()?.join(".ssh");
    ["id_ed25519", "id_ecdsa", "id_rsa"]
        .iter()
        .map(|name| ssh.join(name))
        .find(|path| path.is_file())
        .map(|path| path.display().to_string())
}

#[tauri::command]
pub async fn pick_key(app: AppHandle) -> Option<String> {
    let mut dialog = app.dialog().file().set_title("Choisir une clé privée");
    if let Ok(home) = app.path().home_dir() {
        dialog = dialog.set_directory(home.join(".ssh"));
    }
    pick(dialog).await
}

/// Retourne le fichier écrit, `None` si l'utilisateur renonce.
#[tauri::command]
pub async fn save_text(
    app: AppHandle,
    name: String,
    text: String,
) -> Result<Option<String>, String> {
    let dialog = app
        .dialog()
        .file()
        .set_title("Enregistrer l'affichage")
        .set_file_name(name)
        .add_filter("Texte", &["txt", "log"]);
    let Some(path) = pick_new(dialog).await else {
        return Ok(None);
    };
    std::fs::write(&path, text).map_err(|e| format!("Écriture de {path} impossible : {e}"))?;
    Ok(Some(path))
}

pub async fn pick(dialog: FileDialogBuilder<Wry>) -> Option<String> {
    chosen(|answer| dialog.pick_file(answer)).await
}

/// Un fichier à écrire. Windows demande lui-même s'il faut en remplacer un.
pub async fn pick_new(dialog: FileDialogBuilder<Wry>) -> Option<String> {
    chosen(|answer| dialog.save_file(answer)).await
}

type Answer = Box<dyn FnOnce(Option<FilePath>) + Send>;

async fn chosen(ask: impl FnOnce(Answer)) -> Option<String> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    ask(Box::new(move |file| {
        let _ = sender.send(file);
    }));
    let path = receiver.await.ok()??.into_path().ok()?;
    Some(path.display().to_string())
}
