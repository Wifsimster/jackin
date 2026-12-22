use std::sync::Arc;

use russh::client::Handle;
use tokio::{io::copy_bidirectional, net::TcpListener, task::JoinSet};

use crate::{Error, session::Client};

/// Tunnel local vers un port du serveur. Se ferme quand il est abandonné.
pub struct Tunnel {
    pub local_port: u16,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Tunnel {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Tunnel {
    pub(crate) async fn open(
        handle: Arc<Handle<Client>>,
        host: String,
        port: u16,
    ) -> Result<Self, Error> {
        // Jamais sur une autre interface : le tunnel exposerait le serveur au réseau local.
        let listener = match TcpListener::bind(("127.0.0.1", port)).await {
            Ok(listener) => listener,
            Err(_) => TcpListener::bind(("127.0.0.1", 0))
                .await
                .map_err(Error::Tunnel)?,
        };
        let local_port = listener.local_addr().map_err(Error::Tunnel)?.port();
        let task = tokio::spawn(async move {
            // Les connexions en cours vivent dans ce JoinSet : elles se ferment avec le tunnel.
            let mut connections = JoinSet::new();
            loop {
                tokio::select! {
                    accepted = listener.accept() => {
                        let Ok((mut socket, peer)) = accepted else { continue };
                        let (handle, host) = (handle.clone(), host.clone());
                        connections.spawn(async move {
                            let opened = handle
                                .channel_open_direct_tcpip(
                                    host,
                                    port.into(),
                                    peer.ip().to_string(),
                                    peer.port().into(),
                                )
                                .await;
                            match opened {
                                Ok(channel) => {
                                    let _ = copy_bidirectional(&mut socket, &mut channel.into_stream()).await;
                                }
                                Err(error) => tracing::warn!(%error, "tunnel refusé par le serveur"),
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
