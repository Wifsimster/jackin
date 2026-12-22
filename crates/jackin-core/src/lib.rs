//! Cœur SSH de JackIn, sans dépendance à l'interface.

mod auth;
mod error;
mod links;
mod prompt;
mod session;
mod tunnel;

pub use auth::Auth;
pub use error::Error;
pub use links::{LinkTarget, classify_link};
pub use prompt::{BoxFuture, HostKeyQuestion, Prompter, Question, Questions};
pub use session::{Credits, Input, Session, SessionOptions, Shell};
pub use tunnel::Tunnel;
