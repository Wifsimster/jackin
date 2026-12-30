use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicU64, Ordering},
    },
};

use jackin_core::{
    Auth, BoxFuture, Credits, End, Hop, HostKeyQuestion, Input, LinkTarget, Prompter, Questions,
    Reading, Secret, Session, SessionOptions, classify_link,
};
use jackin_mcp::Terminal;
use jackin_store::SavedSession;
use serde::Serialize;
use serde_json::Value;
use tauri::{
    AppHandle, Emitter, Manager, State,
    async_runtime::JoinHandle,
    http::{Request, Response},
    ipc::{Channel, InvokeResponseBody},
};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::{mpsc, oneshot, watch};
use zeroize::Zeroizing;

use crate::{
    agents,
    keys::ssh_folder,
    rdp::{self, Pointer},
    vault,
};

#[derive(Default)]
pub struct Sessions {
    live: Mutex<HashMap<String, Live>>,
    prompts: Arc<Prompts>,
}

impl Sessions {
    /// Pose ses questions dans la fenêtre, par `events`.
    pub fn prompter(&self, events: Channel<Event>) -> WindowPrompter {
        WindowPrompter {
            events,
            prompts: self.prompts.clone(),
        }
    }

    /// Terminaux connectés, tels que les agents les voient.
    pub fn connected(&self) -> Vec<Terminal> {
        let live = lock(&self.live);
        let connected = live.values().filter(|live| live.session.is_some());
        connected.map(|live| live.about.clone()).collect()
    }

    pub fn find(&self, id: &str) -> Option<(Terminal, Arc<Session>)> {
        let live = lock(&self.live);
        let live = live.get(id)?;
        Some((live.about.clone(), live.session.clone()?))
    }
}

pub fn address(session: &SavedSession) -> String {
    let jackin_store::Hop {
        user, host, port, ..
    } = &session.target;
    let at = if user.is_empty() { "" } else { "@" };
    format!("{user}{at}{host}:{port}")
}

pub fn name(session: &SavedSession) -> String {
    if session.name.is_empty() {
        address(session)
    } else {
        session.name.clone()
    }
}

/// Pose à la page une question qui ne vient pas d'une session. `None` : elle refuse. Abandonnée, la
/// question est retirée de l'écran, et une réponse tardive reste sans effet.
pub async fn ask_window(
    app: &AppHandle,
    event: &str,
    question: impl FnOnce(u64) -> Value,
) -> Option<Vec<String>> {
    struct Asked<'a>(&'a AppHandle, u64);
    impl Drop for Asked<'_> {
        fn drop(&mut self) {
            let prompts = &self.0.state::<Sessions>().prompts;
            if lock(&prompts.waiting).remove(&self.1).is_some() {
                agents::withdraw(self.0, self.1);
            }
        }
    }
    let (id, reply) = app.state::<Sessions>().prompts.expect();
    let _asked = Asked(app, id);
    app.emit(event, question(id)).ok()?;
    reply.await.ok().flatten().map(|reply| reply.answers)
}

struct Live {
    about: Terminal,
    input: mpsc::UnboundedSender<Input>,
    credits: Arc<Credits>,
    /// Vrai quand le moniteur de cette session est à l'écran.
    monitor: watch::Sender<bool>,
    task: JoinHandle<()>,
    session: Option<Arc<Session>>,
}

#[derive(Default)]
struct Prompts {
    next: AtomicU64,
    waiting: Mutex<HashMap<u64, oneshot::Sender<Option<Reply>>>>,
}

impl Prompts {
    fn expect(&self) -> (u64, oneshot::Receiver<Option<Reply>>) {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = oneshot::channel();
        lock(&self.waiting).insert(id, sender);
        (id, receiver)
    }
}

struct Reply {
    answers: Vec<String>,
    remember: bool,
}

pub fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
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
    /// Bureau à distance dont ce PC ne reconnaît pas le certificat.
    Certificate {
        id: u64,
        host: String,
        port: u16,
        fingerprint: String,
        /// Celui accepté jusqu'ici, s'il a changé.
        known: Option<String>,
    },
    Questions {
        id: u64,
        title: String,
        instructions: String,
        questions: Vec<EventQuestion>,
    },
    Secret {
        id: u64,
        label: String,
        refused: bool,
    },
    Notice {
        message: String,
    },
    Connected,
    Reading(Box<Reading>),
    /// Le pointeur du Bureau à distance a changé.
    Pointer(Box<Pointer>),
    /// Le serveur ne se prête pas aux mesures.
    MonitorUnavailable,
    Failed {
        message: String,
        /// Réessayer plus tard peut suffire.
        temporary: bool,
    },
    Closed {
        status: Option<u32>,
        /// Connexion coupée : personne n'a quitté le shell.
        lost: bool,
        /// Ce que le serveur en dit, au Bureau à distance.
        message: Option<String>,
    },
}

#[derive(Clone, Serialize)]
pub struct EventQuestion {
    label: String,
    echo: bool,
}

pub struct WindowPrompter {
    events: Channel<Event>,
    prompts: Arc<Prompts>,
}

impl WindowPrompter {
    fn ask(&self, event: impl FnOnce(u64) -> Event) -> oneshot::Receiver<Option<Reply>> {
        let (id, receiver) = self.prompts.expect();
        let _ = self.events.send(event(id));
        receiver
    }

    /// `known` : l'empreinte acceptée jusqu'ici, si le certificat a changé.
    pub fn accept_certificate(
        &self,
        host: &str,
        port: u16,
        fingerprint: String,
        known: Option<String>,
    ) -> BoxFuture<bool> {
        let host = host.to_owned();
        let reply = self.ask(|id| Event::Certificate {
            id,
            host,
            port,
            fingerprint,
            known,
        });
        Box::pin(async move { matches!(reply.await, Ok(Some(_))) })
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

    fn secret(&self, secret: Secret, refused: bool) -> BoxFuture<Option<Zeroizing<String>>> {
        if refused {
            // Le mot de passe retenu n'est plus bon : ne pas le reproposer la prochaine fois.
            vault::forget(&secret);
        } else if let Some(known) = vault::recall(&secret) {
            return Box::pin(async move { Some(known) });
        }
        let label = match &secret {
            Secret::Password { user, host, .. } => format!("Mot de passe de {user}@{host}"),
            Secret::Passphrase { path } => format!("Passphrase de {}", path.display()),
        };
        let reply = self.ask(|id| Event::Secret { id, label, refused });
        let events = self.events.clone();
        Box::pin(async move {
            let reply = reply.await.ok().flatten()?;
            let given = Zeroizing::new(reply.answers.into_iter().next()?);
            if reply.remember
                && let Err(message) = vault::remember(&secret, &given)
            {
                let _ = events.send(Event::Notice { message });
            }
            Some(given)
        })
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
        Box::pin(async move { reply.await.ok().flatten().map(|reply| reply.answers) })
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn start_session(
    app: AppHandle,
    sessions: State<'_, Sessions>,
    id: String,
    session: SavedSession,
    cols: u32,
    rows: u32,
    output: Channel<InvokeResponseBody>,
    events: Channel<Event>,
) -> Result<(), String> {
    let about = Terminal {
        session: id.clone(),
        name: name(&session),
        address: address(&session),
    };
    let options = options(&app, session)?;
    let (input, commands) = mpsc::unbounded_channel();
    let credits = Arc::new(Credits::default());
    let (monitor, visible) = watch::channel(false);
    let prompter = Arc::new(sessions.prompter(events.clone()));

    // Verrou gardé jusqu'à l'insertion : la tâche ne peut pas chercher une session absente.
    let mut live = lock(&sessions.live);
    let task = tauri::async_runtime::spawn({
        let (app, id, credits) = (app.clone(), id.clone(), credits.clone());
        async move {
            let Hop {
                user, host, port, ..
            } = &options.target;
            let server = format!("{user}@{host}:{port}");
            tracing::info!(server, bastions = options.jumps.len(), "connexion demandée");
            let end = run(
                &app,
                &id,
                options,
                (cols, rows),
                prompter,
                commands,
                credits,
                visible,
                output,
                &events,
            )
            .await;
            let _ = events.send(match end {
                Ok(End::Exited(status)) => {
                    tracing::info!(server, status, "session terminée");
                    Event::Closed {
                        status,
                        lost: false,
                        message: None,
                    }
                }
                Ok(End::Lost) => {
                    tracing::warn!(server, "connexion coupée");
                    Event::Closed {
                        status: None,
                        lost: true,
                        message: None,
                    }
                }
                Err(error) => {
                    tracing::warn!(server, "échec : {error}");
                    Event::Failed {
                        message: error.to_string(),
                        temporary: error.is_temporary(),
                    }
                }
            });
            lock(&app.state::<Sessions>().live).remove(&id);
        }
    });
    live.insert(
        id,
        Live {
            about,
            input,
            credits,
            monitor,
            task,
            session: None,
        },
    );
    Ok(())
}

/// Se connecte puis raccroche, sans enregistrer la session ni ouvrir de terminal.
#[tauri::command]
pub async fn test_session(
    app: AppHandle,
    sessions: State<'_, Sessions>,
    session: SavedSession,
    events: Channel<Event>,
) -> Result<(), String> {
    let options = options(&app, session)?;
    let Hop {
        user, host, port, ..
    } = &options.target;
    let server = format!("{user}@{host}:{port}");
    tracing::info!(server, bastions = options.jumps.len(), "test demandé");
    let session = Session::connect(options, Arc::new(sessions.prompter(events)))
        .await
        .map_err(|error| {
            tracing::warn!(server, "échec du test : {error}");
            error.to_string()
        })?;
    session.disconnect().await;
    tracing::info!(server, "test réussi");
    Ok(())
}

pub fn options(app: &AppHandle, saved: SavedSession) -> Result<SessionOptions, String> {
    Ok(SessionOptions {
        jumps: saved.jumps.into_iter().map(hop).collect(),
        target: hop(saved.target),
        known_hosts: ssh_folder(app)?.join("known_hosts"),
    })
}

fn hop(saved: jackin_store::Hop) -> Hop {
    Hop {
        host: saved.host,
        port: saved.port,
        user: saved.user,
        auth: match saved.auth {
            jackin_store::Auth::Password => Auth::Password,
            jackin_store::Auth::Key { path } => Auth::Key { path: path.into() },
            jackin_store::Auth::Agent => Auth::Agent,
        },
    }
}

#[allow(clippy::too_many_arguments)]
async fn run(
    app: &AppHandle,
    id: &str,
    options: SessionOptions,
    (cols, rows): (u32, u32),
    prompter: Arc<WindowPrompter>,
    commands: mpsc::UnboundedReceiver<Input>,
    credits: Arc<Credits>,
    visible: watch::Receiver<bool>,
    output: Channel<InvokeResponseBody>,
    events: &Channel<Event>,
) -> Result<End, jackin_core::Error> {
    let session = Arc::new(Session::connect(options, prompter).await?);
    let shell = session.shell(cols, rows).await?;
    if let Some(live) = lock(&app.state::<Sessions>().live).get_mut(id) {
        live.session = Some(session.clone());
    }
    tracing::info!("session ouverte");
    let _ = events.send(Event::Connected);
    let monitor = async {
        // Une panne du moniteur ne concerne pas le terminal.
        let _ = session
            .monitor(visible, |reading| {
                let _ = events.send(Event::Reading(Box::new(reading)));
            })
            .await;
        let _ = events.send(Event::MonitorUnavailable);
        std::future::pending::<()>().await;
    };
    let shell = shell.run(commands, credits, move |data| {
        let _ = output.send(InvokeResponseBody::Raw(data));
    });
    let end = tokio::select! {
        end = shell => end,
        () = monitor => End::Lost,
    };
    session.disconnect().await;
    Ok(end)
}

/// `None` refuse ou annule.
#[tauri::command]
pub fn answer_prompt(
    sessions: State<'_, Sessions>,
    id: u64,
    answers: Option<Vec<String>>,
    remember: bool,
) {
    if let Some(sender) = lock(&sessions.prompts.waiting).remove(&id) {
        let _ = sender.send(answers.map(|answers| Reply { answers, remember }));
    }
}

/// Une frappe, ou les gestes faits sur un écran distant, envoyés à `input://localhost/<session>`. Pas une commande : voir `backend.ts`.
pub fn receive_input(app: &AppHandle, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let id = request.uri().path().trim_start_matches('/').to_owned();
    if let Some(live) = lock(&app.state::<Sessions>().live).get(&id) {
        let _ = live.input.send(Input::Data(request.into_body()));
    } else {
        rdp::receive(app, &id, request.body());
    }
    Response::default()
}

#[tauri::command]
pub fn resize(sessions: State<'_, Sessions>, id: String, cols: u32, rows: u32) {
    if let Some(live) = lock(&sessions.live).get(&id) {
        let _ = live.input.send(Input::Resize { cols, rows });
    }
}

#[tauri::command]
pub fn set_monitor(sessions: State<'_, Sessions>, id: String, visible: bool) {
    if let Some(live) = lock(&sessions.live).get(&id) {
        live.monitor.send_replace(visible);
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
        tracing::info!("session fermée par l'utilisateur");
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
    let session = lock(&sessions.live)
        .get(&id)
        .and_then(|live| live.session.clone())
        .ok_or("Session fermée")?;
    let local = session.reach(host, port).await.map_err(|error| {
        tracing::warn!("tunnel impossible : {error}");
        error.to_string()
    })?;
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
