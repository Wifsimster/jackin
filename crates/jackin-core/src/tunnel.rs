use std::{
    net::SocketAddr,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use russh::{
    Channel, ChannelOpenFailure,
    client::{Handle, Msg},
};
use tokio::{io::copy_bidirectional, net::TcpListener, task::JoinSet, time::timeout};

use crate::{Error, session::Client};

const PROBE_TIMEOUT: Duration = Duration::from_secs(10);

/// Tunnel local vers un port du serveur. Se ferme quand il est abandonné.
pub(crate) struct Tunnel {
    pub local_port: u16,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Tunnel {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn open_channel(
    handle: &Handle<Client>,
    host: &str,
    port: u16,
    peer: SocketAddr,
) -> Result<Channel<Msg>, Error> {
    handle
        .channel_open_direct_tcpip(host, port.into(), peer.ip().to_string(), peer.port().into())
        .await
        .map_err(|error| match error {
            russh::Error::ChannelOpenFailure(ChannelOpenFailure::ConnectFailed) => {
                Error::TunnelUnanswered(format!("{host}:{port}"))
            }
            russh::Error::ChannelOpenFailure(ChannelOpenFailure::AdministrativelyProhibited) => {
                Error::TunnelForbidden
            }
            other => other.into(),
        })
}

/// Vérifie que le serveur accepte le tunnel et que quelque chose répond au bout.
pub(crate) async fn probe(handle: &Handle<Client>, host: &str, port: u16) -> Result<(), Error> {
    let nobody = SocketAddr::from(([127, 0, 0, 1], 0));
    let channel = timeout(PROBE_TIMEOUT, open_channel(handle, host, port, nobody))
        .await
        .map_err(|_| Error::TunnelUnanswered(format!("{host}:{port}")))??;
    let _ = channel.close().await;
    Ok(())
}

impl Tunnel {
    pub async fn open(handle: Arc<Handle<Client>>, host: String, port: u16) -> Result<Self, Error> {
        // Jamais sur une autre interface : le tunnel exposerait le serveur au réseau local.
        let listener = match TcpListener::bind(("127.0.0.1", port)).await {
            Ok(listener) => listener,
            Err(_) => TcpListener::bind(("127.0.0.1", 0))
                .await
                .map_err(Error::Tunnel)?,
        };
        let local_port = listener.local_addr().map_err(Error::Tunnel)?.port();
        tracing::info!(host, port, local_port, "tunnel ouvert");
        let task = tokio::spawn(async move {
            // Une page qui se recharge seule échouerait chaque seconde : seul le premier refus
            // d'une série est noté.
            let failing = Arc::new(AtomicBool::new(false));
            // Les connexions en cours vivent dans ce JoinSet : elles se ferment avec le tunnel.
            let mut connections = JoinSet::new();
            loop {
                tokio::select! {
                    accepted = listener.accept() => {
                        let Ok((mut socket, peer)) = accepted else { continue };
                        let (handle, host, failing) = (handle.clone(), host.clone(), failing.clone());
                        connections.spawn(async move {
                            match open_channel(&handle, &host, port, peer).await {
                                Ok(channel) => {
                                    failing.store(false, Ordering::Relaxed);
                                    let _ = copy_bidirectional(&mut socket, &mut channel.into_stream()).await;
                                }
                                Err(error) => {
                                    if !failing.swap(true, Ordering::Relaxed) {
                                        tracing::warn!(%error, "connexion refusée dans le tunnel");
                                    }
                                }
                            }
                        });
                    }
                    Some(_) = connections.join_next() => {}
                }
            }
        });
        Ok(Self { local_port, task })
    }
}
