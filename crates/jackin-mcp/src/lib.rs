//! Serveur MCP local : un agent se sert des sessions ouvertes, sans jamais voir de secret. Sans
//! interface : l'application répond par le trait `Desk`.

mod departure;
mod tools;

use std::{future::Future, io, net::Ipv4Addr, pin::Pin, sync::Arc, time::Duration};

use axum::{
    Router,
    extract::Request,
    http::{StatusCode, header::AUTHORIZATION},
    middleware::{self, Next},
    response::{IntoResponse, Response},
};
use rmcp::transport::streamable_http_server::{
    StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
};
use schemars::JsonSchema;
use serde::Serialize;
use tokio::net::TcpListener;
pub use tokio_util::sync::CancellationToken;

pub type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send>>;

/// Ce que l'application met à disposition d'un agent. Les erreurs sont lues par l'agent.
pub trait Desk: Send + Sync + 'static {
    /// Note une action avant qu'elle commence, et retourne de quoi noter sa fin. En erreur, l'action
    /// n'a pas lieu : rien ne se fait sans trace.
    fn start(&self, action: Action) -> Result<String, String>;
    fn end(&self, action: String, ending: Ending);
    fn overview(&self) -> Result<Overview, String>;
    /// Tout ce qu'affiche le terminal, historique compris.
    fn read(&self, session: String) -> BoxFuture<Result<String, String>>;
    fn measure(&self, session: String) -> BoxFuture<Result<serde_json::Value, String>>;
    /// Lance la commande aussitôt, sans rien demander à l'utilisateur. `stop` : plus personne n'attend la réponse.
    fn run(&self, order: Order, stop: CancellationToken) -> BoxFuture<Result<Ran, String>>;
}

#[derive(Debug, Clone, Serialize, JsonSchema)]
pub struct Overview {
    /// Serveurs enregistrés dans JackIn, connectés ou non.
    pub servers: Vec<Server>,
    /// Terminaux ouverts et connectés : seuls utilisables par les autres outils.
    pub sessions: Vec<Terminal>,
}

#[derive(Debug, Clone, Serialize, JsonSchema)]
pub struct Server {
    pub name: String,
    /// Dossiers où il est rangé, du plus haut au plus profond.
    pub folder: Vec<String>,
    /// `utilisateur@hôte:port`
    pub address: String,
    /// `ssh`, ou `rdp` pour un Bureau à distance, que les outils ne pilotent pas.
    pub kind: &'static str,
}

#[derive(Debug, Clone, Serialize, JsonSchema)]
pub struct Terminal {
    /// À passer aux autres outils.
    pub session: String,
    /// Nom du serveur.
    pub name: String,
    pub address: String,
}

/// Ce qu'un agent s'apprête à faire.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Action {
    /// Nom que l'agent se donne : rien ne le prouve.
    pub agent: String,
    /// Nom de l'outil.
    pub tool: &'static str,
    pub session: Option<String>,
    pub command: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Ending {
    pub error: Option<String>,
    /// Code de sortie d'une commande.
    pub status: Option<u32>,
    /// Commande arrêtée avant sa fin.
    pub stopped: bool,
}

/// Une commande qu'un agent exécute.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Order {
    pub session: String,
    pub command: String,
    pub seconds: u64,
}

#[derive(Debug, Clone, Serialize, JsonSchema)]
pub struct Ran {
    pub stdout: String,
    pub stderr: String,
    /// Code de sortie, absent si la commande a été interrompue.
    // Annoncé en `i64` : des clients avertissent qu'ils ne connaissent pas le format `uint32`.
    #[schemars(with = "Option<i64>")]
    pub status: Option<u32>,
    /// Vrai si le délai a été dépassé : les sorties sont alors partielles.
    pub timed_out: bool,
}

/// Le serveur s'arrête, et ses demandes en cours avec lui, quand cette valeur disparaît.
pub struct Running {
    stop: CancellationToken,
    pub port: u16,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

/// Un agent disparu ne se remarque qu'en lui écrivant.
const HEARTBEAT: Duration = Duration::from_secs(5);

/// Écoute sur ce PC seulement. Chaque requête doit présenter `token`.
pub async fn serve(desk: Arc<dyn Desk>, port: u16, token: String) -> io::Result<Running> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
    let port = listener.local_addr()?.port();
    let stop = CancellationToken::new();
    let tools = tools::Tools::new(desk, stop.clone());
    // Le contrôle de `Host`, contre une page web qui viserait ce port, est actif d'origine ; aucune
    // page n'a non plus à s'adresser à JackIn.
    let config = StreamableHttpServerConfig::default()
        .enforce_origin_validation()
        .with_sse_keep_alive(Some(HEARTBEAT))
        .with_cancellation_token(stop.clone());
    let service = StreamableHttpService::new(
        move || Ok(tools.clone()),
        Arc::<LocalSessionManager>::default(),
        config,
    );
    let guard = Guard {
        expected: format!("Bearer {token}").into(),
        stop: stop.clone(),
    };
    let router = Router::new()
        .route_service("/mcp", service)
        .layer(middleware::from_fn(move |request, next| {
            guard.clone().check(request, next)
        }));
    tokio::spawn({
        let stop = stop.clone();
        async move {
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(stop.cancelled_owned())
                .await;
        }
    });
    Ok(Running { stop, port })
}

#[derive(Clone)]
struct Guard {
    expected: Arc<str>,
    stop: CancellationToken,
}

impl Guard {
    async fn check(self, request: Request, next: Next) -> Response {
        // Une connexion restée ouverte ne survit ni à l'arrêt ni au changement de jeton.
        if self.stop.is_cancelled() {
            return StatusCode::SERVICE_UNAVAILABLE.into_response();
        }
        let given = request.headers().get(AUTHORIZATION);
        if given.is_some_and(|given| same(given.as_bytes(), self.expected.as_bytes())) {
            departure::watch(request, next).await
        } else {
            StatusCode::UNAUTHORIZED.into_response()
        }
    }
}

/// En temps constant : la durée de la réponse ne dit pas combien de caractères sont justes.
fn same(given: &[u8], expected: &[u8]) -> bool {
    given.len() == expected.len()
        && given
            .iter()
            .zip(expected)
            .fold(0, |difference, (a, b)| difference | (a ^ b))
            == 0
}
