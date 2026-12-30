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
         connexion, ou le serveur a été réinstallé.\nClé reçue : {received}\n\
         Clé connue : {known} ({file}, ligne {line})\n\
         Si ce changement est attendu, oublie l'ancienne clé : ssh-keygen -R \"{name}\""
    )]
    HostKeyChanged {
        received: String,
        known: String,
        file: String,
        line: usize,
        /// Nom du serveur dans `known_hosts`.
        name: String,
    },
    #[error(
        "La clé du serveur est révoquée. Connexion bloquée.\n\
         Clé reçue : {received} ({file}, ligne {line})"
    )]
    HostKeyRevoked {
        received: String,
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
    #[error("Le serveur a refusé d'exécuter la commande")]
    CommandRefused,
    #[error("Connexion coupée pendant la commande : elle a pu s'exécuter en partie")]
    CommandLost,
    #[error("Clé non installée : {0}")]
    Authorize(String),
    #[error("Tunnel impossible : {0}")]
    Tunnel(std::io::Error),
    #[error("Rien ne répond sur {0} côté serveur")]
    TunnelUnanswered(String),
    #[error("Le serveur interdit les tunnels")]
    TunnelForbidden,
    #[error("Erreur SSH : {0}")]
    Ssh(#[from] russh::Error),
}

impl Error {
    /// Vrai si réessayer plus tard, sans rien changer, a une chance d'aboutir. Jamais pour un refus :
    /// insister finirait par bloquer le compte.
    pub fn is_temporary(&self) -> bool {
        match self {
            Self::Connect { .. } | Self::Timeout(_) | Self::Jump { .. } => true,
            Self::Ssh(error) => matches!(
                error,
                russh::Error::IO(_)
                    | russh::Error::HUP
                    | russh::Error::Disconnect
                    | russh::Error::ConnectionTimeout
                    | russh::Error::KeepaliveTimeout
                    | russh::Error::InactivityTimeout
                    | russh::Error::SendError
                    | russh::Error::RecvError
            ),
            _ => false,
        }
    }
}
