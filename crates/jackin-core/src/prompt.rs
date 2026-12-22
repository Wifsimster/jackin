use std::{future::Future, pin::Pin};

pub type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send>>;

#[derive(Debug, Clone)]
pub struct HostKeyQuestion {
    pub host: String,
    pub port: u16,
    pub algorithm: String,
    pub fingerprint: String,
    /// Le serveur est déjà connu, mais avec une clé d'un autre type.
    pub known_with_other_type: bool,
}

#[derive(Debug, Clone)]
pub struct Question {
    pub label: String,
    /// Faux pour un secret : la saisie doit être masquée.
    pub echo: bool,
}

#[derive(Debug, Clone)]
pub struct Questions {
    pub title: String,
    pub instructions: String,
    pub questions: Vec<Question>,
}

/// Questions que seule la personne devant l'écran peut trancher.
pub trait Prompter: Send + Sync + 'static {
    fn accept_host_key(&self, question: HostKeyQuestion) -> BoxFuture<bool>;
    /// `None` si la saisie est annulée.
    fn answer(&self, questions: Questions) -> BoxFuture<Option<Vec<String>>>;
}
