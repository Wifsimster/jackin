use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

use russh::{
    ChannelMsg, ChannelReadHalf, ChannelWriteHalf, Disconnect, Preferred,
    client::{self, Handle, Msg},
    keys::{
        Algorithm, HashAlg, PublicKey, PublicKeyOrCertificate, known_hosts::learn_known_hosts_path,
    },
};
use tokio::{
    net::TcpStream,
    sync::{Mutex, Notify, mpsc},
    time::{Instant, timeout, timeout_at},
};

use crate::{
    Auth, Error, HostKeyQuestion, Prompter,
    auth::authenticate,
    known_hosts::{KnownHosts, Verdict, host_name},
    patience::Patience,
    tunnel::{self, Tunnel},
};

/// Pour joindre un serveur, puis pour négocier la connexion.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// Plus long : valider une demande sur son téléphone prend du temps. C'est aussi le délai
/// qu'OpenSSH accorde par défaut.
const AUTH_TIMEOUT: Duration = Duration::from_secs(120);
/// Un serveur muet est déclaré perdu après `KEEPALIVE_MAX + 1` intervalles, soit 40 s.
const KEEPALIVE_INTERVAL: Duration = Duration::from_secs(10);
const KEEPALIVE_MAX: usize = 3;
const MAX_BATCH: usize = 128 * 1024;
/// Volume envoyé à l'interface sans accusé de traitement avant de suspendre la lecture.
const HIGH_WATER: usize = 1024 * 1024;
/// Ce que le serveur peut envoyer d'avance, et qui s'affiche encore après Ctrl+C : avec les 2 Mo de
/// russh, un PC chargé y passait plus d'une seconde. Les tunnels la partagent, d'où ce compromis :
/// 11 Mo/s vers un serveur à 20 ms, contre 25 avec 2 Mo et 6 avec 256 Ko.
const WINDOW: u32 = 512 * 1024;

/// Délai entre deux envois à l'interface. Sous Windows, chacun occupe le fil principal de la fenêtre,
/// par où passe aussi Ctrl+C : cent par seconde l'ont retenu jusqu'à 14 s.
#[derive(Default)]
struct Pace {
    /// Temps passé à recevoir, dont on retire les pauses.
    flowing: Duration,
}

impl Pace {
    /// Pour qu'un écran redessiné arrive en une ou deux fois.
    const SHORT: Duration = Duration::from_millis(10);
    /// Pour un gros fichier, reconnu à sa durée.
    const LONG: Duration = Duration::from_millis(50);
    const LONG_AFTER: Duration = Duration::from_millis(200);

    /// `pause` : attente du premier morceau, `busy` : réception des suivants. Un à-coup n'arrête pas
    /// un gros fichier ; un défilement, fait surtout de pauses, n'en devient jamais un.
    fn after(&mut self, pause: Duration, busy: Duration) -> Duration {
        self.flowing = (self.flowing + busy)
            .min(2 * Self::LONG_AFTER)
            .saturating_sub(pause);
        if self.flowing > Self::LONG_AFTER {
            Self::LONG
        } else {
            Self::SHORT
        }
    }
}

/// Un serveur à traverser ou à atteindre.
#[derive(Debug, Clone)]
pub struct Hop {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub auth: Auth,
}

#[derive(Debug, Clone)]
pub struct SessionOptions {
    /// Bastions, dans l'ordre où les traverser.
    pub jumps: Vec<Hop>,
    pub target: Hop,
    pub known_hosts: PathBuf,
}

pub(crate) struct Client {
    host: String,
    port: u16,
    known_hosts: PathBuf,
    /// Types de clés demandés au serveur, les types déjà connus en premier.
    requested: Vec<Algorithm>,
    prompter: Arc<dyn Prompter>,
}

fn described(key: &PublicKey) -> String {
    format!("{} {}", key.algorithm(), key.fingerprint(HashAlg::Sha256))
}

impl client::Handler for Client {
    type Error = Error;

    async fn check_server_key(&mut self, key: &PublicKeyOrCertificate) -> Result<bool, Error> {
        let key = key.public_key();
        // Relu à chaque fois : la clé est aussi vérifiée quand la connexion renouvelle ses clés.
        let known = KnownHosts::read(&self.known_hosts, &self.host, self.port)
            .map_err(|e| Error::KnownHosts(e.to_string()))?;
        let file = || self.known_hosts.display().to_string();
        match known.check(&key, &self.requested) {
            Verdict::Known => return Ok(true),
            Verdict::Changed(recorded) => {
                return Err(Error::HostKeyChanged {
                    received: described(&key),
                    known: described(&recorded.key),
                    file: file(),
                    line: recorded.line,
                    name: host_name(&self.host, self.port),
                });
            }
            Verdict::Revoked(recorded) => {
                return Err(Error::HostKeyRevoked {
                    received: described(&key),
                    file: file(),
                    line: recorded.line,
                });
            }
            Verdict::Unknown => {}
        }
        let accepted = self
            .prompter
            .accept_host_key(HostKeyQuestion {
                host: self.host.clone(),
                port: self.port,
                algorithm: key.algorithm().to_string(),
                fingerprint: key.fingerprint(HashAlg::Sha256).to_string(),
                known_with_other_type: !known.is_empty(),
            })
            .await;
        if !accepted {
            return Err(Error::HostKeyRejected);
        }
        let host = self.host.to_ascii_lowercase();
        learn_known_hosts_path(&host, self.port, &key, &self.known_hosts)
            .map_err(|e| Error::KnownHosts(e.to_string()))?;
        Ok(true)
    }
}

pub struct Session {
    pub(crate) handle: Arc<Handle<Client>>,
    /// Les bastions portent la connexion : les abandonner la couperait.
    _jumps: Vec<Handle<Client>>,
    /// Ouverts à la demande, fermés avec la session.
    tunnels: Mutex<HashMap<(String, u16), Tunnel>>,
}

impl Session {
    pub async fn connect(
        options: SessionOptions,
        prompter: Arc<dyn Prompter>,
    ) -> Result<Self, Error> {
        let patience = Arc::new(Patience::new(prompter));
        let mut route: Vec<(String, Handle<Client>)> = Vec::new();
        for hop in options.jumps.iter().chain([&options.target]) {
            let address = format!("{}:{}", hop.host, hop.port);
            let requested = KnownHosts::read(&options.known_hosts, &hop.host, hop.port)
                .map_err(|e| Error::KnownHosts(e.to_string()))?
                .prefer(&Preferred::DEFAULT.key);
            let config = Arc::new(client::Config {
                keepalive_interval: Some(KEEPALIVE_INTERVAL),
                keepalive_max: KEEPALIVE_MAX,
                window_size: WINDOW,
                preferred: Preferred {
                    key: requested.clone().into(),
                    ..Preferred::DEFAULT
                },
                ..Default::default()
            });
            let client = Client {
                host: hop.host.clone(),
                port: hop.port,
                known_hosts: options.known_hosts.clone(),
                requested,
                prompter: patience.clone(),
            };
            let negotiated = if let Some((jump, previous)) = route.last() {
                let channel = timeout(
                    CONNECT_TIMEOUT,
                    previous.channel_open_direct_tcpip(
                        hop.host.clone(),
                        hop.port.into(),
                        "127.0.0.1",
                        0,
                    ),
                )
                .await
                .map_err(|_| Error::Timeout(address.clone()))?
                .map_err(|source| Error::Jump {
                    jump: jump.clone(),
                    address: address.clone(),
                    source: Box::new(source),
                })?;
                let stream = channel.into_stream();
                patience
                    .limit(
                        CONNECT_TIMEOUT,
                        client::connect_stream(config, stream, client),
                    )
                    .await
            } else {
                let stream = dial(hop, &address).await?;
                patience
                    .limit(
                        CONNECT_TIMEOUT,
                        client::connect_stream(config, stream, client),
                    )
                    .await
            };
            let mut handle = negotiated.ok_or_else(|| Error::Timeout(address.clone()))??;
            patience
                .limit(
                    AUTH_TIMEOUT,
                    authenticate(&mut handle, hop, patience.as_ref()),
                )
                .await
                .ok_or_else(|| Error::Timeout(address.clone()))??;
            route.push((address, handle));
        }
        let mut handles: Vec<_> = route.into_iter().map(|(_, handle)| handle).collect();
        let target = handles.pop().expect("la cible est toujours parcourue");
        Ok(Self {
            handle: Arc::new(target),
            _jumps: handles,
            tunnels: Mutex::default(),
        })
    }

    pub async fn shell(&self, cols: u32, rows: u32) -> Result<Shell, Error> {
        let mut channel = self.handle.channel_open_session().await?;
        channel
            .request_pty(true, "xterm-256color", cols, rows, 0, 0, &[])
            .await?;
        channel.request_shell(true).await?;
        let mut confirmed = 0;
        while confirmed < 2 {
            match channel.wait().await {
                Some(ChannelMsg::Success) => confirmed += 1,
                Some(ChannelMsg::Failure | ChannelMsg::Close) | None => {
                    return Err(Error::ShellRefused);
                }
                Some(_) => {}
            }
        }
        let (read, write) = channel.split();
        Ok(Shell { read, write })
    }

    /// Port local qui mène à `host:port`, vu du serveur. Échoue si rien n'y répond : ouvrir le
    /// navigateur n'afficherait qu'une erreur sans rapport.
    pub async fn reach(&self, host: String, port: u16) -> Result<u16, Error> {
        // Verrou gardé jusqu'au bout : deux clics rapprochés partagent le même tunnel.
        let mut tunnels = self.tunnels.lock().await;
        tunnel::probe(&self.handle, &host, port).await?;
        let target = (host, port);
        if let Some(tunnel) = tunnels.get(&target) {
            return Ok(tunnel.local_port);
        }
        let tunnel = Tunnel::open(self.handle.clone(), target.0.clone(), port).await?;
        let local_port = tunnel.local_port;
        tunnels.insert(target, tunnel);
        Ok(local_port)
    }

    pub async fn disconnect(&self) {
        let _ = self
            .handle
            .disconnect(Disconnect::ByApplication, "", "")
            .await;
    }
}

async fn dial(hop: &Hop, address: &str) -> Result<TcpStream, Error> {
    let stream = timeout(
        CONNECT_TIMEOUT,
        TcpStream::connect((hop.host.as_str(), hop.port)),
    )
    .await
    .map_err(|_| Error::Timeout(address.into()))?
    .map_err(|source| Error::Connect {
        address: address.into(),
        source,
    })?;
    // Sans cela, chaque frappe peut attendre l'accusé TCP de la précédente.
    let _ = stream.set_nodelay(true);
    Ok(stream)
}

pub enum Input {
    Data(Vec<u8>),
    Resize { cols: u32, rows: u32 },
}

/// Contrôle de flux : ce que l'interface n'a pas encore fini d'afficher.
#[derive(Default)]
pub struct Credits {
    pending: AtomicUsize,
    freed: Notify,
}

impl Credits {
    pub fn acknowledge(&self, bytes: usize) {
        let _ = self
            .pending
            .try_update(Ordering::AcqRel, Ordering::Acquire, |p| {
                Some(p.saturating_sub(bytes))
            });
        self.freed.notify_one();
    }

    /// `typed` laisse passer un envoi de plus.
    async fn wait_for_room(&self, typed: &Notify) {
        while self.pending.load(Ordering::Acquire) >= HIGH_WATER {
            tokio::select! {
                () = self.freed.notified() => {}
                () = typed.notified() => return,
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    /// Le shell s'est terminé, avec son code s'il en a donné un.
    Exited(Option<u32>),
    /// Connexion coupée, ou shell arrêté par le serveur, par exemple quand il redémarre.
    Lost,
}

pub struct Shell {
    read: ChannelReadHalf,
    write: ChannelWriteHalf<Msg>,
}

impl Shell {
    /// Relie le terminal à l'interface jusqu'à la fin du shell.
    pub async fn run(
        self,
        mut input: mpsc::UnboundedReceiver<Input>,
        credits: Arc<Credits>,
        mut output: impl FnMut(Vec<u8>) + Send,
    ) -> End {
        let Self { mut read, write } = self;
        // Écriture à part : Ctrl+C doit partir même quand la lecture est suspendue. Mais russh n'écrit
        // plus dès que 100 paquets attendent d'être lus : chaque frappe en fait donc lire.
        let typed = Notify::new();
        let writer = async {
            while let Some(message) = input.recv().await {
                let sent = match message {
                    Input::Data(data) => write.data_bytes(data).await,
                    Input::Resize { cols, rows } => write.window_change(cols, rows, 0, 0).await,
                };
                if sent.is_err() {
                    break;
                }
                typed.notify_one();
            }
            // Attend la fin côté lecture.
            std::future::pending::<()>().await
        };
        let reader = async {
            let mut status = None;
            let mut killed = false;
            let mut batch = Vec::new();
            let mut next_output = Instant::now();
            let mut pace = Pace::default();
            loop {
                credits.wait_for_room(&typed).await;
                let asked = Instant::now();
                let mut next = read.wait().await;
                let pause = asked.elapsed();
                let mut end = None;
                // Regroupe un flot de petits morceaux, sans jamais retarder un écho isolé.
                loop {
                    match next {
                        Some(ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. }) => {
                            batch.extend_from_slice(&data);
                        }
                        Some(ChannelMsg::ExitStatus { exit_status }) => status = Some(exit_status),
                        Some(ChannelMsg::ExitSignal { .. }) => killed = true,
                        Some(ChannelMsg::Close) if !killed => {
                            end = Some(End::Exited(status));
                            break;
                        }
                        Some(ChannelMsg::Close) | None => {
                            end = Some(status.map_or(End::Lost, |code| End::Exited(Some(code))));
                            break;
                        }
                        Some(_) => {}
                    }
                    if batch.len() >= MAX_BATCH {
                        break;
                    }
                    match timeout_at(next_output, read.wait()).await {
                        Ok(message) => next = message,
                        Err(_) => break,
                    }
                }
                if !batch.is_empty() {
                    credits.pending.fetch_add(batch.len(), Ordering::AcqRel);
                    output(std::mem::take(&mut batch));
                    next_output = Instant::now() + pace.after(pause, asked.elapsed() - pause);
                }
                if let Some(end) = end {
                    return end;
                }
            }
        };
        tokio::select! {
            end = reader => end,
            () = writer => End::Lost,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Les délais choisis pour une suite de (pause, réception), en millisecondes.
    fn delays(flow: impl IntoIterator<Item = (u64, u64)>) -> Vec<u64> {
        let mut pace = Pace::default();
        flow.into_iter()
            .map(|(pause, busy)| {
                let [pause, busy] = [pause, busy].map(Duration::from_millis);
                pace.after(pause, busy).as_millis() as u64
            })
            .collect()
    }

    #[test]
    fn a_big_file_is_sent_less_often_despite_hiccups() {
        let start = delays([(1, 9); 40]);
        assert_eq!((start[0], start[39]), (10, 50));
        let hiccups = (0..100).map(|i| if i % 10 == 9 { (120, 50) } else { (1, 49) });
        let delays = delays([(1, 9); 40].into_iter().chain(hiccups));
        assert!(delays[40..].iter().all(|delay| *delay == 50), "{delays:?}");
    }

    #[test]
    fn a_redrawn_screen_is_never_slowed() {
        // Touche maintenue dans vim : trente écrans par seconde, chacun en deux envois.
        let scroll = delays([(20, 3), (0, 10)].repeat(300));
        assert!(scroll.iter().all(|delay| *delay == 10));
        // Un écran entier, puis plus rien.
        assert!(
            delays([(500, 0), (0, 10), (0, 10)])
                .iter()
                .all(|d| *d == 10)
        );
    }
}
