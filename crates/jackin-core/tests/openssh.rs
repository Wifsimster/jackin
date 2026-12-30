//! Tests contre un vrai serveur OpenSSH, lancé sans privilèges sur un port libre.
#![cfg(unix)]

use std::{
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

use jackin_core::{
    Auth, BoxFuture, Credits, End, Error, Hop, HostKeyQuestion, Input, NewKey, Prompter, Questions,
    Secret, Session, SessionOptions, generate_key,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::{mpsc, watch},
};
use zeroize::Zeroizing;

struct Sshd {
    child: Child,
    port: u16,
    dir: tempfile::TempDir,
}

impl Drop for Sshd {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn keygen(path: &Path, kind: &str, passphrase: &str) {
    let done = Command::new("ssh-keygen")
        .args(["-q", "-t", kind, "-N", passphrase, "-f"])
        .arg(path)
        .status()
        .unwrap();
    assert!(done.success());
}

impl Sshd {
    async fn start() -> Self {
        Self::start_with("").await
    }

    async fn start_with(extra: &str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let path = |name: &str| dir.path().join(name);
        keygen(&path("host"), "ed25519", "");
        keygen(&path("id"), "ed25519", "");
        keygen(&path("id_rsa"), "rsa", "");
        keygen(&path("id_locked"), "ed25519", "sesame");
        keygen(&path("id_unknown"), "ed25519", "");
        // Clé PuTTY de test de la bibliothèque ssh-key, passphrase « 123 ».
        std::fs::write(path("id.ppk"), include_str!("fixtures/id_ed25519_123.ppk")).unwrap();
        let putty = russh::keys::load_secret_key(path("id.ppk"), Some("123")).unwrap();
        std::fs::write(
            path("ppk.pub"),
            putty.public_key().to_openssh().unwrap() + "\n",
        )
        .unwrap();
        let authorized: String = ["ppk.pub", "id.pub", "id_rsa.pub", "id_locked.pub"]
            .iter()
            .map(|name| std::fs::read_to_string(path(name)).unwrap())
            .collect();
        std::fs::write(path("authorized_keys"), authorized).unwrap();
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let root = dir.path().display();
        std::fs::write(
            path("config"),
            format!(
                "Port {port}\nListenAddress 127.0.0.1\nHostKey {root}/host\nPidFile none\n\
                 AuthorizedKeysFile {root}/authorized_keys {root}/.ssh/authorized_keys\n\
                 StrictModes no\nPasswordAuthentication no\n{extra}AllowTcpForwarding yes\n\
                 SetEnv HOME={root}\n"
            ),
        )
        .unwrap();
        let child = Command::new("/usr/sbin/sshd")
            .args(["-D", "-e", "-f"])
            .arg(path("config"))
            .stderr(Stdio::null())
            .spawn()
            .expect("sshd est nécessaire pour ces tests");
        for _ in 0..100 {
            if TcpStream::connect(("127.0.0.1", port)).await.is_ok() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        Self { child, port, dir }
    }

    fn file(&self, name: &str) -> PathBuf {
        self.dir.path().join(name)
    }

    fn hop(&self, key: &str) -> Hop {
        let user = Command::new("id").arg("-un").output().unwrap().stdout;
        Hop {
            host: "127.0.0.1".into(),
            port: self.port,
            user: String::from_utf8(user).unwrap().trim().into(),
            auth: Auth::Key {
                path: self.file(key),
            },
        }
    }

    async fn login(&self, key: &str, passphrase: Option<&str>) -> Result<Session, Error> {
        self.reach(Vec::new(), self.hop(key), passphrase).await
    }

    async fn reach(
        &self,
        jumps: Vec<Hop>,
        target: Hop,
        passphrase: Option<&str>,
    ) -> Result<Session, Error> {
        Session::connect(
            SessionOptions {
                jumps,
                target,
                known_hosts: self.file("known_hosts"),
            },
            Arc::new(Trusting(passphrase.map(Into::into))),
        )
        .await
    }
}

/// Accepte tout, et ne connaît qu'une passphrase.
struct Trusting(Option<String>);

impl Prompter for Trusting {
    fn accept_host_key(&self, _: HostKeyQuestion) -> BoxFuture<bool> {
        Box::pin(async { true })
    }
    fn secret(&self, secret: Secret, refused: bool) -> BoxFuture<Option<Zeroizing<String>>> {
        assert!(matches!(secret, Secret::Passphrase { .. }));
        // La première réponse est fausse : une erreur de frappe doit se rattraper.
        let given = if refused {
            self.0.clone()
        } else {
            self.0.as_ref().map(|_| "faute de frappe".into())
        };
        Box::pin(async move { given.map(Zeroizing::new) })
    }
    fn answer(&self, _: Questions) -> BoxFuture<Option<Vec<String>>> {
        Box::pin(async { None })
    }
}

struct Terminal {
    input: mpsc::UnboundedSender<Input>,
    screen: Arc<Mutex<Vec<u8>>>,
    received: Arc<AtomicUsize>,
    credits: Arc<Credits>,
    done: tokio::task::JoinHandle<End>,
}

/// `keep` : conserve l'écran et accuse réception aussitôt, comme une interface rapide.
async fn open(session: &Session, keep: bool) -> Terminal {
    let shell = session.shell(100, 30).await.unwrap();
    let (input, commands) = mpsc::unbounded_channel();
    let credits = Arc::new(Credits::default());
    let screen = Arc::new(Mutex::new(Vec::new()));
    let received = Arc::new(AtomicUsize::new(0));
    let done = tokio::spawn({
        let (credits, screen, received) = (credits.clone(), screen.clone(), received.clone());
        async move {
            let acks = credits.clone();
            shell
                .run(commands, credits, move |data| {
                    received.fetch_add(data.len(), Ordering::SeqCst);
                    if keep {
                        acks.acknowledge(data.len());
                        screen.lock().unwrap().extend_from_slice(&data);
                    }
                })
                .await
        }
    });
    Terminal {
        input,
        screen,
        received,
        credits,
        done,
    }
}

impl Terminal {
    fn send(&self, text: &str) {
        self.input
            .send(Input::Data(text.as_bytes().to_vec()))
            .unwrap();
    }

    async fn wait_for(&self, text: &str) {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let screen = String::from_utf8_lossy(&self.screen.lock().unwrap()).into_owned();
            if screen.contains(text) {
                return;
            }
            assert!(
                Instant::now() < deadline,
                "« {text} » absent de :\n{screen}"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn keys_with_and_without_passphrase() {
    let server = Sshd::start().await;
    server.login("id", None).await.unwrap();
    server.login("id_rsa", None).await.unwrap();
    server.login("id_locked", Some("sesame")).await.unwrap();
    server.login("id.ppk", Some("123")).await.unwrap();
    assert!(matches!(
        server.login("id_locked", None).await,
        Err(Error::AuthCancelled)
    ));
    assert!(matches!(
        server.login("id_unknown", None).await,
        Err(Error::AuthRejected(_))
    ));
    assert!(matches!(
        server.login("absente", None).await,
        Err(Error::PrivateKey { .. })
    ));
}

#[tokio::test(flavor = "multi_thread")]
async fn shell_input_resize_utf8_and_exit_code() {
    let server = Sshd::start().await;
    let session = server.login("id", None).await.unwrap();
    let terminal = open(&session, true).await;
    terminal.send("exec sh\n");
    terminal.send("echo début-$((40 + 2))-é漢\n");
    terminal.wait_for("début-42-é漢").await;
    terminal
        .input
        .send(Input::Resize {
            cols: 132,
            rows: 50,
        })
        .unwrap();
    terminal.send("stty size\n");
    terminal.wait_for("50 132").await;
    terminal.send("exit 7\n");
    assert_eq!(terminal.done.await.unwrap(), End::Exited(Some(7)));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_killed_shell_is_a_lost_connection() {
    let server = Sshd::start().await;
    let session = server.login("id", None).await.unwrap();
    let terminal = open(&session, true).await;
    terminal.send("exec sh\n");
    terminal.send("kill -9 $$\n");
    assert_eq!(terminal.done.await.unwrap(), End::Lost);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_trickle_of_lines_reaches_the_interface_in_groups() {
    let server = Sshd::start().await;
    let session = server.login("id", None).await.unwrap();
    let shell = session.shell(100, 30).await.unwrap();
    let (input, commands) = mpsc::unbounded_channel();
    let script = "i=0; while [ $i -lt 500 ]; do echo $i; sleep 0.001; i=$((i+1)); done";
    let command = format!("exec sh -c '{script}'\n");
    input.send(Input::Data(command.into())).unwrap();
    let (mut sent, start) = (0, Instant::now());
    shell.run(commands, Arc::default(), |_| sent += 1).await;
    // Un envoi au plus toutes les 10 ms, et le premier tout de suite.
    let most = start.elapsed().as_millis() / 10 + 1;
    assert!(sent <= most, "{sent} envois au lieu de {most} au plus");
}

#[tokio::test(flavor = "multi_thread")]
async fn ctrl_c_works_while_the_interface_is_saturated() {
    let server = Sshd::start().await;
    let session = server.login("id", None).await.unwrap();
    let terminal = open(&session, false).await;
    terminal.send("exec sh\n");
    terminal.send("yes 0123456789012345678901234567890123456789; echo fini-$((1+1))\n");
    // L'interface n'a rien accusé : le flux doit s'arrêter, et la mémoire rester bornée.
    let mut stalled = 0;
    loop {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let received = terminal.received.load(Ordering::SeqCst);
        assert!(received < 2 * 1024 * 1024, "{received} octets sans accusé");
        if received == stalled && received > 0 {
            break;
        }
        stalled = received;
    }

    // Interface lente (~20 Mo/s) : Ctrl+C doit interrompre rapidement.
    terminal.send("\x03");
    let start = Instant::now();
    let mut acked = 0;
    let mut quiet = Instant::now();
    while quiet.elapsed() < Duration::from_millis(500) {
        let total = terminal.received.load(Ordering::SeqCst);
        if total > acked {
            let step = (total - acked).min(200 * 1024);
            terminal.credits.acknowledge(step);
            acked += step;
            quiet = Instant::now();
        }
        assert!(
            start.elapsed() < Duration::from_secs(5),
            "Ctrl+C sans effet"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    // Tout ce qui était en route s'affiche avant l'invite.
    let late = acked - stalled;
    assert!(late < 1024 * 1024, "{late} octets reçus après Ctrl+C");
}

/// OpenSSH pour Windows envoie un gros fichier ligne par ligne, un paquet chacune.
#[tokio::test(flavor = "multi_thread")]
async fn ctrl_c_leaves_while_small_packets_pile_up() {
    let server = Sshd::start().await;
    let session = server.login("id", None).await.unwrap();
    let terminal = open(&session, false).await;
    let stopped = server.file("interrompu");
    let script = format!(
        "trap \"touch {}; exit\" INT; head -c 1200000 /dev/zero | tr \"\\0\" x; \
         while :; do echo 0123456789; sleep 0.001; done",
        stopped.display()
    );
    terminal.send(&format!("exec sh -c '{script}'\n"));
    // L'interface n'accuse rien : la lecture s'arrête, et les lignes s'entassent.
    while terminal.received.load(Ordering::SeqCst) < 1024 * 1024 {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    tokio::time::sleep(Duration::from_secs(5)).await;
    terminal.send("\x03");
    let start = Instant::now();
    while !stopped.exists() {
        assert!(
            start.elapsed() < Duration::from_secs(5),
            "Ctrl+C n'est pas parti"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn tunnel_reaches_the_server_and_closes() {
    let server = Sshd::start().await;
    let session = server.login("id", None).await.unwrap();
    let service = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = service.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = service.accept().await {
            let _ = socket.write_all(b"bonjour").await;
        }
    });
    // Le port distant est déjà pris localement : le tunnel doit en choisir un autre.
    let local = session.reach("localhost".into(), port).await.unwrap();
    assert_ne!(local, port);
    let again = session.reach("localhost".into(), port).await.unwrap();
    assert_eq!(local, again, "le même tunnel sert à nouveau");
    let mut text = String::new();
    TcpStream::connect(("127.0.0.1", local))
        .await
        .unwrap()
        .read_to_string(&mut text)
        .await
        .unwrap();
    assert_eq!(text, "bonjour");
    drop(session);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(TcpStream::connect(("127.0.0.1", local)).await.is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_tunnel_to_nowhere_is_reported() {
    let server = Sshd::start().await;
    let session = server.login("id", None).await.unwrap();
    let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = free.local_addr().unwrap().port();
    drop(free);
    let nobody = session.reach("localhost".into(), port).await;
    assert!(matches!(nobody, Err(Error::TunnelUnanswered(_))));

    let server = Sshd::start_with("AllowTcpForwarding no\n").await;
    let session = server.login("id", None).await.unwrap();
    let forbidden = session.reach("localhost".into(), server.port).await;
    assert!(matches!(forbidden, Err(Error::TunnelForbidden)));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_monitor_reads_the_server_and_pauses() {
    let server = Sshd::start().await;
    let session = server.login("id", None).await.unwrap();
    let (visible, watched) = watch::channel(false);
    let (sender, mut readings) = mpsc::unbounded_channel();
    let monitor = tokio::spawn(async move {
        session
            .monitor(watched, move |reading| sender.send(reading).unwrap())
            .await
    });
    let pause = Duration::from_millis(1500);
    tokio::time::sleep(pause).await;
    assert!(readings.try_recv().is_err(), "mesure sans être affiché");

    visible.send_replace(true);
    let mut next = async || {
        tokio::time::timeout(Duration::from_secs(20), readings.recv())
            .await
            .expect("aucune mesure")
            .unwrap()
    };
    let first = next().await;
    let host = std::fs::read_to_string("/proc/sys/kernel/hostname").unwrap();
    assert_eq!(first.host, host.trim());
    assert!(first.cores > Some(0) && first.uptime > 0.0 && first.load.is_some());
    let second = next().await;
    assert!(second.uptime > first.uptime);
    let cpu = second.cpu.unwrap();
    assert!((0.0..=1.0).contains(&cpu));
    let memory = second.memory;
    assert!(0 < memory.used && memory.used < memory.total);

    // La première demande des disques peut durer : ils arrivent au plus tard un peu après.
    let mut last = next().await;
    while last.disks.is_empty() {
        last = next().await;
    }
    let df = Command::new("df").args(["-Pk", "/"]).output().unwrap();
    let df = String::from_utf8(df.stdout).unwrap();
    let total: u64 = df
        .lines()
        .nth(1)
        .unwrap()
        .split_whitespace()
        .nth(1)
        .unwrap()
        .parse()
        .unwrap();
    assert_eq!(last.disks[0].mount, "/");
    assert_eq!(last.disks[0].total, total * 1024);

    visible.send_replace(false);
    tokio::time::sleep(pause).await;
    while readings.try_recv().is_ok() {}
    tokio::time::sleep(pause * 2).await;
    assert!(readings.try_recv().is_err(), "mesure en pause");
    drop(visible);
    monitor.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_restricted_account_has_no_monitor() {
    // `cat` renvoie ce qu'il reçoit, comme un menu qui répéterait la saisie.
    let server = Sshd::start_with("ForceCommand cat\n").await;
    let session = server.login("id", None).await.unwrap();
    let (_visible, watched) = watch::channel(true);
    session
        .monitor(watched, |_| panic!("aucune mesure attendue"))
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_key_is_authorized_once_and_opens_the_session() {
    let server = Sshd::start().await;
    let session = server.login("id", None).await.unwrap();
    // Le serveur de test tourne sous le compte de la machine : ne jamais toucher à son vrai .ssh.
    let terminal = open(&session, true).await;
    terminal.send("exec sh\n");
    terminal.send("echo dossier-$HOME-fin\n");
    let home = format!("dossier-{}-fin", server.dir.path().display());
    terminal.wait_for(&home).await;

    let key = generate_key(
        server.dir.path(),
        "neuve",
        NewKey::Ed25519,
        "c'est \"moi\" $(id)",
        None,
    )
    .unwrap();
    let line = key.public.unwrap().line;
    let refused = server.login("neuve", None).await;
    assert!(matches!(refused, Err(Error::AuthRejected(_))));

    // Une clé désactivée ne compte pas, et la dernière ligne n'est pas terminée.
    std::fs::create_dir(server.file(".ssh")).unwrap();
    let before = format!("#{line}\n# fin");
    std::fs::write(server.file(".ssh/authorized_keys"), &before).unwrap();
    assert!(session.authorize_key(&line).await.unwrap());
    assert!(!session.authorize_key(&line).await.unwrap());
    let written = std::fs::read_to_string(server.file(".ssh/authorized_keys")).unwrap();
    assert_eq!(written, format!("{before}\n{line}\n"));
    server.login("neuve", None).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn the_first_authorized_key_creates_a_private_folder() {
    use std::os::unix::fs::PermissionsExt;
    let server = Sshd::start().await;
    let session = server.login("id", None).await.unwrap();
    let line = std::fs::read_to_string(server.file("id_unknown.pub")).unwrap();
    assert!(session.authorize_key(line.trim()).await.unwrap());
    for (name, expected) in [(".ssh", 0o700), (".ssh/authorized_keys", 0o600)] {
        let mode = std::fs::metadata(server.file(name)).unwrap().permissions();
        assert_eq!(mode.mode() & 0o777, expected, "{name}");
    }
    server.login("id_unknown", None).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_restricted_account_refuses_a_new_key() {
    let server = Sshd::start_with("ForceCommand cat\n").await;
    let session = server.login("id", None).await.unwrap();
    let refused = session.authorize_key("ssh-ed25519 AAAA").await;
    assert!(matches!(refused, Err(Error::Authorize(_))), "{refused:?}");
}

#[test]
fn openssh_reads_the_keys_we_create() {
    let dir = tempfile::tempdir().unwrap();
    for (name, kind) in [("ed", NewKey::Ed25519), ("rsa", NewKey::Rsa)] {
        let key = generate_key(dir.path(), name, kind, "bob@pc", Some("sesame")).unwrap();
        let read = Command::new("ssh-keygen")
            .args(["-y", "-P", "sesame", "-f"])
            .arg(&key.path)
            .output()
            .unwrap();
        assert!(read.status.success(), "{read:?}");
        let line = String::from_utf8(read.stdout).unwrap();
        let expected = key.public.unwrap().line;
        let body = |line: &str| line.split(' ').take(2).collect::<Vec<_>>().join(" ");
        assert_eq!(body(line.trim()), body(&expected));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_is_reached_through_two_jump_hosts() {
    let (first, second, target) = (
        Sshd::start().await,
        Sshd::start().await,
        Sshd::start().await,
    );
    let jumps = vec![first.hop("id"), second.hop("id_rsa")];
    let session = target
        .reach(jumps.clone(), target.hop("id"), None)
        .await
        .unwrap();
    let terminal = open(&session, true).await;
    terminal.send("exec sh\n");
    terminal.send("echo port-${SSH_CONNECTION##* }\n");
    terminal.wait_for(&format!("port-{}", target.port)).await;

    let mut closed = target.hop("id");
    closed.port = 1;
    assert!(matches!(
        target.reach(jumps, closed, None).await,
        Err(Error::Jump { .. })
    ));
}

/// Mesure, à lancer à la main : `cargo test --release -- --ignored --nocapture throughput`.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "mesure de débit"]
async fn throughput() {
    let server = Sshd::start().await;
    let session = server.login("id", None).await.unwrap();
    let terminal = open(&session, true).await;
    let start = Instant::now();
    terminal.send("exec sh\n");
    terminal.send("head -c 500000000 /dev/zero | tr '\\0' x; echo fini-$((1+1))\n");
    while terminal.received.load(Ordering::SeqCst) < 500_000_000 {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    println!(
        "500 Mo en {:.2} s, soit {:.0} Mo/s",
        start.elapsed().as_secs_f64(),
        500.0 / start.elapsed().as_secs_f64()
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_command_runs_beside_the_terminal() {
    let server = Sshd::start().await;
    let session = server.login("id", None).await.unwrap();
    let terminal = open(&session, true).await;
    let never = std::future::pending;
    // `cat` se termine : son entrée est fermée.
    let done = session
        .exec("cat; echo sortie; echo erreur >&2; exit 3", never())
        .await
        .unwrap();
    assert_eq!(done.stdout, "sortie\n");
    assert_eq!(done.stderr, "erreur\n");
    assert_eq!((done.status, done.stopped), (Some(3), false));
    // Le terminal n'a rien vu passer, et répond toujours.
    terminal.send("echo encore-$((40 + 2))\n");
    terminal.wait_for("encore-42").await;
    let screen = String::from_utf8_lossy(&terminal.screen.lock().unwrap()).into_owned();
    assert!(!screen.contains("sortie"), "{screen}");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_endless_command_is_stopped_on_the_server() {
    let server = Sshd::start().await;
    let session = server.login("id", None).await.unwrap();
    let pid = server.file("pid");
    let command = format!("echo $$ > {}; echo début; exec sleep 300", pid.display());
    let start = Instant::now();
    let done = session
        .exec(&command, tokio::time::sleep(Duration::from_secs(1)))
        .await
        .unwrap();
    assert!(start.elapsed() < Duration::from_secs(10));
    assert_eq!(done.stdout, "début\n");
    assert_eq!((done.status, done.stopped), (None, true));
    let pid = std::fs::read_to_string(pid).unwrap();
    let alive = format!("kill -0 {}", pid.trim());
    for _ in 0..50 {
        let check = session.exec(&alive, std::future::pending()).await.unwrap();
        if check.status != Some(0) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("la commande tourne encore");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_command_already_abandoned_never_starts() {
    let server = Sshd::start().await;
    let session = server.login("id", None).await.unwrap();
    let mark = server.file("marque");
    let command = format!("touch {}", mark.display());
    // Plus que les dix canaux qu'OpenSSH accorde : chacun doit être rendu.
    for _ in 0..12 {
        let done = session.exec(&command, std::future::ready(())).await;
        assert!(done.unwrap().stopped);
    }
    session.exec("true", std::future::pending()).await.unwrap();
    assert!(!mark.exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_single_measure_leaves_nothing_behind() {
    let server = Sshd::start().await;
    let session = server.login("id", None).await.unwrap();
    // Plus que les dix canaux qu'OpenSSH accorde : chacun doit être rendu.
    for _ in 0..12 {
        let reading = session.measure().await.unwrap().expect("Linux se mesure");
        assert!(reading.memory.total > 0);
        assert!(reading.cpu.is_some());
    }
}
