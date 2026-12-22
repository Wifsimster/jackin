//! L'agent SSH se trouve par une variable d'environnement : ce test a son propre processus.
#![cfg(unix)]

use std::{
    process::{Child, Command, Stdio},
    time::Duration,
};

use jackin_core::{
    BoxFuture, Error, HostKeyQuestion, NewKey, Prompter, Questions, Secret, agent_fingerprints,
    forget_from_agent, generate_key, load_into_agent,
};
use zeroize::Zeroizing;

struct Agent(Child);

impl Drop for Agent {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

struct Knows(&'static str);

impl Prompter for Knows {
    fn accept_host_key(&self, _: HostKeyQuestion) -> BoxFuture<bool> {
        unreachable!()
    }
    fn secret(&self, _: Secret, refused: bool) -> BoxFuture<Option<Zeroizing<String>>> {
        assert!(!refused);
        let passphrase = self.0.to_owned();
        Box::pin(async move { Some(Zeroizing::new(passphrase)) })
    }
    fn answer(&self, _: Questions) -> BoxFuture<Option<Vec<String>>> {
        unreachable!()
    }
}

#[test]
fn a_key_goes_into_the_agent_and_back_out() {
    let dir = tempfile::tempdir().unwrap();
    let socket = dir.path().join("agent");
    // SAFETY : seul test de ce processus, avant tout autre fil.
    unsafe { std::env::set_var("SSH_AUTH_SOCK", &socket) };
    let runtime = tokio::runtime::Runtime::new().unwrap();
    runtime.block_on(async {
        assert!(matches!(agent_fingerprints().await, Err(Error::Agent(_))));

        let agent = Command::new("ssh-agent")
            .arg("-D")
            .arg("-a")
            .arg(&socket)
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let _agent = Agent(agent);
        for _ in 0..100 {
            if socket.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(agent_fingerprints().await.unwrap().is_empty());

        let key = generate_key(dir.path(), "k", NewKey::Ed25519, "c", Some("sesame")).unwrap();
        let public = key.public.unwrap();
        load_into_agent(&key.path, &Knows("sesame")).await.unwrap();
        assert_eq!(agent_fingerprints().await.unwrap(), [public.fingerprint]);
        forget_from_agent(&public.line).await.unwrap();
        assert!(agent_fingerprints().await.unwrap().is_empty());
    });
}
