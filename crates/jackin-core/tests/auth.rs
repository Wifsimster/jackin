//! Authentification contre un serveur SSH en mémoire : fonctionne aussi sous Windows.

use std::{
    borrow::Cow,
    sync::{Arc, Mutex},
};

use jackin_core::{
    Auth as ClientAuth, BoxFuture, Error, HostKeyQuestion, Prompter, Questions, Session,
    SessionOptions,
};
use russh::{
    MethodKind, MethodSet,
    keys::{Algorithm, PrivateKey},
    server::{self, Auth, Response},
};
use tokio::net::TcpListener;

#[derive(Clone, Copy)]
enum Policy {
    Password,
    /// Mot de passe uniquement via keyboard-interactive, comme PAM.
    PamOnly,
    /// Mot de passe, puis code à usage unique.
    PasswordThenCode,
}

struct TestServer {
    policy: Policy,
    password_ok: bool,
}

fn retry(kind: MethodKind, partial_success: bool) -> Auth {
    let mut methods = MethodSet::empty();
    methods.push(kind);
    Auth::Reject {
        proceed_with_methods: Some(methods),
        partial_success,
    }
}

fn ask(prompt: &'static str) -> Auth {
    Auth::Partial {
        name: "".into(),
        instructions: "".into(),
        prompts: Cow::Owned(vec![(prompt.into(), false)]),
    }
}

impl server::Handler for TestServer {
    type Error = russh::Error;

    async fn auth_password(&mut self, _: &str, password: &str) -> Result<Auth, Self::Error> {
        let good = password == "secret";
        Ok(match self.policy {
            Policy::Password if good => Auth::Accept,
            Policy::Password => retry(MethodKind::Password, false),
            Policy::PasswordThenCode if good => {
                self.password_ok = true;
                retry(MethodKind::KeyboardInteractive, true)
            }
            _ => retry(MethodKind::KeyboardInteractive, false),
        })
    }

    async fn auth_keyboard_interactive<'a>(
        &'a mut self,
        _: &str,
        _: &str,
        response: Option<Response<'a>>,
    ) -> Result<Auth, Self::Error> {
        let (prompt, expected) = match self.policy {
            Policy::PasswordThenCode => ("Verification code: ", "123456"),
            _ => ("Password: ", "secret"),
        };
        let Some(response) = response else {
            return Ok(ask(prompt));
        };
        let given: Vec<Vec<u8>> = response.map(|r| r.to_vec()).collect();
        let allowed = !matches!(self.policy, Policy::PasswordThenCode) || self.password_ok;
        Ok(if allowed && given == [expected.as_bytes().to_vec()] {
            Auth::Accept
        } else {
            retry(MethodKind::KeyboardInteractive, false)
        })
    }
}

fn key() -> PrivateKey {
    PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap()
}

async fn serve(policy: Policy, key: PrivateKey) -> u16 {
    let config = Arc::new(server::Config {
        keys: vec![key],
        auth_rejection_time: std::time::Duration::ZERO,
        ..Default::default()
    });
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            let server = TestServer {
                policy,
                password_ok: false,
            };
            let config = config.clone();
            tokio::spawn(async move {
                if let Ok(running) = server::run_stream(config, socket, server).await {
                    let _ = running.await;
                }
            });
        }
    });
    port
}

#[derive(Default)]
struct Answers {
    accept: bool,
    replies: Vec<String>,
    asked: Mutex<Vec<String>>,
}

impl Prompter for Answers {
    fn accept_host_key(&self, question: HostKeyQuestion) -> BoxFuture<bool> {
        self.asked
            .lock()
            .unwrap()
            .push(format!("hôte {}", question.fingerprint));
        let accept = self.accept;
        Box::pin(async move { accept })
    }

    fn answer(&self, questions: Questions) -> BoxFuture<Option<Vec<String>>> {
        self.asked
            .lock()
            .unwrap()
            .extend(questions.questions.into_iter().map(|q| q.label));
        let replies = (!self.replies.is_empty()).then(|| self.replies.clone());
        Box::pin(async move { replies })
    }
}

async fn login(
    port: u16,
    dir: &tempfile::TempDir,
    password: &str,
    prompter: &Arc<Answers>,
) -> Result<Session, Error> {
    Session::connect(
        SessionOptions {
            host: "127.0.0.1".into(),
            port,
            user: "bob".into(),
            known_hosts: dir.path().join("known_hosts"),
        },
        ClientAuth::Password(password.to_string().into()),
        prompter.clone(),
    )
    .await
}

fn answers(accept: bool, replies: &[&str]) -> Arc<Answers> {
    Arc::new(Answers {
        accept,
        replies: replies.iter().map(ToString::to_string).collect(),
        ..Default::default()
    })
}

#[tokio::test]
async fn password_login_and_refusal() {
    let dir = tempfile::tempdir().unwrap();
    let port = serve(Policy::Password, key()).await;
    let prompter = answers(true, &[]);
    login(port, &dir, "secret", &prompter).await.unwrap();
    let refused = login(port, &dir, "faux", &prompter).await;
    assert!(matches!(refused, Err(Error::AuthRejected)));
}

#[tokio::test]
async fn pam_servers_reuse_the_password_without_asking_again() {
    let dir = tempfile::tempdir().unwrap();
    let port = serve(Policy::PamOnly, key()).await;
    let prompter = answers(true, &[]);
    login(port, &dir, "secret", &prompter).await.unwrap();
    assert_eq!(prompter.asked.lock().unwrap().len(), 1, "hôte seulement");
}

#[tokio::test]
async fn second_factor_is_asked() {
    let dir = tempfile::tempdir().unwrap();
    let port = serve(Policy::PasswordThenCode, key()).await;
    let prompter = answers(true, &["123456"]);
    login(port, &dir, "secret", &prompter).await.unwrap();
    assert_eq!(prompter.asked.lock().unwrap()[1], "Verification code: ");
    // Annuler la saisie du code annule la connexion.
    let cancelled = login(port, &dir, "secret", &answers(true, &[])).await;
    assert!(matches!(cancelled, Err(Error::AuthCancelled)));
}

#[tokio::test]
async fn host_key_is_asked_once_and_a_changed_key_blocks() {
    let dir = tempfile::tempdir().unwrap();
    let first = serve(Policy::Password, key()).await;

    let refusing = answers(false, &[]);
    let refused = login(first, &dir, "secret", &refusing).await;
    assert!(matches!(refused, Err(Error::HostKeyRejected)));
    assert!(!dir.path().join("known_hosts").exists());

    let prompter = answers(true, &[]);
    login(first, &dir, "secret", &prompter).await.unwrap();
    login(first, &dir, "secret", &prompter).await.unwrap();
    assert_eq!(prompter.asked.lock().unwrap().len(), 1);

    // Même adresse, autre clé : le fichier est réécrit pour désigner le second serveur.
    let second = serve(Policy::Password, key()).await;
    let file = dir.path().join("known_hosts");
    let content = std::fs::read_to_string(&file).unwrap();
    std::fs::write(
        &file,
        content.replace(&first.to_string(), &second.to_string()),
    )
    .unwrap();
    let changed = login(second, &dir, "secret", &prompter).await;
    assert!(matches!(changed, Err(Error::HostKeyChanged { .. })));
    assert_eq!(prompter.asked.lock().unwrap().len(), 1, "aucune question");
}
