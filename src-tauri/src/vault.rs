//! Mots de passe et passphrases, dans le Gestionnaire d'identification de Windows.

use jackin_core::Secret;
use keyring_core::{Entry, Error};
use zeroize::Zeroizing;

pub fn init() {
    #[cfg(windows)]
    if let Ok(store) = windows_native_keyring_store::Store::new() {
        keyring_core::set_default_store(store);
    }
}

fn entry(secret: &Secret) -> Result<Entry, Error> {
    let name = match secret {
        Secret::Password { user, host, port } => format!("password:{user}@{host}:{port}"),
        Secret::Passphrase { path } => format!("passphrase:{}", path.display()),
    };
    Entry::new("JackIn", &name)
}

/// Ce qu'un agent présente pour entrer. Créé la première fois, puis à chaque `renew`.
pub fn agent_token(renew: bool) -> Result<String, String> {
    let read = || -> Result<String, Error> {
        let entry = Entry::new("JackIn", "agents")?;
        if !renew {
            match entry.get_password() {
                Err(Error::NoEntry) => {}
                known => return known,
            }
        }
        let token: String = rand::random::<[u8; 32]>()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        entry.set_password(&token)?;
        Ok(token)
    };
    read().map_err(|e| format!("Coffre Windows inaccessible, accès des agents impossible : {e}"))
}

pub fn recall(secret: &Secret) -> Option<Zeroizing<String>> {
    entry(secret).ok()?.get_password().ok().map(Zeroizing::new)
}

pub fn remember(secret: &Secret, value: &str) -> Result<(), String> {
    entry(secret)
        .and_then(|entry| entry.set_password(value))
        .map_err(|e| format!("Coffre Windows inaccessible, secret non retenu : {e}"))
}

pub fn forget(secret: &Secret) {
    // Absent : il n'y a rien à oublier.
    let _ = entry(secret).and_then(|entry| entry.delete_credential());
}
