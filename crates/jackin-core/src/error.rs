#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("Impossible de joindre {address} : {source}")]
    Connect {
        address: String,
        source: std::io::Error,
    },
    #[error("Le serveur {0} ne répond pas (délai dépassé)")]
    Timeout(String),
    #[error(
        "La clé du serveur a changé. Connexion bloquée : quelqu'un intercepte peut-être la \
         connexion, ou le serveur a été réinstallé.\nEmpreinte reçue : {received}\n\
         Empreinte connue : {known} ({file}, ligne {line})"
    )]
    HostKeyChanged {
        received: String,
        known: String,
        file: String,
        line: usize,
    },
    #[error("Le bastion {jump} n'a pas pu joindre {address} : {source}")]
    Jump {
        jump: String,
        address: String,
        source: Box<russh::Error>,
    },
    #[error("Clé du serveur refusée")]
    HostKeyRejected,
    #[error("Lecture ou écriture de known_hosts impossible : {0}")]
    KnownHosts(String),
    #[error("Authentification refusée pour {0}")]
    AuthRejected(String),
    #[error("Authentification annulée")]
    AuthCancelled,
    #[error("Clé privée illisible ({path}) : {reason}")]
    PrivateKey { path: String, reason: String },
    #[error("Agent SSH indisponible : {0}")]
    Agent(String),
    #[error("Le serveur a refusé d'ouvrir un terminal")]
    ShellRefused,
    #[error("Clé non installée : {0}")]
    Authorize(String),
    #[error("Tunnel impossible : {0}")]
    Tunnel(std::io::Error),
    #[error("Erreur SSH : {0}")]
    Ssh(#[from] russh::Error),
}
