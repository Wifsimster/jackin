//! Une commande à part du terminal, sur la même connexion.

use std::{
    collections::VecDeque,
    future::{Future, ready},
    pin::pin,
    time::Duration,
};

use russh::{ChannelMsg, Sig};
use tokio::time::timeout;

use crate::{Error, Session, remote::Writer};

/// Gardés au début et autant à la fin de chaque sortie : l'erreur est souvent dans les dernières lignes.
const KEPT: usize = 16 * 1024;
/// Laissé à la connexion pour transmettre l'arrêt.
const PATIENCE: Duration = Duration::from_secs(10);
/// Sortie d'erreur, d'après la RFC 4254.
const STDERR: u32 = 1;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outcome {
    pub stdout: String,
    pub stderr: String,
    /// Absent si la commande a été arrêtée ou tuée.
    pub status: Option<u32>,
    /// Arrêtée avant sa fin par `stop`.
    pub stopped: bool,
}

impl Session {
    /// Exécute `command` sans terminal ni saisie, jusqu'à sa fin ou celle de `stop`.
    pub async fn exec(
        &self,
        command: &str,
        stop: impl Future<Output = ()>,
    ) -> Result<Outcome, Error> {
        let mut stop = pin!(stop);
        let (mut read, write) = self.handle.channel_open_session().await?.split();
        let write = Writer::from(write);
        // L'ouverture a pu traîner : ne pas lancer ce que plus personne n'attend.
        let late = tokio::select! {
            biased;
            () = &mut stop => true,
            () = ready(()) => false,
        };
        if late {
            return Ok(Outcome {
                stdout: String::new(),
                stderr: String::new(),
                status: None,
                stopped: true,
            });
        }
        write.exec(true, command).await?;
        // Rien ne viendra : une commande qui lit son entrée se termine au lieu d'attendre.
        write.eof().await?;
        let (mut stdout, mut stderr) = (Kept::default(), Kept::default());
        let mut status = None;
        let output = async {
            loop {
                match read.wait().await {
                    Some(ChannelMsg::Data { data }) => stdout.push(&data),
                    Some(ChannelMsg::ExtendedData { data, ext: STDERR }) => stderr.push(&data),
                    Some(ChannelMsg::ExitStatus { exit_status }) => status = Some(exit_status),
                    Some(ChannelMsg::Failure) => return Err(Error::CommandRefused),
                    Some(ChannelMsg::Close) => return Ok(()),
                    // Le serveur ferme toujours le canal : sans cela, la connexion est tombée.
                    None => return Err(Error::CommandLost),
                    Some(_) => {}
                }
            }
        };
        let ended = tokio::select! {
            ended = output => Some(ended),
            () = stop => None,
        };
        let stopped = ended.is_none();
        if stopped {
            // Les vieux serveurs ignorent le signal ; fermer le canal suffit alors souvent.
            let _ = timeout(PATIENCE, write.signal(Sig::TERM)).await;
        }
        ended.unwrap_or(Ok(()))?;
        Ok(Outcome {
            stdout: stdout.text(),
            stderr: stderr.text(),
            status,
            stopped,
        })
    }
}

/// Le début et la fin d'une sortie, de taille bornée quoi qu'envoie le serveur.
#[derive(Default)]
struct Kept {
    head: Vec<u8>,
    tail: VecDeque<u8>,
    skipped: usize,
}

impl Kept {
    fn push(&mut self, data: &[u8]) {
        let (head, rest) = data.split_at(data.len().min(KEPT - self.head.len()));
        self.head.extend_from_slice(head);
        self.tail.extend(rest);
        let excess = self.tail.len().saturating_sub(KEPT);
        self.tail.drain(..excess);
        self.skipped += excess;
    }

    fn text(mut self) -> String {
        if self.skipped == 0 {
            self.head.extend(self.tail);
            return String::from_utf8_lossy(&self.head).into();
        }
        let tail: Vec<u8> = self.tail.into();
        format!(
            "{}\n[… {} octets non affichés …]\n{}",
            String::from_utf8_lossy(&self.head),
            self.skipped,
            String::from_utf8_lossy(&tail)
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_short_output_is_whole_even_in_pieces() {
        let mut kept = Kept::default();
        for byte in "début é漢\n".repeat(2000).as_bytes().chunks(7) {
            kept.push(byte);
        }
        // Un caractère à cheval entre le début et la fin n'est pas abîmé.
        assert_eq!(kept.text(), "début é漢\n".repeat(2000)[..].to_owned());
    }

    #[test]
    fn a_long_output_keeps_both_ends_and_stays_small() {
        let mut kept = Kept::default();
        kept.push(b"premier\n");
        for _ in 0..1000 {
            kept.push(&[b'x'; 5000]);
        }
        kept.push(b"\ndernier");
        assert!(kept.tail.len() <= KEPT);
        let text = kept.text();
        assert!(text.starts_with("premier\n") && text.ends_with("\ndernier"));
        assert!(text.contains("octets non affichés"));
        assert!(text.len() < 2 * KEPT + 100);
    }
}
