use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

use russh::{
    MethodKind, MethodSet,
    client::{AuthResult, Handle, KeyboardInteractiveAuthResponse as Kbd},
    keys::{
        Algorithm, HashAlg, PrivateKey, PrivateKeyWithHashAlg,
        agent::{
            AgentIdentity,
            client::{AgentClient, AgentStream},
        },
        load_secret_key,
    },
};
use zeroize::Zeroizing;

use crate::{Error, Hop, Prompter, Question, Questions, Secret, session::Client};

const MAX_ROUNDS: usize = 3;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Auth {
    Password,
    Key { path: PathBuf },
    Agent,
}

/// Ce que le serveur attend après une étape.
enum Next {
    Done,
    More { methods: MethodSet, partial: bool },
}

impl From<AuthResult> for Next {
    fn from(result: AuthResult) -> Self {
        match result {
            AuthResult::Success => Self::Done,
            AuthResult::Failure {
                remaining_methods,
                partial_success,
            } => Self::More {
                methods: remaining_methods,
                partial: partial_success,
            },
        }
    }
}

pub(crate) async fn authenticate(
    handle: &mut Handle<Client>,
    hop: &Hop,
    prompter: &dyn Prompter,
) -> Result<(), Error> {
    let user = hop.user.as_str();
    let rejected = || Error::AuthRejected(format!("{user}@{}", hop.host));
    let first = match &hop.auth {
        Auth::Password => with_password(handle, hop, prompter).await?,
        Auth::Key { path } => with_key(handle, user, path, prompter).await?,
        Auth::Agent => with_agent(handle, user).await?,
    };
    let mut methods = match first {
        Next::Done => return Ok(()),
        Next::More {
            methods,
            partial: true,
        } => methods,
        Next::More { .. } => return Err(rejected()),
    };

    // Première étape acceptée : le serveur exige un second facteur.
    for attempt in 0..MAX_ROUNDS {
        let next = if methods.contains(&MethodKind::KeyboardInteractive) {
            keyboard_interactive(handle, user, None, prompter).await?
        } else if methods.contains(&MethodKind::Password) {
            let password = ask_password(hop, attempt > 0, prompter).await?;
            handle
                .authenticate_password(user, password.as_str())
                .await?
                .into()
        } else {
            return Err(rejected());
        };
        match next {
            Next::Done => return Ok(()),
            Next::More { methods: left, .. } => methods = left,
        }
    }
    Err(rejected())
}

async fn ask_password(
    hop: &Hop,
    refused: bool,
    prompter: &dyn Prompter,
) -> Result<Zeroizing<String>, Error> {
    prompter
        .secret(
            Secret::Password {
                user: hop.user.clone(),
                host: hop.host.clone(),
                port: hop.port,
            },
            refused,
        )
        .await
        .ok_or(Error::AuthCancelled)
}

async fn with_password(
    handle: &mut Handle<Client>,
    hop: &Hop,
    prompter: &dyn Prompter,
) -> Result<Next, Error> {
    let user = hop.user.as_str();
    // Demande d'abord ce que le serveur accepte : inutile de réclamer un mot de passe sinon.
    let mut last: Next = handle.authenticate_none(user).await?.into();
    for attempt in 0..MAX_ROUNDS {
        let Next::More {
            methods,
            partial: false,
        } = &last
        else {
            break;
        };
        let direct = methods.contains(&MethodKind::Password);
        // Beaucoup de serveurs configurés avec PAM n'acceptent le mot de passe que par là.
        if !direct && !methods.contains(&MethodKind::KeyboardInteractive) {
            break;
        }
        let password = ask_password(hop, attempt > 0, prompter).await?;
        last = if direct {
            handle
                .authenticate_password(user, password.as_str())
                .await?
                .into()
        } else {
            keyboard_interactive(handle, user, Some(password), prompter).await?
        };
    }
    Ok(last)
}

async fn keyboard_interactive(
    handle: &mut Handle<Client>,
    user: &str,
    mut password: Option<Zeroizing<String>>,
    prompter: &dyn Prompter,
) -> Result<Next, Error> {
    let mut response = handle
        .authenticate_keyboard_interactive_start(user, None)
        .await?;
    loop {
        let (title, instructions, prompts) = match response {
            Kbd::Success => return Ok(Next::Done),
            Kbd::Failure {
                remaining_methods,
                partial_success,
            } => {
                return Ok(Next::More {
                    methods: remaining_methods,
                    partial: partial_success,
                });
            }
            Kbd::InfoRequest {
                name,
                instructions,
                prompts,
            } => (name, instructions, prompts),
        };
        let answers = if prompts.is_empty() {
            Vec::new()
        } else if let Some(password) = password
            .take()
            .filter(|_| prompts.len() == 1 && !prompts[0].echo && asks_password(&prompts[0].prompt))
        {
            vec![password.to_string()]
        } else {
            prompter
                .answer(Questions {
                    title,
                    instructions,
                    questions: prompts
                        .into_iter()
                        .map(|p| Question {
                            label: p.prompt,
                            echo: p.echo,
                        })
                        .collect(),
                })
                .await
                .ok_or(Error::AuthCancelled)?
        };
        response = handle
            .authenticate_keyboard_interactive_respond(answers)
            .await?;
    }
}

/// Évite d'envoyer le mot de passe en réponse à une demande de code à usage unique.
fn asks_password(prompt: &str) -> bool {
    let prompt = prompt.to_lowercase();
    let one_time = ["one-time", "otp", "token", "code", "unique"];
    ["password", "mot de passe", "passwort"]
        .iter()
        .any(|word| prompt.contains(word))
        && !one_time.iter().any(|word| prompt.contains(word))
}

async fn with_key(
    handle: &mut Handle<Client>,
    user: &str,
    path: &Path,
    prompter: &dyn Prompter,
) -> Result<Next, Error> {
    let mut loaded = load_key(path, None).await?;
    if matches!(loaded, Err(russh::keys::Error::KeyIsEncrypted)) {
        for attempt in 0..MAX_ROUNDS {
            let secret = Secret::Passphrase { path: path.into() };
            let passphrase = prompter
                .secret(secret, attempt > 0)
                .await
                .ok_or(Error::AuthCancelled)?;
            loaded = load_key(path, Some(passphrase)).await?;
            if loaded.is_ok() {
                break;
            }
        }
    }
    let key = loaded.map_err(|e| unreadable(path, &e))?;
    let hash = rsa_hash(handle, &key.algorithm()).await?;
    Ok(handle
        .authenticate_publickey(user, PrivateKeyWithHashAlg::new(Arc::new(key), hash))
        .await?
        .into())
}

fn unreadable(path: &Path, reason: &dyn std::fmt::Display) -> Error {
    Error::PrivateKey {
        path: path.display().to_string(),
        reason: reason.to_string(),
    }
}

/// Le déchiffrement d'une clé est volontairement lent : il se fait hors du fil asynchrone.
async fn load_key(
    path: &Path,
    passphrase: Option<Zeroizing<String>>,
) -> Result<Result<PrivateKey, russh::keys::Error>, Error> {
    let owned = path.to_path_buf();
    tokio::task::spawn_blocking(move || {
        // russh signale une clé PuTTY protégée par une autre erreur que les clés OpenSSH.
        if passphrase.is_none() && std::fs::read(&owned).is_ok_and(|key| is_locked_ppk(&key)) {
            return Err(russh::keys::Error::KeyIsEncrypted);
        }
        load_secret_key(owned, passphrase.as_ref().map(|p| p.as_str()))
    })
    .await
    .map_err(|e| unreadable(path, &e))
}

fn is_locked_ppk(key: &[u8]) -> bool {
    let text = String::from_utf8_lossy(key);
    text.trim_start().starts_with("PuTTY-User-Key-File-")
        && text
            .lines()
            .filter_map(|line| line.strip_prefix("Encryption:"))
            .any(|mode| mode.trim() != "none")
}

async fn rsa_hash(
    handle: &Handle<Client>,
    algorithm: &Algorithm,
) -> Result<Option<HashAlg>, Error> {
    if !algorithm.clone().is_rsa() {
        return Ok(None);
    }
    // Sans annonce du serveur, SHA-256 : ssh-rsa (SHA-1) est refusé par les OpenSSH récents.
    Ok(handle
        .best_supported_rsa_hash()
        .await?
        .unwrap_or(Some(HashAlg::Sha256)))
}

type DynAgent = AgentClient<Box<dyn AgentStream + Send + Unpin>>;

#[cfg(windows)]
async fn connect_agent() -> Result<DynAgent, Error> {
    match AgentClient::connect_named_pipe(r"\\.\pipe\openssh-ssh-agent").await {
        Ok(agent) => Ok(agent.dynamic()),
        Err(openssh) => AgentClient::connect_pageant()
            .await
            .map(AgentClient::dynamic)
            .map_err(|pageant| Error::Agent(format!("OpenSSH : {openssh} ; Pageant : {pageant}"))),
    }
}

#[cfg(unix)]
async fn connect_agent() -> Result<DynAgent, Error> {
    AgentClient::connect_env()
        .await
        .map(AgentClient::dynamic)
        .map_err(|e| Error::Agent(e.to_string()))
}

async fn with_agent(handle: &mut Handle<Client>, user: &str) -> Result<Next, Error> {
    let mut agent = connect_agent().await?;
    let identities = agent
        .request_identities()
        .await
        .map_err(|e| Error::Agent(e.to_string()))?;
    if identities.is_empty() {
        return Err(Error::Agent("aucune clé chargée".into()));
    }
    let mut last = Next::More {
        methods: MethodSet::empty(),
        partial: false,
    };
    for identity in identities {
        let result = match identity {
            AgentIdentity::PublicKey { key, .. } => {
                let hash = rsa_hash(handle, &key.algorithm()).await?;
                handle
                    .authenticate_publickey_with(user, key, hash, &mut agent)
                    .await
            }
            AgentIdentity::Certificate { certificate, .. } => {
                let hash = rsa_hash(handle, &certificate.algorithm()).await?;
                handle
                    .authenticate_certificate_with(user, certificate, hash, &mut agent)
                    .await
            }
        };
        last = result.map_err(|e| Error::Agent(e.to_string()))?.into();
        if matches!(last, Next::Done | Next::More { partial: true, .. }) {
            break;
        }
    }
    Ok(last)
}

#[cfg(test)]
mod tests {
    use super::asks_password;

    #[test]
    fn password_is_never_sent_to_an_otp_prompt() {
        assert!(asks_password("Password: "));
        assert!(asks_password("(bob@demo) Mot de passe :"));
        assert!(!asks_password("Verification code: "));
        assert!(!asks_password("One-time password (OATH) for `bob': "));
    }
}
