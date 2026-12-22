//! Authentification contre un serveur SSH en mémoire : fonctionne aussi sous Windows.

use std::{
    borrow::Cow,
    sync::{Arc, Mutex},
};

use jackin_core::{
    Auth as ClientAuth, BoxFuture, Error, Hop, HostKeyQuestion, Prompter, Questions, Secret,
    Session, SessionOptions,
};
use russh::{
    MethodKind, MethodSet,
    keys::{Algorithm, EcdsaCurve, PrivateKey},
    server::{self, Auth, Response},
};
use tokio::net::TcpListener;
use zeroize::Zeroizing;

#[derive(Clone, Copy)]
enum Policy {
    Password,
    /// Mot de passe uniquement via keyboard-interactive, comme PAM.
    PamOnly,
    /// Mot de passe, puis code à usage unique.
    PasswordThenCode,
    KeyOnly,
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

    async fn auth_none(&mut self, _: &str) -> Result<Auth, Self::Error> {
        Ok(retry(
            match self.policy {
                Policy::PamOnly => MethodKind::KeyboardInteractive,
                Policy::KeyOnly => MethodKind::PublicKey,
                _ => MethodKind::Password,
            },
            false,
        ))
    }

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

fn ecdsa_key() -> PrivateKey {
    let curve = EcdsaCurve::NistP256;
    PrivateKey::random(&mut rand::rng(), Algorithm::Ecdsa { curve }).unwrap()
}

async fn serve(policy: Policy, key: PrivateKey) -> u16 {
    serve_all(policy, vec![key]).await
}

async fn serve_all(policy: Policy, keys: Vec<PrivateKey>) -> u16 {
    let config = Arc::new(server::Config {
        keys,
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
    /// Mots de passe donnés tour à tour ; ensuite, la saisie est annulée.
    passwords: Mutex<Vec<String>>,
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

    fn secret(&self, secret: Secret, refused: bool) -> BoxFuture<Option<Zeroizing<String>>> {
        assert!(matches!(secret, Secret::Password { .. }));
        let suffix = if refused { " refusé" } else { "" };
        self.asked.lock().unwrap().push(format!("secret{suffix}"));
        let mut passwords = self.passwords.lock().unwrap();
        let next = (!passwords.is_empty()).then(|| passwords.remove(0).into());
        Box::pin(async move { next })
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
    *prompter.passwords.lock().unwrap() = password.split(' ').map(Into::into).collect();
    Session::connect(
        SessionOptions {
            jumps: Vec::new(),
            target: Hop {
                host: "127.0.0.1".into(),
                port,
                user: "bob".into(),
                auth: ClientAuth::Password,
            },
            known_hosts: dir.path().join("known_hosts"),
        },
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

impl Answers {
    fn count(&self, text: &str) -> usize {
        let asked = self.asked.lock().unwrap();
        asked.iter().filter(|a| a.starts_with(text)).count()
    }
}

#[tokio::test]
async fn a_wrong_password_is_asked_again() {
    let dir = tempfile::tempdir().unwrap();
    let port = serve(Policy::Password, key()).await;
    let prompter = answers(true, &[]);
    login(port, &dir, "faux secret", &prompter).await.unwrap();
    assert_eq!(prompter.count("secret refusé"), 1);

    let refused = login(port, &dir, "a b c secret", &prompter).await;
    assert!(matches!(refused, Err(Error::AuthRejected(_))), "3 essais");
    let cancelled = login(port, &dir, "faux", &prompter).await;
    assert!(matches!(cancelled, Err(Error::AuthCancelled)));
}

#[tokio::test]
async fn no_password_is_asked_when_the_server_only_takes_keys() {
    let dir = tempfile::tempdir().unwrap();
    let port = serve(Policy::KeyOnly, key()).await;
    let prompter = answers(true, &[]);
    let refused = login(port, &dir, "secret", &prompter).await;
    assert!(matches!(refused, Err(Error::AuthRejected(_))));
    assert_eq!(prompter.count("secret"), 0);
}

#[tokio::test]
async fn pam_servers_reuse_the_password_without_asking_again() {
    let dir = tempfile::tempdir().unwrap();
    let port = serve(Policy::PamOnly, key()).await;
    let prompter = answers(true, &[]);
    login(port, &dir, "secret", &prompter).await.unwrap();
    assert_eq!(*prompter.asked.lock().unwrap().last().unwrap(), "secret");
    assert_eq!(prompter.count("secret"), 1);
}

#[tokio::test]
async fn second_factor_is_asked() {
    let dir = tempfile::tempdir().unwrap();
    let port = serve(Policy::PasswordThenCode, key()).await;
    let prompter = answers(true, &["123456"]);
    login(port, &dir, "secret", &prompter).await.unwrap();
    assert_eq!(prompter.count("Verification code: "), 1);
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
    assert_eq!(prompter.count("hôte"), 1);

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
    assert_eq!(prompter.count("hôte"), 1, "aucune question");
}

/// Écrit `known_hosts` : `{hôte}` désigne le serveur de test.
fn record(dir: &tempfile::TempDir, port: u16, lines: &[(&str, &PrivateKey)]) {
    let content: String = lines
        .iter()
        .map(|(hosts, key)| {
            let hosts = hosts.replace("{hôte}", &format!("[127.0.0.1]:{port}"));
            format!("{hosts} {}\n", key.public_key().to_openssh().unwrap())
        })
        .collect();
    std::fs::write(dir.path().join("known_hosts"), content).unwrap();
}

#[tokio::test]
async fn a_server_known_by_another_of_its_keys_is_recognised() {
    let dir = tempfile::tempdir().unwrap();
    let known = ecdsa_key();
    let port = serve_all(Policy::Password, vec![key(), known.clone()]).await;
    record(&dir, port, &[("{hôte}", &known)]);
    let prompter = answers(false, &[]);
    login(port, &dir, "secret", &prompter).await.unwrap();
    assert_eq!(prompter.count("hôte"), 0, "aucune question");
}

#[tokio::test]
async fn an_impostor_cannot_hide_behind_another_key_type() {
    let dir = tempfile::tempdir().unwrap();
    let port = serve(Policy::Password, key()).await;
    record(&dir, port, &[("{hôte}", &ecdsa_key())]);
    let prompter = answers(true, &[]);
    let blocked = login(port, &dir, "secret", &prompter).await;
    let Err(Error::HostKeyChanged {
        received,
        known,
        name,
        ..
    }) = blocked
    else {
        panic!("la connexion doit être bloquée");
    };
    assert!(received.starts_with("ssh-ed25519 SHA256:"), "{received}");
    assert!(known.starts_with("ecdsa-sha2-nistp256 SHA256:"), "{known}");
    assert_eq!(name, format!("[127.0.0.1]:{port}"));
    assert_eq!(prompter.count("hôte"), 0, "aucune question");
}

#[tokio::test]
async fn a_revoked_key_blocks_even_when_known() {
    let dir = tempfile::tempdir().unwrap();
    let stolen = key();
    let port = serve(Policy::Password, stolen.clone()).await;
    record(&dir, port, &[("{hôte}", &stolen), ("@revoked *", &stolen)]);
    let prompter = answers(true, &[]);
    let blocked = login(port, &dir, "secret", &prompter).await;
    assert!(matches!(
        blocked,
        Err(Error::HostKeyRevoked { line: 2, .. })
    ));
    assert_eq!(prompter.count("hôte"), 0, "aucune question");
}

#[tokio::test(start_paused = true)]
async fn a_silent_server_does_not_block_forever() {
    let dir = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let _accepted = tokio::spawn(async move {
        let socket = listener.accept().await;
        std::future::pending::<()>().await;
        drop(socket);
    });
    let silent = login(port, &dir, "secret", &answers(true, &[])).await;
    assert!(matches!(silent, Err(Error::Timeout(_))));
}
