//! Un vrai client MCP face au serveur, avec une application simulée.

use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use jackin_mcp::{
    Action, BoxFuture, CancellationToken, Desk, Ending, Order, Overview, Ran, Running, Server,
    Terminal, serve,
};
use rmcp::{
    RoleClient, ServiceExt,
    model::{CallToolRequestParams, CallToolResult, ClientRequest, Request},
    service::{PeerRequestOptions, RunningService},
    transport::{
        StreamableHttpClientTransport, streamable_http_client::StreamableHttpClientTransportConfig,
    },
};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    sync::Notify,
};

const TOKEN: &str = "jeton-de-test";

/// Réussit tout, sauf `rm` ; `attends` ne finit que si on l'arrête.
#[derive(Default)]
struct FakeDesk {
    orders: Mutex<Vec<Order>>,
    history: Mutex<Vec<(Action, Option<Ending>)>>,
    /// L'historique ne peut pas s'écrire.
    full: AtomicBool,
    waiting: Arc<Notify>,
    stopped: Arc<Notify>,
}

impl Desk for FakeDesk {
    fn start(&self, action: Action) -> Result<String, String> {
        if self.full.load(Ordering::Relaxed) {
            return Err("Historique impossible".into());
        }
        let mut history = self.history.lock().unwrap();
        history.push((action, None));
        Ok((history.len() - 1).to_string())
    }

    fn end(&self, action: String, ending: Ending) {
        let place: usize = action.parse().unwrap();
        self.history.lock().unwrap()[place].1 = Some(ending);
    }

    fn overview(&self) -> Result<Overview, String> {
        Ok(Overview {
            servers: vec![Server {
                name: "demo-web".into(),
                folder: vec!["Prod".into()],
                address: "bob@demo-web:22".into(),
                kind: "ssh",
            }],
            sessions: vec![Terminal {
                session: "s1".into(),
                name: "demo-web".into(),
                address: "bob@demo-web:22".into(),
            }],
        })
    }

    fn read(&self, session: String) -> BoxFuture<Result<String, String>> {
        Box::pin(async move {
            if session != "s1" {
                return Err("Session fermée".into());
            }
            Ok((1..=300).map(|n| format!("ligne {n}\r\n")).collect())
        })
    }

    fn measure(&self, _: String) -> BoxFuture<Result<Value, String>> {
        Box::pin(async { Ok(json!({ "cpu": 0.5 })) })
    }

    fn run(&self, order: Order, stop: CancellationToken) -> BoxFuture<Result<Ran, String>> {
        self.orders.lock().unwrap().push(order.clone());
        let (waiting, stopped) = (self.waiting.clone(), self.stopped.clone());
        Box::pin(async move {
            if order.command.starts_with("rm") {
                return Err("Connexion perdue".into());
            }
            if order.command == "attends" {
                waiting.notify_one();
                stop.cancelled().await;
                stopped.notify_one();
                return Err("Demande abandonnée".into());
            }
            Ok(Ran {
                stdout: "42\n".into(),
                stderr: String::new(),
                status: Some(0),
                timed_out: false,
            })
        })
    }
}

type Agent = RunningService<RoleClient, ()>;

async fn start() -> (Arc<FakeDesk>, Running) {
    let desk = Arc::new(FakeDesk::default());
    let running = serve(desk.clone(), 0, TOKEN.into()).await.unwrap();
    (desk, running)
}

async fn connect(port: u16, token: &str) -> Option<Agent> {
    let config =
        StreamableHttpClientTransportConfig::with_uri(format!("http://127.0.0.1:{port}/mcp"))
            .auth_header(token);
    ().serve(StreamableHttpClientTransport::from_config(config))
        .await
        .ok()
}

fn request(tool: &'static str, arguments: Value) -> CallToolRequestParams {
    let Value::Object(arguments) = arguments else {
        panic!("un objet est attendu")
    };
    CallToolRequestParams::new(tool).with_arguments(arguments)
}

async fn call(agent: &Agent, tool: &'static str, arguments: Value) -> CallToolResult {
    agent.call_tool(request(tool, arguments)).await.unwrap()
}

fn text(result: &CallToolResult) -> String {
    result.content[0].as_text().unwrap().text.clone()
}

#[tokio::test]
async fn an_agent_finds_reads_and_measures_a_server() {
    let (_, running) = start().await;
    let agent = connect(running.port, TOKEN).await.unwrap();
    let tools = agent.list_all_tools().await.unwrap();
    let mut names: Vec<_> = tools.iter().map(|tool| tool.name.as_ref()).collect();
    names.sort_unstable();
    assert_eq!(
        names,
        [
            "list_servers",
            "read_terminal",
            "run_command",
            "server_status"
        ]
    );

    // Des clients avertissent à chaque format qu'ils ne connaissent pas.
    let schemas = serde_json::to_string(&tools).unwrap();
    assert!(!schemas.contains("\"uint"), "{schemas}");

    let list = call(&agent, "list_servers", json!({})).await;
    let list = list.structured_content.unwrap();
    assert_eq!(list["sessions"][0]["session"], "s1");
    assert_eq!(list["servers"][0]["folder"], json!(["Prod"]));

    let read = json!({ "session": "s1", "lines": 2 });
    let read = call(&agent, "read_terminal", read).await;
    assert_eq!(text(&read), "ligne 299\nligne 300");
    let closed = call(&agent, "read_terminal", json!({ "session": "s2" })).await;
    assert_eq!(closed.is_error, Some(true));
    assert_eq!(text(&closed), "Session fermée");

    let status = call(&agent, "server_status", json!({ "session": "s1" })).await;
    assert_eq!(status.structured_content.unwrap()["cpu"], 0.5);
}

#[tokio::test]
async fn a_command_runs_as_written() {
    let (desk, running) = start().await;
    let agent = connect(running.port, TOKEN).await.unwrap();
    let command = json!({ "session": "s1", "command": "df -h ", "timeout_seconds": 100_000 });
    let ran = call(&agent, "run_command", command).await;
    let ran = ran.structured_content.unwrap();
    assert_eq!(
        (&ran["stdout"], &ran["status"]),
        (&json!("42\n"), &json!(0))
    );
    {
        let orders = desk.orders.lock().unwrap();
        assert_eq!(
            (orders[0].command.as_str(), orders[0].seconds),
            ("df -h", 600)
        );
    }

    let failed = json!({ "session": "s1", "command": "rm -rf /tmp/x" });
    let failed = call(&agent, "run_command", failed).await;
    assert_eq!(failed.is_error, Some(true));
    assert_eq!(text(&failed), "Connexion perdue");

    // Une commande vide n'arrive pas jusqu'à l'application.
    let empty = json!({ "session": "s1", "command": " " });
    assert_eq!(
        call(&agent, "run_command", empty).await.is_error,
        Some(true)
    );
    assert_eq!(desk.orders.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn everything_an_agent_does_is_recorded() {
    let (desk, running) = start().await;
    let agent = connect(running.port, TOKEN).await.unwrap();
    call(&agent, "list_servers", json!({})).await;
    call(&agent, "read_terminal", json!({ "session": "s2" })).await;
    call(&agent, "server_status", json!({ "session": "s1" })).await;
    for command in ["df -h", "rm x"] {
        let order = json!({ "session": "s1", "command": command });
        call(&agent, "run_command", order).await;
    }
    let seen: Vec<_> = {
        let history = desk.history.lock().unwrap();
        assert!(history.iter().all(|(action, _)| !action.agent.is_empty()));
        let each = history.iter().cloned().map(|(action, ending)| {
            let Ending { error, status, .. } = ending.unwrap();
            (action.tool, action.session, action.command, error, status)
        });
        each.collect()
    };
    let some = |text: &str| Some(text.to_owned());
    assert_eq!(
        seen,
        [
            ("list_servers", None, None, None, None),
            (
                "read_terminal",
                some("s2"),
                None,
                some("Session fermée"),
                None
            ),
            ("server_status", some("s1"), None, None, None),
            ("run_command", some("s1"), some("df -h"), None, Some(0)),
            (
                "run_command",
                some("s1"),
                some("rm x"),
                some("Connexion perdue"),
                None
            ),
        ]
    );

    // Sans trace possible, rien ne part.
    desk.full.store(true, Ordering::Relaxed);
    let order = json!({ "session": "s1", "command": "df -h" });
    let refused = call(&agent, "run_command", order).await;
    assert_eq!(text(&refused), "Historique impossible");
    assert_eq!(desk.orders.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn a_cancelled_request_is_withdrawn() {
    let (desk, running) = start().await;
    let agent = connect(running.port, TOKEN).await.unwrap();
    let wait = request(
        "run_command",
        json!({ "session": "s1", "command": "attends" }),
    );
    let pending = agent
        .send_cancellable_request(
            ClientRequest::CallToolRequest(Request::new(wait)),
            PeerRequestOptions::no_options(),
        )
        .await
        .unwrap();
    soon(desk.waiting.notified()).await;
    pending.cancel(None).await.unwrap();
    soon(desk.stopped.notified()).await;
}

#[tokio::test]
async fn an_agent_that_vanishes_withdraws_its_request() {
    let (desk, running) = start().await;
    let port = running.port;
    // Son propre exécuteur, arrêté net : aucune annulation n'est envoyée.
    let elsewhere = tokio::runtime::Runtime::new().unwrap();
    elsewhere.spawn(async move {
        let agent = connect(port, TOKEN).await.unwrap();
        let wait = json!({ "session": "s1", "command": "attends" });
        let _ = agent.call_tool(request("run_command", wait)).await;
    });
    soon(desk.waiting.notified()).await;
    // Tant qu'il est là, sa demande reste.
    let early = tokio::time::timeout(Duration::from_secs(6), desk.stopped.notified()).await;
    assert!(early.is_err(), "demande retirée à un agent présent");
    elsewhere.shutdown_background();
    let gone = tokio::time::timeout(Duration::from_secs(20), desk.stopped.notified()).await;
    assert!(gone.is_ok(), "demande d'un agent disparu toujours là");
}

#[tokio::test]
async fn stopping_the_server_withdraws_requests_and_closes_the_door() {
    let (desk, running) = start().await;
    let port = running.port;
    let agent = connect(port, TOKEN).await.unwrap();
    let wait = json!({ "session": "s1", "command": "attends" });
    let call = tokio::spawn(async move { agent.call_tool(request("run_command", wait)).await });
    soon(desk.waiting.notified()).await;
    drop(running);
    soon(desk.stopped.notified()).await;
    call.abort();
    // Le port se libère : JackIn peut rouvrir avec un autre jeton.
    let again = async {
        loop {
            match serve(desk.clone(), port, "autre".into()).await {
                Ok(running) => return running,
                Err(_) => tokio::time::sleep(Duration::from_millis(20)).await,
            }
        }
    };
    let _running = soon(again).await;
    assert!(connect(port, TOKEN).await.is_none());
    assert!(connect(port, "autre").await.is_some());
}

async fn soon<T>(future: impl Future<Output = T>) -> T {
    tokio::time::timeout(Duration::from_secs(10), future)
        .await
        .expect("trop long")
}

#[tokio::test]
async fn only_a_local_program_with_the_token_gets_in() {
    let (_, running) = start().await;
    let port = running.port;
    let local = format!("127.0.0.1:{port}");
    let good = format!("Authorization: Bearer {TOKEN}\r\n");
    assert_eq!(status(port, &local, "").await, 401);
    assert_eq!(
        status(port, &local, "Authorization: Bearer non\r\n").await,
        401
    );
    assert_eq!(status(port, &local, &good).await, 200);
    // Une page web, même avec le jeton, ou un nom de domaine qui mène à ce PC.
    let page = format!("{good}Origin: http://localhost:3000\r\n");
    assert_eq!(status(port, &local, &page).await, 403);
    assert_eq!(status(port, "piege.example", &good).await, 403);
}

async fn status(port: u16, host: &str, headers: &str) -> u16 {
    let body = json!({
        "jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": { "name": "test", "version": "1" }
        }
    })
    .to_string();
    let request = format!(
        "POST /mcp HTTP/1.1\r\nHost: {host}\r\nContent-Type: application/json\r\n\
         Accept: application/json, text/event-stream\r\n{headers}\
         Content-Length: {}\r\n\r\n{body}",
        body.len()
    );
    let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut answer = [0; 12];
    stream.read_exact(&mut answer).await.unwrap();
    std::str::from_utf8(&answer[9..]).unwrap().parse().unwrap()
}
