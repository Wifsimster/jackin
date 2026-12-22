use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicU64, Ordering},
    },
};

use jackin_core::{
    Auth, BoxFuture, Credits, HostKeyQuestion, Input, LinkTarget, Prompter, Questions, Session,
    SessionOptions, Tunnel, classify_link,
};
use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Manager, State,
    async_runtime::JoinHandle,
    ipc::{Channel, InvokeResponseBody},
};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::{mpsc, oneshot};

#[derive(Default)]
pub struct Sessions {
    live: Mutex<HashMap<String, Live>>,
    prompts: Arc<Prompts>,
}

struct Live {
    input: mpsc::UnboundedSender<Input>,
    credits: Arc<Credits>,
    task: JoinHandle<()>,
    session: Option<Arc<Session>>,
    tunnels: HashMap<(String, u16), Tunnel>,
}

#[derive(Default)]
struct Prompts {
    next: AtomicU64,
    waiting: Mutex<HashMap<u64, oneshot::Sender<Option<Vec<String>>>>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    host: String,
    port: u16,
    user: String,
    auth: RequestAuth,
    cols: u32,
    rows: u32,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum RequestAuth {
    Password { password: String },
    Key { path: PathBuf, passphrase: String },
    Agent,
}

#[derive(Clone, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Event {
    HostKey {
        id: u64,
        host: String,
        port: u16,
        algorithm: String,
        fingerprint: String,
        known_with_other_type: bool,
    },
    Questions {
        id: u64,
        title: String,
        instructions: String,
        questions: Vec<EventQuestion>,
    },
    Connected,
    Failed {
        message: String,
    },
    /// `status` absent : connexion coupée.
    Closed {
        status: Option<u32>,
    },
}

#[derive(Clone, Serialize)]
pub struct EventQuestion {
    label: String,
    echo: bool,
}

struct WindowPrompter {
    events: Channel<Event>,
    prompts: Arc<Prompts>,
}

impl WindowPrompter {
    fn ask(&self, event: impl FnOnce(u64) -> Event) -> oneshot::Receiver<Option<Vec<String>>> {
        let id = self.prompts.next.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = oneshot::channel();
        lock(&self.prompts.waiting).insert(id, sender);
        let _ = self.events.send(event(id));
        receiver
    }
}

impl Prompter for WindowPrompter {
    fn accept_host_key(&self, q: HostKeyQuestion) -> BoxFuture<bool> {
        let reply = self.ask(|id| Event::HostKey {
            id,
            host: q.host,
            port: q.port,
            algorithm: q.algorithm,
            fingerprint: q.fingerprint,
            known_with_other_type: q.known_with_other_type,
        });
        Box::pin(async move { matches!(reply.await, Ok(Some(_))) })
    }

    fn answer(&self, q: Questions) -> BoxFuture<Option<Vec<String>>> {
        let reply = self.ask(|id| Event::Questions {
            id,
            title: q.title,
            instructions: q.instructions,
            questions: q
                .questions
                .into_iter()
                .map(|q| EventQuestion {
                    label: q.label,
                    echo: q.echo,
                })
                .collect(),
        });
        Box::pin(async move { reply.await.ok().flatten() })
    }
}

#[tauri::command]
pub fn start_session(
    app: AppHandle,
    sessions: State<'_, Sessions>,
    id: String,
    request: Request,
    output: Channel<InvokeResponseBody>,
    events: Channel<Event>,
) -> Result<(), String> {
    let known_hosts = app
        .path()
        .home_dir()
        .map_err(|e| e.to_string())?
        .join(".ssh")
        .join("known_hosts");
    let (input, commands) = mpsc::unbounded_channel();
    let credits = Arc::new(Credits::default());
    let prompter = Arc::new(WindowPrompter {
        events: events.clone(),
        prompts: sessions.prompts.clone(),
    });

    // Verrou gardé jusqu'à l'insertion : la tâche ne peut pas chercher une session absente.
    let mut live = lock(&sessions.live);
    let task = tauri::async_runtime::spawn({
        let (app, id, credits) = (app.clone(), id.clone(), credits.clone());
        async move {
            let end = run(
                &app,
                &id,
                request,
                known_hosts,
                prompter,
                commands,
                credits,
                output,
                &events,
            )
            .await;
            let _ = events.send(match end {
                Ok(status) => Event::Closed { status },
                Err(error) => Event::Failed {
                    message: error.to_string(),
                },
            });
            lock(&app.state::<Sessions>().live).remove(&id);
        }
    });
    live.insert(
        id,
        Live {
            input,
            credits,
            task,
            session: None,
            tunnels: HashMap::new(),
        },
    );
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn run(
    app: &AppHandle,
    id: &str,
    request: Request,
    known_hosts: PathBuf,
    prompter: Arc<WindowPrompter>,
    commands: mpsc::UnboundedReceiver<Input>,
    credits: Arc<Credits>,
    output: Channel<InvokeResponseBody>,
    events: &Channel<Event>,
) -> Result<Option<u32>, jackin_core::Error> {
    let auth = match request.auth {
        RequestAuth::Password { password } => Auth::Password(password.into()),
        RequestAuth::Key { path, passphrase } => Auth::Key {
            path,
            passphrase: (!passphrase.is_empty()).then(|| passphrase.into()),
        },
        RequestAuth::Agent => Auth::Agent,
    };
    let options = SessionOptions {
        host: request.host,
        port: request.port,
        user: request.user,
        known_hosts,
    };
    let session = Arc::new(Session::connect(options, auth, prompter).await?);
    let shell = session.shell(request.cols, request.rows).await?;
    if let Some(live) = lock(&app.state::<Sessions>().live).get_mut(id) {
        live.session = Some(session.clone());
    }
    let _ = events.send(Event::Connected);
    let status = shell
        .run(commands, credits, move |data| {
            let _ = output.send(InvokeResponseBody::Raw(data));
        })
        .await;
    session.disconnect().await;
    Ok(status)
}

/// `None` refuse ou annule.
#[tauri::command]
pub fn answer_prompt(sessions: State<'_, Sessions>, id: u64, answers: Option<Vec<String>>) {
    if let Some(sender) = lock(&sessions.prompts.waiting).remove(&id) {
        let _ = sender.send(answers);
    }
}

#[tauri::command]
pub fn send_input(sessions: State<'_, Sessions>, id: String, data: String) {
    if let Some(live) = lock(&sessions.live).get(&id) {
        let _ = live.input.send(Input::Data(data.into_bytes()));
    }
}

#[tauri::command]
pub fn resize(sessions: State<'_, Sessions>, id: String, cols: u32, rows: u32) {
    if let Some(live) = lock(&sessions.live).get(&id) {
        let _ = live.input.send(Input::Resize { cols, rows });
    }
}

#[tauri::command]
pub fn acknowledge(sessions: State<'_, Sessions>, id: String, bytes: usize) {
    if let Some(live) = lock(&sessions.live).get(&id) {
        live.credits.acknowledge(bytes);
    }
}

#[tauri::command]
pub async fn end_session(sessions: State<'_, Sessions>, id: String) -> Result<(), String> {
    let live = lock(&sessions.live).remove(&id);
    if let Some(live) = live {
        live.task.abort();
        if let Some(session) = live.session {
            session.disconnect().await;
        }
    }
    Ok(())
}

/// Ouvre un lien du terminal sur le PC. Retourne le port local si un tunnel a été nécessaire.
#[tauri::command]
pub async fn open_link(
    app: AppHandle,
    sessions: State<'_, Sessions>,
    id: String,
    url: String,
) -> Result<Option<u16>, String> {
    let (mut url, host, port) = match classify_link(&url) {
        None => return Err("Ce type de lien n'est pas ouvert, par sécurité".into()),
        Some(LinkTarget::External(url)) => {
            open(&app, url.as_str())?;
            return Ok(None);
        }
        Some(LinkTarget::RemoteLocal { url, host, port }) => (url, host, port),
    };
    let target = (host, port);
    let (existing, session) = {
        let live = lock(&sessions.live);
        let live = live.get(&id).ok_or("Session fermée")?;
        (
            live.tunnels.get(&target).map(|tunnel| tunnel.local_port),
            live.session.clone().ok_or("Session fermée")?,
        )
    };
    let local = match existing {
        Some(local) => local,
        None => {
            let tunnel = session
                .tunnel(target.0.clone(), port)
                .await
                .map_err(|e| e.to_string())?;
            let local = tunnel.local_port;
            lock(&sessions.live)
                .get_mut(&id)
                .ok_or("Session fermée")?
                .tunnels
                .insert(target, tunnel);
            local
        }
    };
    // 127.0.0.1 plutôt que localhost : ::1 pourrait désigner un autre service du PC.
    url.set_host(Some("127.0.0.1")).map_err(|e| e.to_string())?;
    url.set_port(Some(local)).map_err(|()| "Port invalide")?;
    open(&app, url.as_str())?;
    Ok(Some(local))
}

fn open(app: &AppHandle, url: &str) -> Result<(), String> {
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}
