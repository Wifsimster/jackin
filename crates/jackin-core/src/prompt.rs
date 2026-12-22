use std::{future::Future, path::PathBuf, pin::Pin};

use zeroize::Zeroizing;

pub type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send>>;

#[derive(Debug, Clone)]
pub struct HostKeyQuestion {
    pub host: String,
    pub port: u16,
    pub algorithm: String,
    pub fingerprint: String,
    /// Le serveur est déjà connu, mais par une clé d'un type que JackIn ne sait pas demander.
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

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Secret {
    Password {
        user: String,
        host: String,
        port: u16,
    },
    Passphrase {
        path: PathBuf,
    },
}

/// Questions que seule la personne devant l'écran peut trancher.
pub trait Prompter: Send + Sync + 'static {
    fn accept_host_key(&self, question: HostKeyQuestion) -> BoxFuture<bool>;
    /// Mot de passe ou passphrase. `refused` : la réponse précédente n'était pas la bonne.
    /// `None` si la saisie est annulée.
    fn secret(&self, secret: Secret, refused: bool) -> BoxFuture<Option<Zeroizing<String>>>;
    /// Question libre du serveur, comme un code à usage unique.
    /// `None` si la saisie est annulée.
    fn answer(&self, questions: Questions) -> BoxFuture<Option<Vec<String>>>;
}
