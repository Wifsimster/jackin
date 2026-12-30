//! Un `sh` distant, à côté du terminal, qui exécute un script de JackIn.

use std::{ops::Deref, sync::Arc, time::Duration};

use russh::{ChannelMsg, ChannelReadHalf, ChannelWriteHalf, client::Msg};
use tokio::time::timeout;

use crate::{Error, Session};

const START_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_LINE: usize = 64 * 1024;

/// Envoyé avant le script : un compte limité à un menu ou un équipement réseau n'y répond pas
/// comme un vrai shell, et ne reçoit donc jamais la suite.
const PROBE: &str = "echo jackin-$((40 + 2))\n";
const PROBE_ANSWER: &str = "jackin-42";
const READY: &str = "@ready";

pub(crate) struct Remote {
    pub lines: Lines,
    pub write: Writer,
}

/// Ferme son canal en disparaissant : russh ne le fait pas, et le serveur n'en accorde que quelques-uns
/// par connexion.
pub(crate) struct Writer(Arc<ChannelWriteHalf<Msg>>);

impl From<ChannelWriteHalf<Msg>> for Writer {
    fn from(write: ChannelWriteHalf<Msg>) -> Self {
        Self(Arc::new(write))
    }
}

impl Deref for Writer {
    type Target = ChannelWriteHalf<Msg>;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl Drop for Writer {
    fn drop(&mut self) {
        let write = self.0.clone();
        // Sans exécuteur, JackIn s'arrête et la connexion avec lui.
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn(async move { write.close().await });
        }
    }
}

impl Remote {
    /// Lance `script`, un seul bloc `{ … }` qui écrit `@ready` avant de lire ses entrées.
    /// `on_line` reçoit ce qui précède. `None` : le serveur n'a pas de shell utilisable.
    pub async fn start(
        session: &Session,
        script: &str,
        mut on_line: impl FnMut(&str),
    ) -> Result<Option<Self>, Error> {
        let channel = session.handle.channel_open_session().await?;
        let (read, write) = channel.split();
        let write = Writer::from(write);
        write.exec(true, "sh").await?;
        let mut lines = Lines {
            read,
            buffer: Vec::new(),
        };
        let started = timeout(START_TIMEOUT, async {
            write.data_bytes(PROBE).await.ok()?;
            // Un .bashrc bavard peut écrire avant la réponse.
            while !lines.next().await?.ends_with(PROBE_ANSWER) {}
            // Le shell a fini de lire la première ligne : il lira le script, puis ses entrées.
            write.data_bytes(script.to_owned()).await.ok()?;
            loop {
                let line = lines.next().await?;
                if line == READY {
                    return Some(());
                }
                on_line(&line);
            }
        });
        if matches!(started.await, Ok(Some(()))) {
            return Ok(Some(Self { lines, write }));
        }
        Ok(None)
    }
}

pub(crate) struct Lines {
    read: ChannelReadHalf,
    buffer: Vec<u8>,
}

impl Lines {
    /// `None` : le shell est fini, ou ce n'en est pas un. Peut être abandonné sans rien perdre.
    pub async fn next(&mut self) -> Option<String> {
        loop {
            if let Some(end) = self.buffer.iter().position(|byte| *byte == b'\n') {
                let line: Vec<u8> = self.buffer.drain(..=end).collect();
                return Some(String::from_utf8_lossy(&line).trim_end().into());
            }
            if self.buffer.len() > MAX_LINE {
                return None;
            }
            match self.read.wait().await? {
                ChannelMsg::Data { data } => self.buffer.extend_from_slice(&data),
                ChannelMsg::Failure | ChannelMsg::Eof | ChannelMsg::Close => return None,
                _ => {}
            }
        }
    }
}
