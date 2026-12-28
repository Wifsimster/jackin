//! Sessions du Bureau à distance, vues par l'interface.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};

use jackin_core::{Error, Prompter, Secret};
use jackin_rdp::{Certificates, Cursor, Failure, Input, Options, Remote, Tile};
use jackin_store::{Rdp, SavedSession};
use serde::Serialize;
use tauri::{
    AppHandle, Manager, State,
    async_runtime::JoinHandle,
    ipc::{Channel, InvokeResponseBody},
};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tokio::{net::TcpStream, sync::mpsc, time::timeout};

use crate::{
    sessions::{Event, Sessions, WindowPrompter, lock},
    vault,
};

/// Le même délai qu'en SSH pour un serveur muet.
const PATIENCE: Duration = Duration::from_secs(15);

#[derive(Default)]
pub struct Screens(Mutex<HashMap<String, Live>>);

struct Live {
    /// Absent tant que rien n'est ouvert.
    remote: Option<Arc<Remote>>,
    task: JoinHandle<()>,
}

#[derive(Clone, Serialize)]
pub struct Pointer {
    visible: bool,
    /// Absente pour la flèche habituelle.
    image: Option<PointerImage>,
}

#[derive(Clone, Serialize)]
struct PointerImage {
    width: u16,
    height: u16,
    x: u16,
    y: u16,
    rgba: Vec<u8>,
}

impl From<Cursor> for Pointer {
    fn from(cursor: Cursor) -> Self {
        let image = match cursor {
            Cursor::Default => None,
            Cursor::Hidden => {
                return Self {
                    visible: false,
                    image: None,
                };
            }
            Cursor::Bitmap {
                width,
                height,
                x,
                y,
                rgba,
            } => Some(PointerImage {
                width,
                height,
                x,
                y,
                rgba,
            }),
        };
        Self {
            visible: true,
            image,
        }
    }
}

/// Taille en pixels de l'écran, et échelle d'affichage en pour cent.
#[derive(Clone, Copy, serde::Deserialize)]
pub struct Size {
    width: u16,
    height: u16,
    scale: u32,
}

// Pas `async` : la disposition du clavier se lit sur le fil principal.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn start_screen(
    app: AppHandle,
    sessions: State<'_, Sessions>,
    screens: State<'_, Screens>,
    id: String,
    session: SavedSession,
    size: Size,
    output: Channel<InvokeResponseBody>,
    events: Channel<Event>,
) -> Result<(), String> {
    let folder = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let certificates = Certificates::at(folder.join("certificats-rdp.txt"));
    let Rdp {
        nla,
        program,
        clipboard,
    } = session.rdp.ok_or("Ce n'est pas une session RDP")?;
    let options = Options {
        host: session.target.host,
        port: session.target.port,
        user: session.target.user,
        password: String::new(),
        width: size.width,
        height: size.height,
        scale: size.scale,
        program,
        nla,
        clipboard,
        keyboard: keyboard_layout(),
        fingerprint: None,
    };
    let screen = Opening {
        app: app.clone(),
        id: id.clone(),
        prompter: sessions.prompter(events.clone()),
        certificates,
        output,
        events: events.clone(),
    };

    // Verrou gardé jusqu'à l'insertion : la tâche ne peut pas chercher une session absente.
    let mut live = lock(&screens.0);
    let task = tauri::async_runtime::spawn({
        let id = id.clone();
        async move {
            let server = format!("{}@{}:{}", options.user, options.host, options.port);
            tracing::info!(server, "connexion RDP demandée");
            let end = screen.run(options).await;
            match &end {
                Event::Failed { message, .. } => tracing::warn!(server, "échec RDP : {message}"),
                _ => tracing::info!(server, "session RDP terminée"),
            }
            let _ = events.send(end);
            lock(&app.state::<Screens>().0).remove(&id);
        }
    });
    live.insert(id, Live { remote: None, task });
    Ok(())
}

#[tauri::command]
pub fn end_screen(screens: State<'_, Screens>, id: String) {
    if let Some(live) = lock(&screens.0).remove(&id) {
        tracing::info!("session RDP fermée par l'utilisateur");
        live.task.abort();
        if let Some(remote) = live.remote {
            remote.close();
        }
    }
}

/// L'écran prend le clavier : ce qui a été copié sur ce PC peut s'y coller.
// `async` : une autre application peut faire attendre le presse-papiers.
#[tauri::command]
pub async fn offer_clipboard(app: AppHandle, id: String) {
    let remote = lock(&app.state::<Screens>().0)
        .get(&id)
        .and_then(|live| live.remote.clone());
    let Some(remote) = remote.filter(|remote| remote.shares_clipboard()) else {
        return;
    };
    // Une erreur signifie surtout que le presse-papiers contient autre chose que du texte.
    if let Ok(text) = app.clipboard().read_text()
        && !text.is_empty()
    {
        remote.offer(text);
    }
}

struct Opening {
    app: AppHandle,
    id: String,
    prompter: WindowPrompter,
    certificates: Certificates,
    output: Channel<InvokeResponseBody>,
    events: Channel<Event>,
}

/// Ce qui met fin à une tentative.
enum End {
    Failed(Failure),
    Closed { message: String, lost: bool },
}

impl Opening {
    /// Rend l'événement qui met fin à la session.
    async fn run(self, mut options: Options) -> Event {
        let failed = |message: String| Event::Failed {
            message,
            temporary: false,
        };
        let (host, port) = (options.host.clone(), options.port);
        // Avant toute question : inutile de demander un mot de passe pour un serveur éteint.
        if let Err(error) = reach(&host, port).await {
            return Event::Failed {
                message: error.to_string(),
                temporary: error.is_temporary(),
            };
        }
        let mut known = match self.certificates.known(&host, port) {
            Ok(known) => known,
            Err(error) => return failed(format!("Lecture des certificats impossible : {error}")),
        };
        let secret = Secret::Password {
            user: options.user.clone(),
            host: host.clone(),
            port,
        };
        let mut refused = false;
        loop {
            let Some(password) = self.prompter.secret(secret.clone(), refused).await else {
                return failed(Error::AuthCancelled.to_string());
            };
            options.password = password.to_string();
            refused = loop {
                options.fingerprint.clone_from(&known);
                match self.attempt(options.clone(), secret.clone()).await {
                    Ok(End::Closed { message, lost }) => {
                        return Event::Closed {
                            status: None,
                            lost,
                            message: Some(message),
                        };
                    }
                    Ok(End::Failed(Failure::Refused)) => break true,
                    Ok(End::Failed(Failure::Untrusted(found))) => {
                        let question = self.prompter.accept_certificate(
                            &host,
                            port,
                            found.clone(),
                            known.clone(),
                        );
                        if !question.await {
                            return failed("Certificat du serveur refusé".into());
                        }
                        if let Err(error) = self.certificates.accept(&host, port, &found) {
                            // La personne a donné son accord : il vaut pour cette fois.
                            let message = format!("Certificat non retenu : {error}");
                            let _ = self.events.send(Event::Notice { message });
                        }
                        known = Some(found);
                    }
                    Ok(End::Failed(Failure::Other { message, temporary })) => {
                        return Event::Failed { message, temporary };
                    }
                    Err(message) => return failed(message),
                }
            };
        }
    }

    async fn attempt(&self, options: Options, secret: Secret) -> Result<End, String> {
        let (ended, mut end) = mpsc::unbounded_channel();
        let (output, events) = (self.output.clone(), self.events.clone());
        let app = self.app.clone();
        let mut show = Shown::new(&self.app, &self.id);
        let remote = jackin_rdp::open(options, move |event| {
            let _ = match event {
                jackin_rdp::Event::Tile(tile) => {
                    let _ = output.send(InvokeResponseBody::Raw(show.tile(&tile)));
                    return;
                }
                jackin_rdp::Event::Connected => {
                    tracing::info!("session RDP ouverte");
                    events.send(Event::Connected)
                }
                jackin_rdp::Event::Cursor(cursor) => {
                    events.send(Event::Pointer(Box::new(cursor.into())))
                }
                jackin_rdp::Event::Copied(text) => {
                    if let Err(error) = app.clipboard().write_text(text) {
                        tracing::warn!(%error, "texte copié à distance perdu");
                    }
                    return;
                }
                jackin_rdp::Event::PasswordRefused => {
                    // L'écran distant le dit ; la prochaine connexion le redemandera.
                    vault::forget(&secret);
                    return;
                }
                jackin_rdp::Event::Failed(failure) => {
                    let _ = ended.send(End::Failed(failure));
                    return;
                }
                jackin_rdp::Event::Closed { message, lost } => {
                    let _ = ended.send(End::Closed { message, lost });
                    return;
                }
            };
        })
        .map_err(|error| format!("Session RDP impossible : {error}"))?;
        match lock(&self.app.state::<Screens>().0).get_mut(&self.id) {
            Some(live) => live.remote = Some(remote),
            // Fermée pendant l'ouverture.
            None => remote.close(),
        }
        end.recv()
            .await
            .ok_or_else(|| "La session RDP s'est arrêtée".into())
    }
}

/// Dit vite, et clairement, qu'un serveur ne répond pas.
async fn reach(host: &str, port: u16) -> Result<(), Error> {
    let address = format!("{host}:{port}");
    match timeout(PATIENCE, TcpStream::connect((host, port))).await {
        Ok(Ok(_)) => Ok(()),
        Ok(Err(source)) => Err(Error::Connect { address, source }),
        Err(_) => Err(Error::Timeout(address)),
    }
}

/// Fait passer les images à la page, par la mémoire partagée de WebView2 dès qu'elle est prête.
struct Shown {
    #[cfg(windows)]
    shared: crate::shared::Shared,
}

impl Shown {
    #[cfg_attr(not(windows), allow(unused_variables))]
    fn new(app: &AppHandle, id: &str) -> Self {
        Self {
            #[cfg(windows)]
            shared: crate::shared::Shared::new(app.clone(), id.to_owned()),
        }
    }

    /// Le message à envoyer : l'image, ou l'endroit où la lire.
    fn tile(&mut self, tile: &Tile<'_>) -> Vec<u8> {
        #[cfg(windows)]
        if let Some(message) = self.shared.place(tile) {
            return message;
        }
        let mut message = tile.header().to_vec();
        message.resize(jackin_rdp::HEADER + tile.size(), 0);
        tile.write(&mut message[jackin_rdp::HEADER..]);
        message
    }
}

/// Disposition que Windows utilise ici, pour que le serveur lise les mêmes lettres.
fn keyboard_layout() -> u32 {
    #[cfg(windows)]
    {
        use windows::Win32::UI::Input::KeyboardAndMouse::GetKeyboardLayoutNameW;
        let mut name = [0; 9];
        // SAFETY: le tampon a la taille demandée, zéro final compris.
        if unsafe { GetKeyboardLayoutNameW(&mut name) }.is_ok()
            && let Ok(layout) = u32::from_str_radix(&String::from_utf16_lossy(&name[..8]), 16)
        {
            return layout;
        }
    }
    // Anglais des États-Unis, le choix de Windows quand rien n'est dit.
    0x0409
}

/// Gestes de la page, huit octets chacun : le genre puis trois `u16`, le premier sur deux octets.
pub fn receive(app: &AppHandle, id: &str, gestures: &[u8]) {
    let remote = lock(&app.state::<Screens>().0)
        .get(id)
        .and_then(|live| live.remote.clone());
    let Some(remote) = remote else { return };
    for gesture in gestures.as_chunks::<8>().0 {
        let value = |i: usize| u16::from_le_bytes([gesture[i], gesture[i + 1]]);
        let (a, b, c) = (value(2), value(4), value(6));
        remote.send(match gesture[0] {
            0 => {
                remote.flow.drawn();
                continue;
            }
            1 => Input::Key {
                scancode: a,
                down: b == 1,
            },
            2 => Input::Move { x: a, y: b },
            3 => Input::Button {
                button: a as u8,
                down: b == 1,
            },
            4 => Input::Wheel {
                vertical: b == 1,
                units: a.cast_signed(),
            },
            5 => Input::Release,
            6 => Input::Resize {
                width: a,
                height: b,
                scale: c.into(),
            },
            7 => Input::Locks {
                scroll: a == 1,
                num: b == 1,
                caps: c == 1,
            },
            _ => continue,
        });
    }
}
