use std::time::Duration;

use tokio::time::timeout;

use crate::{Error, Session, remote::Remote};

const SCRIPT: &str = include_str!("authorize.sh");
const ANSWER_TIMEOUT: Duration = Duration::from_secs(15);

impl Session {
    /// Autorise une clé publique pour cet utilisateur, comme `ssh-copy-id`. Retourne `false` si
    /// elle l'était déjà.
    pub async fn authorize_key(&self, public: &str) -> Result<bool, Error> {
        let mut said = String::new();
        let started = Remote::start(self, SCRIPT, |line| said = line.into()).await?;
        let Some(mut remote) = started else {
            return Err(Error::Authorize(if said.is_empty() {
                "ce serveur n'a pas de shell Unix".into()
            } else {
                said
            }));
        };
        let answer = timeout(ANSWER_TIMEOUT, async {
            remote.write.data_bytes(format!("{public}\n")).await?;
            loop {
                match remote.lines.next().await.as_deref() {
                    Some("@present") => return Ok(false),
                    Some("@added") => return Ok(true),
                    Some(line) => said = line.into(),
                    None => return Err(Error::Authorize(std::mem::take(&mut said))),
                }
            }
        });
        answer
            .await
            .unwrap_or_else(|_| Err(Error::Authorize("aucune réponse".into())))
    }
}
