//! Accès des agents (MCP) : ce que la fenêtre leur montre, et les commandes qu'ils lancent.

use std::{io, path::PathBuf, sync::Arc, time::Duration};

use jackin_mcp::{
    Action, BoxFuture, CancellationToken, Desk, Ending, Order, Overview, Ran, Running, Server,
    Terminal, serve,
};
use jackin_store::{Entry, History};
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tokio::{
    sync::Mutex,
    time::{sleep, timeout},
};

use crate::{
    library::Library,
    sessions::{self, Sessions},
    vault,
};

/// Fixe : les agents le retiennent dans leur configuration. Hors de la plage que Windows distribue.
const PORT: u16 = 47822;
/// Actions montrées ; le fichier en garde davantage.
const SHOWN: usize = 500;
const READING: Duration = Duration::from_secs(5);

#[derive(Default)]
pub struct Agents(Mutex<Option<(Running, Access)>>);

/// Ce qu'un agent doit connaître pour entrer.
#[derive(Clone, Serialize)]
pub struct Access {
    url: String,
    token: String,
}

/// Ouvre ou ferme l'accès. `renew` change le jeton : les agents déjà réglés n'entrent plus.
#[tauri::command]
pub async fn set_agents(
    app: AppHandle,
    agents: State<'_, Agents>,
    enabled: bool,
    renew: bool,
) -> Result<Option<Access>, String> {
    let mut current = agents.0.lock().await;
    if !enabled {
        if current.take().is_some() {
            tracing::info!("accès des agents fermé");
        }
        return Ok(None);
    }
    if let Some((_, access)) = &*current
        && !renew
    {
        return Ok(Some(access.clone()));
    }
    // Avant le coffre : s'il échoue, l'ancien jeton ne doit plus ouvrir.
    *current = None;
    let token = vault::agent_token(renew)?;
    let running = open(Arc::new(Window(app)), &token).await?;
    tracing::info!(port = running.port, "accès des agents ouvert");
    let access = Access {
        url: format!("http://127.0.0.1:{}/mcp", running.port),
        token,
    };
    *current = Some((running, access.clone()));
    Ok(Some(access))
}

async fn open(desk: Arc<Window>, token: &str) -> Result<Running, String> {
    let mut attempts = 0;
    loop {
        match serve(desk.clone(), PORT, token.into()).await {
            Ok(running) => return Ok(running),
            // Le serveur précédent met un instant à rendre le port.
            Err(error) if error.kind() == io::ErrorKind::AddrInUse && attempts < 20 => {
                attempts += 1;
                sleep(Duration::from_millis(50)).await;
            }
            Err(error) => {
                return Err(format!(
                    "Accès des agents impossible, port {PORT} indisponible : {error}"
                ));
            }
        }
    }
}

/// À côté du journal de diagnostic.
pub fn history(app: &AppHandle) -> tauri::Result<History> {
    let folder: PathBuf = app.path().app_log_dir()?;
    Ok(History::at(folder.join("agents.jsonl")))
}

#[tauri::command]
pub async fn list_agent_actions(history: State<'_, History>) -> Result<Vec<Entry>, String> {
    history
        .last(SHOWN)
        .map_err(|e| format!("Lecture de l'historique des agents impossible : {e}"))
}

/// Montre le fichier complet dans l'Explorateur.
#[tauri::command]
pub async fn show_agent_history(app: AppHandle) -> Result<(), String> {
    app.opener()
        .reveal_item_in_dir(app.state::<History>().path())
        .map_err(|e| e.to_string())
}

struct Window(AppHandle);

impl Desk for Window {
    fn start(&self, action: Action) -> Result<String, String> {
        let sessions = self.0.state::<Sessions>();
        let about = action.session.and_then(|id| sessions.find(&id));
        let (server, address) = about.map(|(about, _)| (about.name, about.address)).unzip();
        let action = jackin_store::Action {
            agent: action.agent,
            tool: action.tool.into(),
            server,
            address,
            command: action.command,
        };
        let history = self.0.state::<History>();
        let id = history
            .start(action)
            .map_err(|e| format!("Rien n'a été fait : l'historique ne peut pas s'écrire ({e})"))?;
        let _ = self.0.emit("agent-action", ());
        Ok(id)
    }

    fn end(&self, action: String, ending: Ending) {
        let ending = jackin_store::Ending {
            error: ending.error,
            status: ending.status,
            stopped: ending.stopped,
        };
        if let Err(error) = self.0.state::<History>().end(action, ending) {
            tracing::warn!("fin non notée dans l'historique des agents : {error}");
        }
        let _ = self.0.emit("agent-action", ());
    }

    fn overview(&self) -> Result<Overview, String> {
        let saved = self.0.state::<Library>().sessions()?;
        Ok(Overview {
            servers: saved
                .into_iter()
                .map(|session| Server {
                    name: sessions::name(&session),
                    address: sessions::address(&session),
                    kind: if session.rdp.is_some() { "rdp" } else { "ssh" },
                    folder: session.folder,
                })
                .collect(),
            sessions: self.0.state::<Sessions>().connected(),
        })
    }

    fn read(&self, session: String) -> BoxFuture<Result<String, String>> {
        let app = self.0.clone();
        Box::pin(async move {
            find(&app, &session)?;
            // Seule la page connaît l'affichage : le serveur envoie des ordres de dessin.
            let question = |id| json!({ "id": id, "session": session });
            timeout(READING, sessions::ask_window(&app, "agent-read", question))
                .await
                .ok()
                .flatten()
                .and_then(|answers| answers.into_iter().next())
                .ok_or_else(|| "Le terminal ne répond pas".into())
        })
    }

    fn measure(&self, session: String) -> BoxFuture<Result<Value, String>> {
        let app = self.0.clone();
        Box::pin(async move {
            let (_, connection) = find(&app, &session)?;
            let reading = connection.measure().await.map_err(|e| e.to_string())?;
            let reading = reading.ok_or("Ce serveur ne se prête pas aux mesures")?;
            serde_json::to_value(reading).map_err(|e| e.to_string())
        })
    }

    fn run(&self, order: Order, stop: CancellationToken) -> BoxFuture<Result<Ran, String>> {
        let app = self.0.clone();
        Box::pin(async move {
            let (about, connection) = find(&app, &order.session)?;
            let server = about.address;
            let end = async {
                tokio::select! {
                    () = sleep(Duration::from_secs(order.seconds)) => {}
                    () = stop.cancelled() => {}
                }
            };
            let done = connection
                .exec(&order.command, end)
                .await
                .map_err(|error| {
                    tracing::warn!(server, "échec de la commande : {error}");
                    error.to_string()
                })?;
            Ok(Ran {
                stdout: done.stdout,
                stderr: done.stderr,
                status: done.status,
                timed_out: done.stopped,
            })
        })
    }
}

fn find(app: &AppHandle, id: &str) -> Result<(Terminal, Arc<jackin_core::Session>), String> {
    app.state::<Sessions>().find(id).ok_or_else(|| {
        "Aucune session connectée sous cet identifiant : relis list_servers, ou demande à \
         l'utilisateur d'ouvrir le serveur dans JackIn"
            .into()
    })
}
