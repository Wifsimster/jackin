use std::{future::Future, sync::Arc, time::Duration};

use tokio::{sync::watch, time::sleep};
use zeroize::Zeroizing;

use crate::{BoxFuture, HostKeyQuestion, Prompter, Questions, Secret};

/// Relaie les questions, et suspend les délais tant que l'une d'elles attend une réponse : vérifier
/// une empreinte ou chercher un code prend le temps qu'il faut.
pub(crate) struct Patience {
    prompter: Arc<dyn Prompter>,
    asking: watch::Sender<usize>,
}

/// Compte une question tant qu'elle est affichée, même si elle est abandonnée.
struct Asking(watch::Sender<usize>);

impl Asking {
    fn new(asking: &watch::Sender<usize>) -> Self {
        asking.send_modify(|count| *count += 1);
        Self(asking.clone())
    }
}

impl Drop for Asking {
    fn drop(&mut self) {
        self.0.send_modify(|count| *count -= 1);
    }
}

impl Patience {
    pub fn new(prompter: Arc<dyn Prompter>) -> Self {
        Self {
            prompter,
            asking: watch::Sender::new(0),
        }
    }

    /// Compte la question tant que `reply` n'est pas arrivée.
    fn wait<T: 'static>(&self, reply: BoxFuture<T>) -> BoxFuture<T> {
        let asking = Asking::new(&self.asking);
        Box::pin(async move {
            let _asking = asking;
            reply.await
        })
    }

    /// `None` si `work` dépasse `limit`, compté depuis le début ou la dernière réponse.
    pub async fn limit<T>(&self, limit: Duration, work: impl Future<Output = T>) -> Option<T> {
        let mut asking = self.asking.subscribe();
        let expiry = async {
            // `wait_for` n'échoue que si l'émetteur disparaît : `self` le garde en vie.
            loop {
                let _ = asking.wait_for(|count| *count == 0).await;
                tokio::select! {
                    () = sleep(limit) => return,
                    _ = asking.wait_for(|count| *count > 0) => {}
                }
            }
        };
        tokio::select! {
            done = work => Some(done),
            () = expiry => None,
        }
    }
}

impl Prompter for Patience {
    fn accept_host_key(&self, question: HostKeyQuestion) -> BoxFuture<bool> {
        self.wait(self.prompter.accept_host_key(question))
    }

    fn secret(&self, secret: Secret, refused: bool) -> BoxFuture<Option<Zeroizing<String>>> {
        self.wait(self.prompter.secret(secret, refused))
    }

    fn answer(&self, questions: Questions) -> BoxFuture<Option<Vec<String>>> {
        self.wait(self.prompter.answer(questions))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIMIT: Duration = Duration::from_secs(15);

    /// Répond au bout d'une heure.
    struct Slow;

    impl Prompter for Slow {
        fn accept_host_key(&self, _: HostKeyQuestion) -> BoxFuture<bool> {
            Box::pin(async {
                sleep(Duration::from_secs(3600)).await;
                true
            })
        }
        fn secret(&self, _: Secret, _: bool) -> BoxFuture<Option<Zeroizing<String>>> {
            Box::pin(async { None })
        }
        fn answer(&self, _: Questions) -> BoxFuture<Option<Vec<String>>> {
            Box::pin(async { None })
        }
    }

    fn question() -> HostKeyQuestion {
        HostKeyQuestion {
            host: "demo".into(),
            port: 22,
            algorithm: String::new(),
            fingerprint: String::new(),
            known_with_other_type: false,
        }
    }

    #[tokio::test(start_paused = true)]
    async fn silence_expires() {
        let patience = Patience::new(Arc::new(Slow));
        let silent = std::future::pending::<()>();
        assert_eq!(patience.limit(LIMIT, silent).await, None);
    }

    #[tokio::test(start_paused = true)]
    async fn the_person_is_never_rushed_but_the_server_still_is() {
        let patience = Patience::new(Arc::new(Slow));
        let answered = patience.limit(LIMIT, async {
            sleep(LIMIT / 2).await;
            let accepted = patience.accept_host_key(question()).await;
            sleep(LIMIT / 2).await;
            accepted
        });
        assert_eq!(answered.await, Some(true));

        let then_silent = patience.limit(LIMIT, async {
            patience.accept_host_key(question()).await;
            std::future::pending::<()>().await;
        });
        assert_eq!(then_silent.await, None);
    }
}
