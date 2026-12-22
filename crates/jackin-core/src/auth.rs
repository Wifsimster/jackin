use std::{path::PathBuf, sync::Arc};

use russh::{
    MethodKind, MethodSet,
    client::{AuthResult, Handle, KeyboardInteractiveAuthResponse as Kbd},
    keys::{
        Algorithm, HashAlg, PrivateKeyWithHashAlg,
        agent::{
            AgentIdentity,
            client::{AgentClient, AgentStream},
        },
        load_secret_key,
    },
};
use zeroize::Zeroizing;

use crate::{Error, Prompter, Question, Questions, session::Client};

const MAX_ROUNDS: usize = 3;

pub enum Auth {
    Password(Zeroizing<String>),
    Key {
        path: PathBuf,
        passphrase: Option<Zeroizing<String>>,
    },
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
    user: &str,
    auth: Auth,
    prompter: &dyn Prompter,
) -> Result<(), Error> {
    let (first, password) = match auth {
        Auth::Password(password) => {
            let result = handle
                .authenticate_password(user, password.as_str())
                .await?;
            (result.into(), Some(password))
        }
        Auth::Key { path, passphrase } => (with_key(handle, user, path, passphrase).await?, None),
        Auth::Agent => (with_agent(handle, user).await?, None),
    };

    let (mut methods, partial) = match first {
        Next::Done => return Ok(()),
        Next::More { methods, partial } => (methods, partial),
    };
    // Sans étape validée, une clé refusée reste un refus. Un mot de passe peut en revanche être
    // attendu par keyboard-interactive, comme sur beaucoup de serveurs configurés avec PAM.
    if !partial && password.is_none() {
        return Err(Error::AuthRejected);
    }
    // Ne jamais renvoyer en silence un mot de passe déjà accepté : la suite est un second facteur.
    let mut reusable = password.filter(|_| !partial);

    for _ in 0..MAX_ROUNDS {
        let next = if methods.contains(&MethodKind::KeyboardInteractive) {
            keyboard_interactive(handle, user, reusable.take(), prompter).await?
        } else if partial && methods.contains(&MethodKind::Password) {
            let answers = prompter
                .answer(Questions {
                    title: "Mot de passe".into(),
                    instructions: String::new(),
                    questions: vec![Question {
                        label: format!("Mot de passe de {user}"),
                        echo: false,
                    }],
                })
                .await
                .ok_or(Error::AuthCancelled)?;
            let password = Zeroizing::new(answers.into_iter().next().unwrap_or_default());
            handle
                .authenticate_password(user, password.as_str())
                .await?
                .into()
        } else {
            return Err(Error::AuthRejected);
        };
        match next {
            Next::Done => return Ok(()),
            Next::More { methods: left, .. } => methods = left,
        }
    }
    Err(Error::AuthRejected)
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
    path: PathBuf,
    passphrase: Option<Zeroizing<String>>,
) -> Result<Next, Error> {
    let shown = path.display().to_string();
    // Le déchiffrement d'une clé est volontairement lent : hors du fil asynchrone.
    let key = tokio::task::spawn_blocking(move || {
        load_secret_key(path, passphrase.as_ref().map(|p| p.as_str()))
    })
    .await
    .map_err(|e| Error::PrivateKey {
        path: shown.clone(),
        reason: e.to_string(),
    })?
    .map_err(|e| match e {
        russh::keys::Error::KeyIsEncrypted => Error::PassphraseRequired,
        other => Error::PrivateKey {
            path: shown,
            reason: other.to_string(),
        },
    })?;
    let hash = rsa_hash(handle, &key.algorithm()).await?;
    Ok(handle
        .authenticate_publickey(user, PrivateKeyWithHashAlg::new(Arc::new(key), hash))
        .await?
        .into())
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
