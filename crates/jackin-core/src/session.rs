use std::{
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

use futures_util::FutureExt;
use russh::{
    ChannelMsg, ChannelReadHalf, ChannelWriteHalf, Disconnect, Preferred,
    client::{self, Handle, Msg},
    keys::{
        HashAlg, PublicKeyOrCertificate,
        known_hosts::{known_host_keys_path, learn_known_hosts_path},
    },
};
use tokio::{
    net::TcpStream,
    sync::{Notify, mpsc},
    time::timeout,
};

use crate::{Auth, Error, HostKeyQuestion, Prompter, Tunnel, auth::authenticate};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_BATCH: usize = 128 * 1024;
/// Volume envoyé à l'interface sans accusé de traitement avant de suspendre la lecture.
const HIGH_WATER: usize = 1024 * 1024;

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
    prompter: Arc<dyn Prompter>,
}

impl client::Handler for Client {
    type Error = Error;

    async fn check_server_key(&mut self, key: &PublicKeyOrCertificate) -> Result<bool, Error> {
        let key = key.public_key();
        let known = if self.known_hosts.exists() {
            known_host_keys_path(&self.host, self.port, &self.known_hosts)
                .map_err(|e| Error::KnownHosts(e.to_string()))?
        } else {
            Vec::new()
        };
        if known
            .iter()
            .any(|(_, recorded)| recorded.key_data() == key.key_data())
        {
            return Ok(true);
        }
        let received = key.fingerprint(HashAlg::Sha256).to_string();
        if let Some((line, recorded)) = known
            .iter()
            .find(|(_, recorded)| recorded.algorithm() == key.algorithm())
        {
            return Err(Error::HostKeyChanged {
                received,
                known: recorded.fingerprint(HashAlg::Sha256).to_string(),
                file: self.known_hosts.display().to_string(),
                line: *line,
            });
        }
        let accepted = self
            .prompter
            .accept_host_key(HostKeyQuestion {
                host: self.host.clone(),
                port: self.port,
                algorithm: key.algorithm().to_string(),
                fingerprint: received,
                known_with_other_type: !known.is_empty(),
            })
            .await;
        if !accepted {
            return Err(Error::HostKeyRejected);
        }
        learn_known_hosts_path(&self.host, self.port, &key, &self.known_hosts)
            .map_err(|e| Error::KnownHosts(e.to_string()))?;
        Ok(true)
    }
}

pub struct Session {
    pub(crate) handle: Arc<Handle<Client>>,
    /// Les bastions portent la connexion : les abandonner la couperait.
    _jumps: Vec<Handle<Client>>,
}

impl Session {
    pub async fn connect(
        options: SessionOptions,
        prompter: Arc<dyn Prompter>,
    ) -> Result<Self, Error> {
        let config = Arc::new(client::Config {
            keepalive_interval: Some(Duration::from_secs(30)),
            preferred: Preferred::default(),
            ..Default::default()
        });
        let mut route: Vec<(String, Handle<Client>)> = Vec::new();
        for hop in options.jumps.iter().chain([&options.target]) {
            let address = format!("{}:{}", hop.host, hop.port);
            let client = Client {
                host: hop.host.clone(),
                port: hop.port,
                known_hosts: options.known_hosts.clone(),
                prompter: prompter.clone(),
            };
            let mut handle = if let Some((jump, previous)) = route.last() {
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
                client::connect_stream(config.clone(), channel.into_stream(), client).await?
            } else {
                let stream = dial(hop, &address).await?;
                client::connect_stream(config.clone(), stream, client).await?
            };
            authenticate(&mut handle, hop, prompter.as_ref()).await?;
            route.push((address, handle));
        }
        let mut handles: Vec<_> = route.into_iter().map(|(_, handle)| handle).collect();
        let target = handles.pop().expect("la cible est toujours parcourue");
        Ok(Self {
            handle: Arc::new(target),
            _jumps: handles,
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

    pub async fn tunnel(&self, host: String, port: u16) -> Result<Tunnel, Error> {
        Tunnel::open(self.handle.clone(), host, port).await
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

    async fn wait_for_room(&self) {
        while self.pending.load(Ordering::Acquire) >= HIGH_WATER {
            self.freed.notified().await;
        }
    }
}

pub struct Shell {
    read: ChannelReadHalf,
    write: ChannelWriteHalf<Msg>,
}

impl Shell {
    /// Relie le terminal à l'interface jusqu'à la fin du shell. Retourne son code de sortie, ou
    /// `None` si la connexion a été coupée.
    pub async fn run(
        self,
        mut input: mpsc::UnboundedReceiver<Input>,
        credits: Arc<Credits>,
        mut output: impl FnMut(Vec<u8>) + Send,
    ) -> Option<u32> {
        let Self { mut read, write } = self;
        // Écriture à part : Ctrl+C doit partir même quand la lecture est suspendue.
        let writer = async {
            while let Some(message) = input.recv().await {
                let sent = match message {
                    Input::Data(data) => write.data_bytes(data).await,
                    Input::Resize { cols, rows } => write.window_change(cols, rows, 0, 0).await,
                };
                if sent.is_err() {
                    break;
                }
            }
            // Attend la fin côté lecture.
            std::future::pending::<()>().await
        };
        let reader = async {
            let mut status = None;
            let mut batch = Vec::new();
            loop {
                credits.wait_for_room().await;
                let mut next = read.wait().await;
                let mut ended = false;
                // Regroupe ce qui est déjà arrivé, sans jamais retarder un écho isolé.
                loop {
                    match next {
                        Some(ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. }) => {
                            batch.extend_from_slice(&data);
                        }
                        Some(ChannelMsg::ExitStatus { exit_status }) => status = Some(exit_status),
                        Some(ChannelMsg::Close) | None => {
                            ended = true;
                            break;
                        }
                        Some(_) => {}
                    }
                    if batch.len() >= MAX_BATCH {
                        break;
                    }
                    match read.wait().now_or_never() {
                        Some(message) => next = message,
                        None => break,
                    }
                }
                if !batch.is_empty() {
                    credits.pending.fetch_add(batch.len(), Ordering::AcqRel);
                    output(std::mem::take(&mut batch));
                }
                if ended {
                    return status;
                }
            }
        };
        tokio::select! {
            status = reader => status,
            () = writer => None,
        }
    }
}
