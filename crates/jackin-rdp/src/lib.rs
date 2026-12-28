//! Bureau à distance : une session RDP, dont l'image sort en morceaux RGBA prêts pour un canvas.

mod certificates;
mod clipboard;
mod ending;
mod screen;

use std::{
    io,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

use ironrdp_client::{
    config::{ClipboardType, Config, ConfigBuilder, Destination},
    output_channel::output_channel,
    rdp::{RdpClient, RdpInputEvent, RdpInputSender, RdpOutputEvent},
};
use ironrdp_input::{
    Database, MouseButton, MousePosition, Operation, Scancode, WheelRotations, synchronize_event,
};
use ironrdp_pdu::rdp::capability_sets::MajorPlatformType;
use sha2::{Digest, Sha256};
use tokio::sync::{Notify, mpsc};

pub use certificates::Certificates;
use clipboard::Clipboard;
pub use ending::Failure;
use screen::Screen;
pub use screen::{HEADER, Tile};

/// Négociation, authentification et ouverture de l'écran comprises.
const PATIENCE: Duration = Duration::from_secs(60);

#[derive(Clone)]
pub struct Options {
    pub host: String,
    pub port: u16,
    /// `DOMAINE\utilisateur`, `utilisateur@domaine` ou un compte du serveur.
    pub user: String,
    pub password: String,
    pub width: u16,
    pub height: u16,
    /// Échelle d'affichage du PC, en pour cent.
    pub scale: u32,
    /// Lancé à la place du bureau : `psm /u … /a … /c …` pour CyberArk. Vide pour le bureau.
    pub program: String,
    /// Authentification avant l'ouverture de la session. Certains PSM demandent de s'en passer.
    pub nla: bool,
    /// Le texte copié passe d'un côté à l'autre.
    pub clipboard: bool,
    /// Disposition Windows du clavier, `0x040c` pour l'AZERTY français.
    pub keyboard: u32,
    /// Empreinte SHA-256 acceptée, pour un certificat que ce PC ne reconnaît pas.
    pub fingerprint: Option<String>,
}

pub enum Event<'a> {
    Connected,
    Tile(Tile<'a>),
    Cursor(Cursor),
    /// Texte copié dans le bureau distant.
    Copied(String),
    /// Le mot de passe n'ouvre pas la session, qui attend sur son écran d'accueil.
    PasswordRefused,
    /// La session ne s'est pas ouverte. Dernier événement.
    Failed(Failure),
    /// Dernier événement. `lost` : se reconnecter a un sens.
    Closed {
        message: String,
        lost: bool,
    },
}

#[derive(Debug)]
pub enum Cursor {
    Default,
    Hidden,
    Bitmap {
        width: u16,
        height: u16,
        x: u16,
        y: u16,
        rgba: Vec<u8>,
    },
}

#[derive(Debug, Clone, Copy)]
pub enum Input {
    Key {
        scancode: u16,
        down: bool,
    },
    Move {
        x: u16,
        y: u16,
    },
    Button {
        button: u8,
        down: bool,
    },
    Wheel {
        vertical: bool,
        units: i16,
    },
    /// La fenêtre perd le clavier : aucune touche ne doit rester enfoncée là-bas.
    Release,
    /// Verrouillages du clavier de ce PC : le pavé numérique y écrit les mêmes chiffres.
    Locks {
        scroll: bool,
        num: bool,
        caps: bool,
    },
    Resize {
        width: u16,
        height: u16,
        scale: u32,
    },
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Changer la taille pendant que Windows ouvre la session la ferait rouvrir par IronRDP, qui attend
/// une réponse que le serveur ne donne qu'ensuite. La dernière taille demandée est donc gardée.
#[derive(Default)]
struct Sizing {
    open: bool,
    held: Option<RdpInputEvent>,
}

impl Sizing {
    /// Rend la demande si elle peut partir maintenant.
    fn ask(&mut self, resize: RdpInputEvent) -> Option<RdpInputEvent> {
        if self.open {
            return Some(resize);
        }
        self.held = Some(resize);
        None
    }

    fn open(&mut self) -> Option<RdpInputEvent> {
        self.open = true;
        self.held.take()
    }
}

/// Tous les serveurs n'annoncent pas que la session est ouverte : passé ce délai, elle est tenue
/// pour telle.
const SETTLED: Duration = Duration::from_secs(30);

/// Images envoyées que la page n'a pas encore dessinées.
#[derive(Default)]
pub struct Flow {
    pending: AtomicUsize,
    freed: Notify,
}

/// Une image se dessine pendant que la suivante voyage ; au-delà, les zones se regroupent.
const IN_FLIGHT: usize = 2;

impl Flow {
    pub fn drawn(&self) {
        let _ = self
            .pending
            .try_update(Ordering::AcqRel, Ordering::Acquire, |p| {
                Some(p.saturating_sub(1))
            });
        self.freed.notify_one();
    }

    async fn room(&self) {
        while self.pending.load(Ordering::Acquire) >= IN_FLIGHT {
            self.freed.notified().await;
        }
    }
}

pub struct Remote {
    sender: RdpInputSender,
    keys: Mutex<Database>,
    sizing: Arc<Mutex<Sizing>>,
    /// Absent si la session ne le partage pas.
    clipboard: Option<Clipboard>,
    pub flow: Arc<Flow>,
}

impl Remote {
    pub fn send(&self, input: Input) {
        let event = match input {
            Input::Resize {
                width,
                height,
                scale,
            } => {
                let resize = RdpInputEvent::Resize {
                    width: even(width.clamp(200, 8192)),
                    height: height.clamp(200, 8192),
                    scale_factor: scale,
                    physical_size: None,
                };
                let Some(resize) = lock(&self.sizing).ask(resize) else {
                    return;
                };
                resize
            }
            Input::Locks { scroll, num, caps } => RdpInputEvent::FastPath(
                std::iter::once(synchronize_event(scroll, num, caps, false)).collect(),
            ),
            Input::Release => RdpInputEvent::FastPath(self.keys().release_all()),
            input => {
                let operation = match input {
                    Input::Key {
                        scancode,
                        down: true,
                    } => Operation::KeyPressed(Scancode::from_u16(scancode)),
                    Input::Key { scancode, .. } => {
                        Operation::KeyReleased(Scancode::from_u16(scancode))
                    }
                    Input::Move { x, y } => Operation::MouseMove(MousePosition { x, y }),
                    Input::Button { button, down } => {
                        let Some(button) = MouseButton::from_web_button(button) else {
                            return;
                        };
                        if down {
                            Operation::MouseButtonPressed(button)
                        } else {
                            Operation::MouseButtonReleased(button)
                        }
                    }
                    Input::Wheel { vertical, units } => Operation::WheelRotations(WheelRotations {
                        is_vertical: vertical,
                        rotation_units: units,
                    }),
                    Input::Release | Input::Locks { .. } | Input::Resize { .. } => {
                        unreachable!("traités plus haut")
                    }
                };
                let events = self.keys().apply([operation]);
                if events.is_empty() {
                    return;
                }
                RdpInputEvent::FastPath(events)
            }
        };
        if self.sender.try_send(event).is_err() {
            tracing::warn!("geste perdu : la session ne suit plus");
        }
    }

    pub fn shares_clipboard(&self) -> bool {
        self.clipboard.is_some()
    }

    /// Texte du presse-papiers de ce PC, à coller là-bas.
    pub fn offer(&self, text: String) {
        if let Some(clipboard) = &self.clipboard {
            clipboard.offer(text);
        }
    }

    pub fn close(&self) {
        self.sender.request_close();
    }

    fn keys(&self) -> MutexGuard<'_, Database> {
        lock(&self.keys)
    }
}

/// Ouvre la session sur son propre fil : IronRDP ne se laisse pas déplacer d'un fil à l'autre.
pub fn open(
    options: Options,
    mut emit: impl FnMut(Event<'_>) + Send + 'static,
) -> io::Result<Arc<Remote>> {
    let untrusted = Arc::new(Mutex::new(None));
    let shares_clipboard = options.clipboard;
    let config = config(options, untrusted.clone()).map_err(io::Error::other)?;
    // Assez pour regrouper les zones d'une même image, trop peu pour prendre du retard.
    let (sender, mut output) = output_channel(64);
    let announced = Arc::new(Mutex::new(None));
    let mut client = RdpClient::new(config, sender)
        .with_desktop_updates()
        .with_server_error_info_handler(Box::new({
            let announced = announced.clone();
            move |info| *lock(&announced) = Some(info.as_u32())
        }));
    let (copy, mut copied) = mpsc::unbounded_channel();
    let clipboard = shares_clipboard.then(|| {
        let sender = client.input_sender();
        // Échoue seulement quand la session se termine.
        let send = move |message| drop(sender.send_clipboard(message));
        Clipboard::new(send, copy)
    });
    if let Some(clipboard) = &clipboard {
        client = client.with_cliprdr_backend_factory(Box::new(clipboard.clone()));
    }
    let flow = Arc::new(Flow::default());
    let sizing = Arc::new(Mutex::new(Sizing::default()));
    let resizer = client.input_sender();
    let remote = Arc::new(Remote {
        sizing: sizing.clone(),
        clipboard,
        sender: client.input_sender(),
        keys: Mutex::new(Database::new()),
        flow: flow.clone(),
    });

    let session = move || async move {
        let show = async {
            let mut screen = Screen::default();
            let mut ended = false;
            let mut settled = None;
            let settle = || {
                if let Some(resize) = lock(&sizing).open()
                    && resizer.try_send(resize).is_err()
                {
                    tracing::warn!("changement de taille perdu");
                }
            };
            loop {
                tokio::select! {
                    // Les zones arrivées pendant l'attente rejoignent la même image.
                    biased;
                    event = output.recv() => match event {
                        Some(RdpOutputEvent::DesktopUpdate(update)) => screen.apply(update),
                        Some(RdpOutputEvent::Connected) => {
                            lock(&sizing).open = false;
                            settled = Some(tokio::time::Instant::now() + SETTLED);
                            emit(Event::Connected);
                        }
                        Some(RdpOutputEvent::LoginComplete) => {
                            tracing::info!("session Windows ouverte");
                            settled = None;
                            settle();
                        }
                        Some(RdpOutputEvent::DisplayResizeFallback(reason)) => {
                            tracing::warn!("reconnexion pour changer de taille : {reason:?}");
                        }
                        Some(RdpOutputEvent::PointerDefault) => emit(Event::Cursor(Cursor::Default)),
                        Some(RdpOutputEvent::PointerHidden) => emit(Event::Cursor(Cursor::Hidden)),
                        Some(RdpOutputEvent::PointerBitmap(p)) => emit(Event::Cursor(Cursor::Bitmap {
                            width: p.width,
                            height: p.height,
                            x: p.hotspot_x,
                            y: p.hotspot_y,
                            rgba: p.bitmap_data.clone(),
                        })),
                        Some(RdpOutputEvent::LogonError(info)) if ending::is_refused_logon(&info) => {
                            emit(Event::PasswordRefused);
                        }
                        Some(RdpOutputEvent::ConnectionFailure(error)) => {
                            ended = true;
                            emit(Event::Failed(match lock(&untrusted).take() {
                                Some(fingerprint) => Failure::Untrusted(fingerprint),
                                None => ending::failure(&error),
                            }));
                        }
                        Some(RdpOutputEvent::Terminated(end)) => {
                            ended = true;
                            let code = lock(&announced).take();
                            tracing::info!("fin de la session RDP : code {code:?}, {end:?}");
                            let known = code.and_then(ending::announced);
                            let (message, lost) = match (known, end) {
                                (Some((message, lost)), _) => (message.into(), lost),
                                (None, Ok(_)) if code.is_none() => ("Session terminée".into(), false),
                                (None, Ok(reason)) => (reason.description(), false),
                                (None, Err(error)) => {
                                    tracing::warn!("session RDP coupée : {error:?}");
                                    ("Connexion coupée".into(), true)
                                }
                            };
                            emit(Event::Closed { message, lost });
                        }
                        Some(_) => {}
                        None => break,
                    },
                    Some(text) = copied.recv() => emit(Event::Copied(text)),
                    () = tokio::time::sleep_until(settled.unwrap_or_else(tokio::time::Instant::now)),
                        if settled.is_some() =>
                    {
                        settled = None;
                        settle();
                    }
                    () = flow.room(), if screen.is_dirty() => {
                        if let Some(tile) = screen.take() {
                            flow.pending.fetch_add(1, Ordering::AcqRel);
                            emit(Event::Tile(tile));
                        }
                    }
                }
            }
            if !ended {
                emit(Event::Closed {
                    message: "Session terminée".into(),
                    lost: false,
                });
            }
        };
        tokio::join!(client.run(), show);
    };
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    std::thread::Builder::new()
        .name("rdp".into())
        .spawn(move || runtime.block_on(session()))?;
    Ok(remote)
}

fn config(options: Options, untrusted: Arc<Mutex<Option<String>>>) -> Result<Config, String> {
    let known = options.fingerprint;
    let (domain, user) = split_user(&options.user);
    let mut builder = ConfigBuilder::new()
        .with_destination(Destination::from_parts(options.host, options.port))
        .with_username(user)
        .with_password(options.password)
        .with_client_build(0)
        .with_client_dir("C:\\Windows\\System32\\mstscax.dll")
        .with_client_name("JackIn")
        .with_platform(if cfg!(windows) {
            MajorPlatformType::WINDOWS
        } else {
            MajorPlatformType::UNIX
        })
        .with_keyboard_layout(options.keyboard)
        .with_desktop_width(even(options.width))
        .with_desktop_height(options.height)
        .with_desktop_scale_factor(options.scale)
        .with_connection_timeout(PATIENCE)
        .with_credssp(options.nla)
        .with_clipboard(if options.clipboard {
            ClipboardType::Enable
        } else {
            ClipboardType::Disable
        })
        // Sans NLA, le mot de passe donné ouvre quand même la session.
        .with_autologon(true)
        // Par défaut, IronRDP accepte n'importe quel certificat.
        .with_certificate_validation(ironrdp_tls::CertificateValidation::Strict)
        .with_certificate_validation_callback(Arc::new(move |der, _, reason| {
            let found = fingerprint(der);
            let accepted = known.as_deref() == Some(&found);
            if !accepted {
                tracing::info!(reason, "certificat à confirmer : {found}");
                *lock(&untrusted) = Some(found);
            }
            accepted
        }));
    if let Some(domain) = domain {
        builder = builder.with_domain(domain);
    }
    if !options.program.is_empty() {
        builder = builder.with_alternate_shell(options.program);
    }
    builder.build().map_err(|error| format!("{error:#}"))
}

/// Le protocole n'accepte que des largeurs paires.
fn even(width: u16) -> u16 {
    width & !1
}

fn split_user(user: &str) -> (Option<&str>, &str) {
    match user.split_once('\\') {
        // `.\bob` désigne un compte du serveur, comme dans Windows.
        Some((domain, user)) => (Some(domain).filter(|d| !matches!(*d, "" | ".")), user),
        None => (None, user),
    }
}

fn fingerprint(der: &[u8]) -> String {
    let hex: Vec<_> = Sha256::digest(der)
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect();
    hex.join(":")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_domain_comes_with_the_user() {
        assert_eq!(split_user(r"CORP\bob"), (Some("CORP"), "bob"));
        assert_eq!(split_user(r".\bob"), (None, "bob"));
        assert_eq!(split_user("bob@corp.example"), (None, "bob@corp.example"));
    }

    #[test]
    fn a_new_size_waits_for_the_session_to_open() {
        let resize = |width| RdpInputEvent::Resize {
            width,
            height: 600,
            scale_factor: 100,
            physical_size: None,
        };
        let mut sizing = Sizing::default();
        assert!(sizing.ask(resize(800)).is_none());
        assert!(sizing.ask(resize(1000)).is_none());
        // Seule la dernière compte.
        assert!(matches!(
            sizing.open(),
            Some(RdpInputEvent::Resize { width: 1000, .. })
        ));
        assert!(sizing.open().is_none());
        assert!(sizing.ask(resize(900)).is_some());
    }

    #[tokio::test]
    async fn two_tiles_travel_until_the_page_draws_one() {
        let flow = Flow::default();
        flow.pending.store(IN_FLIGHT, Ordering::Release);
        let full = tokio::time::timeout(Duration::from_millis(20), flow.room()).await;
        assert!(full.is_err());
        flow.drawn();
        flow.room().await;
        // Un accusé en trop ne donne pas plus de place.
        flow.drawn();
        flow.drawn();
        flow.drawn();
        assert_eq!(flow.pending.load(Ordering::Acquire), 0);
    }
}
