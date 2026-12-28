//! Pourquoi une session ne s'ouvre pas, ou se termine, en mots simples.

use ironrdp_connector::{ConnectorError, ConnectorErrorKind};
use ironrdp_pdu::nego::FailureCode;
use ironrdp_pdu::rdp::session_info::{
    LogonErrorNotificationData, LogonErrorNotificationDataErrorCode, LogonErrorNotificationType,
    LogonErrorsInfo,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    /// Certificat inconnu, dont voici l'empreinte : à reprendre une fois accepté.
    Untrusted(String),
    /// Utilisateur ou mot de passe refusé.
    Refused,
    Other {
        message: String,
        /// Réessayer plus tard peut suffire.
        temporary: bool,
    },
}

pub(crate) fn failure(error: &ConnectorError) -> Failure {
    let message = match error.kind() {
        ConnectorErrorKind::Credssp(error) => match error.nstatus {
            Some(status) if is_refusal(status.0) => return Failure::Refused,
            Some(status) => account(status.0).map_or_else(
                || format!("Le serveur a refusé l'authentification : {error}"),
                Into::into,
            ),
            None => format!("Authentification impossible : {error}"),
        },
        ConnectorErrorKind::Negotiation(reason) => match reason.code() {
            FailureCode::HYBRID_REQUIRED_BY_SERVER => {
                "Ce serveur exige l'authentification avant l'ouverture (NLA) : active-la dans la \
                 session"
                    .into()
            }
            FailureCode::SSL_NOT_ALLOWED_BY_SERVER => {
                "Ce serveur ne propose que l'ancien chiffrement RDP, trop faible : JackIn ne s'y \
                 connecte pas"
                    .into()
            }
            FailureCode::ENTRA_AUTH_REQUIRED_BY_SERVER => {
                "Ce serveur demande un compte Microsoft Entra, que JackIn ne gère pas".into()
            }
            _ => format!("Le serveur refuse la connexion : {reason}"),
        },
        ConnectorErrorKind::AccessDenied => NOT_ALLOWED.into(),
        _ => format!("Connexion impossible : {}", details(error)),
    };
    Failure::Other {
        message,
        // Les pannes de réseau, comme celles d'un serveur qui finit de démarrer, arrivent ainsi.
        temporary: matches!(error.kind(), ConnectorErrorKind::Custom),
    }
}

const NOT_ALLOWED: &str =
    "Cet utilisateur n'a pas le droit d'ouvrir une session à distance sur ce serveur";

fn details(error: &dyn std::error::Error) -> String {
    let mut text = error.to_string();
    let mut cause = error.source();
    while let Some(error) = cause {
        let more = error.to_string();
        // Certaines erreurs citent déjà leur cause.
        if !text.contains(&more) {
            text = format!("{text} : {more}");
        }
        cause = error.source();
    }
    text
}

/// `STATUS_NO_SUCH_USER`, `STATUS_WRONG_PASSWORD`, `STATUS_LOGON_FAILURE`.
fn is_refusal(status: u32) -> bool {
    matches!(status, 0xC000_0064 | 0xC000_006A | 0xC000_006D)
}

fn account(status: u32) -> Option<&'static str> {
    Some(match status {
        0xC000_006E => {
            "Ce compte ne peut pas ouvrir de session ici : restriction du compte, ou mot de passe vide"
        }
        0xC000_006F => "Ce compte ne peut pas ouvrir de session à cette heure",
        0xC000_0070 => "Ce compte ne peut pas ouvrir de session depuis ce PC",
        0xC000_0071 | 0xC000_0224 => {
            "Le mot de passe a expiré. Pour le changer depuis JackIn, désactive NLA dans la session, \
             si le serveur l'accepte"
        }
        0xC000_0072 => "Ce compte est désactivé",
        0xC000_015B => NOT_ALLOWED,
        0xC000_0193 => "Ce compte a expiré",
        0xC000_0234 => "Ce compte est verrouillé, après trop d'essais ratés",
        0xC000_005E => "Le serveur ne joint pas son contrôleur de domaine",
        _ => return None,
    })
}

/// Sans NLA, le refus s'affiche sur l'écran distant : la session reste ouverte.
pub(crate) fn is_refused_logon(info: &LogonErrorsInfo) -> bool {
    match info.error_type {
        LogonErrorNotificationType::NtStatus(status) => is_refusal(status),
        LogonErrorNotificationType::AccessDenied => matches!(
            info.error_data,
            LogonErrorNotificationData::ErrorCode(
                LogonErrorNotificationDataErrorCode::FailedBadPassword
            )
        ),
        _ => false,
    }
}

/// Fin annoncée par le serveur, par son code [MS-RDPBCGR] 2.2.5.1.1 : ce qu'il faut en dire, et si
/// se reconnecter a un sens. `None` pour un code sans traduction.
pub(crate) fn announced(code: u32) -> Option<(&'static str, bool)> {
    Some(match code {
        0x1 => ("Connexion fermée par un administrateur", false),
        0x2 => ("Session fermée par un administrateur", false),
        0x3 => ("Session fermée : inactive depuis trop longtemps", false),
        0x4 => ("Session fermée : durée maximale atteinte", false),
        0x5 => ("Session reprise depuis un autre poste", false),
        0x7 => ("Le serveur a refusé la connexion", false),
        0x9 => (NOT_ALLOWED, false),
        0xB | 0xC => ("Session terminée", false),
        0x19 | 0x1A => ("Le serveur s'arrête ou redémarre", true),
        0x100..=0x10A => (
            "Le serveur n'a pas de licence Bureau à distance disponible",
            false,
        ),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_restart_is_worth_waiting_for_but_a_takeover_is_not() {
        assert_eq!(announced(0x1A).map(|(_, lost)| lost), Some(true));
        // Se reconnecter reprendrait la session à l'autre poste, qui ferait de même.
        assert_eq!(announced(0x5).map(|(_, lost)| lost), Some(false));
        assert_eq!(announced(0x10F0), None);
    }

    #[test]
    fn only_a_wrong_password_is_asked_again() {
        assert!(is_refusal(0xC000_006D));
        // Insister sur un compte verrouillé ou expiré ne sert à rien.
        for status in [0xC000_0234, 0xC000_0071, 0xC000_0072] {
            assert!(!is_refusal(status) && account(status).is_some());
        }
    }
}
