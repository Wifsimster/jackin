//! Cœur SSH de JackIn, sans dépendance à l'interface.

mod auth;
mod error;
mod exec;
mod install;
mod keys;
mod known_hosts;
mod links;
mod monitor;
mod patience;
mod prompt;
mod remote;
mod session;
mod tunnel;

pub use auth::{Auth, agent_fingerprints, forget_from_agent, load_into_agent};
pub use error::Error;
pub use exec::Outcome;
pub use keys::{
    KeyError, KeyFormat, KeyInfo, NewKey, PublicInfo, change_passphrase, describe_key,
    generate_key, import_key, list_keys, open_key,
};
pub use links::{LinkTarget, classify_link};
pub use monitor::{Disk, Memory, Network, Reading};
pub use prompt::{BoxFuture, HostKeyQuestion, Prompter, Question, Questions, Secret};
pub use session::{Credits, End, Hop, Input, Session, SessionOptions, Shell};
