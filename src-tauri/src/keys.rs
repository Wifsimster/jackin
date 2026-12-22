//! Clés SSH du PC : liste, création, import, passphrase, agent et dépôt sur un serveur.

use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use jackin_core::{
    Auth, BoxFuture, HostKeyQuestion, KeyError, KeyInfo, NewKey, Prompter, Questions, Secret,
    Session, SessionOptions,
};
use serde::Serialize;
use tauri::{AppHandle, Manager, State, async_runtime::spawn_blocking, ipc::Channel};
use tauri_plugin_opener::OpenerExt;
use zeroize::Zeroizing;

use crate::{
    library::Library,
    sessions::{Event, Sessions, WindowPrompter, hop, lock},
    vault,
};

#[derive(Serialize)]
pub struct Keys {
    folder: PathBuf,
    keys: Vec<KeyInfo>,
    /// Empreintes que l'agent détient, `None` s'il ne tourne pas.
    agent: Option<Vec<String>>,
    /// Commentaire proposé pour une nouvelle clé, comme le fait `ssh-keygen`.
    comment: String,
}

fn ssh_folder(app: &AppHandle) -> Result<PathBuf, String> {
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    Ok(home.join(".ssh"))
}

/// Lire, créer ou déchiffrer une clé prend du temps : jamais sur le fil de l'interface.
async fn blocking<T: Send + 'static>(
    action: impl FnOnce() -> Result<T, KeyError> + Send + 'static,
) -> Result<T, String> {
    spawn_blocking(action)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Clés de `~/.ssh`, puis celles que des sessions utilisent ailleurs sur le disque.
#[tauri::command]
pub async fn list_keys(app: AppHandle, library: State<'_, Library>) -> Result<Keys, String> {
    let folder = ssh_folder(&app)?;
    // Une bibliothèque illisible est déjà signalée ailleurs.
    let used = library.key_paths().unwrap_or_default();
    let dir = folder.clone();
    let keys = blocking(move || {
        let mut keys = jackin_core::list_keys(&dir);
        let real = |path: &Path| fs::canonicalize(path).ok();
        let mut seen: HashSet<_> = keys.iter().filter_map(|key| real(&key.path)).collect();
        for path in used {
            if real(&path).is_some_and(|path| seen.insert(path)) {
                keys.extend(jackin_core::describe_key(&path));
            }
        }
        Ok(keys)
    })
    .await?;
    let name = |variable| std::env::var(variable).unwrap_or_default();
    let (user, computer) = (name("USERNAME"), name("COMPUTERNAME"));
    Ok(Keys {
        folder,
        keys,
        agent: jackin_core::agent_fingerprints().await.ok(),
        comment: [user, computer.to_lowercase()]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join("@"),
    })
}

#[tauri::command]
pub async fn describe_key(path: PathBuf) -> Result<KeyInfo, String> {
    blocking(move || jackin_core::describe_key(&path)).await
}

#[tauri::command]
pub async fn generate_key(
    app: AppHandle,
    name: String,
    kind: NewKey,
    comment: String,
    passphrase: String,
) -> Result<KeyInfo, String> {
    let folder = ssh_folder(&app)?;
    let passphrase = Zeroizing::new(passphrase);
    blocking(move || jackin_core::generate_key(&folder, &name, kind, &comment, Some(&passphrase)))
        .await
}

#[tauri::command]
pub async fn import_key(
    app: AppHandle,
    source: PathBuf,
    name: String,
    passphrase: String,
) -> Result<KeyInfo, String> {
    let folder = ssh_folder(&app)?;
    let passphrase = Zeroizing::new(passphrase);
    blocking(move || jackin_core::import_key(&source, &folder, &name, Some(&passphrase))).await
}

/// `next` vide retire la protection.
#[tauri::command]
pub async fn change_passphrase(path: PathBuf, current: String, next: String) -> Result<(), String> {
    let next = Zeroizing::new(next);
    let secret = Secret::Passphrase { path: path.clone() };
    blocking({
        let (current, next) = (Zeroizing::new(current), next.clone());
        move || jackin_core::change_passphrase(&path, Some(&current), Some(&next))
    })
    .await?;
    // Une passphrase retenue le reste, à sa nouvelle valeur.
    if vault::recall(&secret).is_some() {
        vault::forget(&secret);
        if !next.is_empty() {
            return vault::remember(&secret, &next);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn key_to_agent(
    sessions: State<'_, Sessions>,
    path: PathBuf,
    events: Channel<Event>,
) -> Result<(), String> {
    jackin_core::load_into_agent(&path, &sessions.prompter(events))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn key_from_agent(public: String) -> Result<(), String> {
    jackin_core::forget_from_agent(&public)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn reveal_key(app: AppHandle, path: PathBuf) -> Result<(), String> {
    app.opener()
        .reveal_item_in_dir(path)
        .map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct Installed {
    /// Faux si le serveur connaissait déjà la clé.
    added: bool,
    /// Pourquoi une connexion avec cette clé échoue encore, malgré le dépôt.
    refused: Option<String>,
}

/// Dépose la partie publique sur le serveur d'une session, puis s'y reconnecte avec la clé :
/// c'est la seule preuve que le serveur l'accepte.
#[tauri::command]
pub async fn install_key(
    app: AppHandle,
    sessions: State<'_, Sessions>,
    library: State<'_, Library>,
    path: PathBuf,
    session: String,
    events: Channel<Event>,
) -> Result<Installed, String> {
    let public = describe_key(path.clone())
        .await?
        .public
        .ok_or("La partie publique de cette clé est inconnue : importe d'abord la clé")?;
    let saved = library.session(&session)?;
    let known_hosts = ssh_folder(&app)?.join("known_hosts");
    let mut options = SessionOptions {
        jumps: saved.jumps.into_iter().map(hop).collect(),
        target: hop(saved.target),
        known_hosts,
    };
    let key = Auth::Key { path };
    if options.target.auth == key {
        // Cette clé n'ouvre pas encore le serveur : il faut entrer autrement.
        options.target.auth = Auth::Password;
    }
    let prompter = Arc::new(AskOnce {
        window: sessions.prompter(events),
        given: Arc::default(),
    });

    let connected = Session::connect(options.clone(), prompter.clone())
        .await
        .map_err(|e| e.to_string())?;
    let added = connected.authorize_key(&public.line).await;
    connected.disconnect().await;
    let added = added.map_err(|e| e.to_string())?;

    options.target.auth = key;
    let refused = match Session::connect(options, prompter).await {
        Ok(session) => {
            session.disconnect().await;
            None
        }
        Err(error) => Some(error.to_string()),
    };
    Ok(Installed { added, refused })
}

type Given = Vec<(Secret, Zeroizing<String>)>;

/// Deux connexions se suivent : ne pas redemander un secret donné à la première.
struct AskOnce {
    window: WindowPrompter,
    given: Arc<Mutex<Given>>,
}

impl Prompter for AskOnce {
    fn accept_host_key(&self, question: HostKeyQuestion) -> BoxFuture<bool> {
        self.window.accept_host_key(question)
    }

    fn secret(&self, secret: Secret, refused: bool) -> BoxFuture<Option<Zeroizing<String>>> {
        let mut given = lock(&self.given);
        if refused {
            given.retain(|(known, _)| *known != secret);
        } else if let Some((_, value)) = given.iter().find(|(known, _)| *known == secret) {
            let value = value.clone();
            return Box::pin(async move { Some(value) });
        }
        drop(given);
        let reply = self.window.secret(secret.clone(), refused);
        let given = self.given.clone();
        Box::pin(async move {
            let value = reply.await?;
            lock(&given).push((secret, value.clone()));
            Some(value)
        })
    }

    fn answer(&self, questions: Questions) -> BoxFuture<Option<Vec<String>>> {
        self.window.answer(questions)
    }
}
