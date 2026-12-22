//! Clés privées sur le disque : lecture, création, conversion et passphrase.

use std::{
    ffi::OsString,
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
};

use russh::keys::{
    Algorithm, HashAlg, PrivateKey, PublicKey, decode_secret_key, parse_public_key_base64,
    ssh_key::{LineEnding, private::RsaKeypair},
};
use serde::{Deserialize, Serialize};

/// Bien au-delà d'une clé : évite de lire un gros fichier posé dans `~/.ssh`.
const MAX_SIZE: u64 = 64 * 1024;
const RSA_BITS: usize = 4096;

#[derive(Debug, thiserror::Error)]
pub enum KeyError {
    #[error("Ce fichier n'est pas une clé privée")]
    NotAKey,
    #[error("Passphrase incorrecte")]
    WrongPassphrase,
    #[error("{0} existe déjà")]
    Exists(String),
    #[error("Nom invalide : lettres sans accent, chiffres, point, tiret et souligné seulement")]
    BadName,
    #[error("La passphrase d'une clé PuTTY ou PEM ne se change pas ici : importe d'abord la clé")]
    NotOpenSsh,
    #[error("Accès à {path} impossible : {source}")]
    Io { path: String, source: io::Error },
    #[error("Clé inutilisable : {0}")]
    Invalid(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum KeyFormat {
    OpenSsh,
    Pem,
    Putty,
}

/// Ce qu'une clé dit d'elle-même sans passphrase.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyInfo {
    pub path: PathBuf,
    pub name: String,
    pub format: KeyFormat,
    /// Protégée par une passphrase.
    pub locked: bool,
    /// `None` pour une clé PEM protégée et sans fichier `.pub`.
    pub public: Option<PublicInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicInfo {
    pub algorithm: String,
    pub fingerprint: String,
    pub comment: String,
    /// Ligne à déposer dans `authorized_keys`.
    pub line: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NewKey {
    Ed25519,
    /// Pour les serveurs trop anciens pour Ed25519.
    Rsa,
}

/// Clés privées d'un dossier, par nom. Un dossier absent n'en contient aucune.
pub fn list_keys(dir: &Path) -> Vec<KeyInfo> {
    let mut keys: Vec<_> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| describe_key(&entry.path()).ok())
        .collect();
    keys.sort_by_key(|key| key.name.to_lowercase());
    keys
}

pub fn describe_key(path: &Path) -> Result<KeyInfo, KeyError> {
    let text = read(path)?;
    let format = format(&text).ok_or(KeyError::NotAKey)?;
    let (locked, public) = match format {
        KeyFormat::OpenSsh => {
            let key = PrivateKey::from_openssh(&text).map_err(|_| KeyError::NotAKey)?;
            (key.is_encrypted(), Some(key.public_key().clone()))
        }
        KeyFormat::Pem => {
            let locked = is_locked(&text);
            let key = (!locked).then(|| decode_secret_key(&text, None).ok());
            (locked, key.flatten().map(|key| key.public_key().clone()))
        }
        KeyFormat::Putty => (is_locked(&text), putty_public(&text)),
    };
    let beside = PublicKey::read_openssh_file(public_path(path)).ok();
    let public = match (public, beside) {
        // Le commentaire d'une clé protégée est chiffré avec elle : le fichier voisin le donne.
        (Some(mut key), Some(beside))
            if key.comment().is_empty() && key.key_data() == beside.key_data() =>
        {
            key.set_comment(beside.comment().clone());
            Some(key)
        }
        (None, beside) => beside,
        (key, _) => key,
    };
    Ok(KeyInfo {
        path: path.into(),
        name: path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        format,
        locked,
        public: public.and_then(|key| public_info(&key)),
    })
}

/// Crée une clé et son fichier `.pub`. N'écrase jamais rien.
pub fn generate_key(
    dir: &Path,
    name: &str,
    kind: NewKey,
    comment: &str,
    passphrase: Option<&str>,
) -> Result<KeyInfo, KeyError> {
    check_name(name)?;
    let mut random = rand::rng();
    let key = match kind {
        NewKey::Ed25519 => PrivateKey::random(&mut random, Algorithm::Ed25519),
        NewKey::Rsa => RsaKeypair::random(&mut random, RSA_BITS).map(PrivateKey::from),
    };
    let mut key = key.map_err(invalid)?;
    key.set_comment(comment);
    write_new(dir, name, &key, passphrase)
}

/// Copie une clé au format OpenSSH, avec la même passphrase. L'original ne change pas.
pub fn import_key(
    source: &Path,
    dir: &Path,
    name: &str,
    passphrase: Option<&str>,
) -> Result<KeyInfo, KeyError> {
    check_name(name)?;
    let info = describe_key(source)?;
    let passphrase = passphrase.filter(|_| info.locked);
    let mut key = open_key(source, passphrase)?;
    if let Some(public) = info.public.filter(|_| key.comment().is_empty()) {
        key.set_comment(public.comment);
    }
    write_new(dir, name, &key, passphrase)
}

/// `next` absent retire la protection.
pub fn change_passphrase(
    path: &Path,
    current: Option<&str>,
    next: Option<&str>,
) -> Result<(), KeyError> {
    if describe_key(path)?.format != KeyFormat::OpenSsh {
        return Err(KeyError::NotOpenSsh);
    }
    let key = open_key(path, current)?;
    let temporary = beside(path, ".jackin");
    // Reste d'un essai interrompu : l'original est toujours là.
    let _ = fs::remove_file(&temporary);
    write_private(&temporary, &key, next)?;
    fs::rename(&temporary, path).map_err(|source| {
        let _ = fs::remove_file(&temporary);
        io_error(path, source)
    })
}

/// Lit une clé OpenSSH, PEM ou PuTTY. Le déchiffrement est volontairement lent.
pub fn open_key(path: &Path, passphrase: Option<&str>) -> Result<PrivateKey, KeyError> {
    let text = read(path)?;
    let locked = is_locked(&text);
    let passphrase = passphrase.filter(|given| !given.is_empty());
    if locked && passphrase.is_none() {
        return Err(KeyError::WrongPassphrase);
    }
    decode_secret_key(&text, passphrase.filter(|_| locked)).map_err(|error| {
        if locked {
            KeyError::WrongPassphrase
        } else {
            invalid(error)
        }
    })
}

pub(crate) fn is_locked(text: &str) -> bool {
    match format(text) {
        Some(KeyFormat::OpenSsh) => {
            PrivateKey::from_openssh(text).is_ok_and(|key| key.is_encrypted())
        }
        // « BEGIN ENCRYPTED PRIVATE KEY » ou « Proc-Type: 4,ENCRYPTED ».
        Some(KeyFormat::Pem) => text.contains("ENCRYPTED"),
        Some(KeyFormat::Putty) => putty_field(text, "Encryption").is_some_and(|m| m != "none"),
        None => false,
    }
}

fn format(text: &str) -> Option<KeyFormat> {
    if text.trim_start().starts_with("PuTTY-User-Key-File-") {
        return Some(KeyFormat::Putty);
    }
    let header = text
        .lines()
        .map(str::trim)
        .find(|line| line.starts_with("-----BEGIN ") && line.ends_with("PRIVATE KEY-----"))?;
    Some(if header.contains("OPENSSH") {
        KeyFormat::OpenSsh
    } else {
        KeyFormat::Pem
    })
}

fn putty_field<'a>(text: &'a str, name: &str) -> Option<&'a str> {
    text.lines()
        .find_map(|line| line.strip_prefix(name)?.strip_prefix(':'))
        .map(str::trim)
}

fn putty_public(text: &str) -> Option<PublicKey> {
    let count = putty_field(text, "Public-Lines")?.parse().ok()?;
    let encoded: String = text
        .lines()
        .skip_while(|line| !line.starts_with("Public-Lines:"))
        .skip(1)
        .take(count)
        .map(str::trim)
        .collect();
    let mut key = parse_public_key_base64(&encoded).ok()?;
    key.set_comment(putty_field(text, "Comment").unwrap_or_default());
    Some(key)
}

fn public_info(key: &PublicKey) -> Option<PublicInfo> {
    let algorithm = match key.algorithm() {
        Algorithm::Ed25519 => "Ed25519".into(),
        Algorithm::Ecdsa { curve } => {
            format!("ECDSA {}", curve.as_str().trim_start_matches("nistp"))
        }
        Algorithm::SkEd25519 => "Ed25519 (clé physique)".into(),
        Algorithm::SkEcdsaSha2NistP256 => "ECDSA (clé physique)".into(),
        other => match key.key_data().rsa() {
            Some(rsa) => format!("RSA {}", rsa.key_size()),
            None => other.to_string(),
        },
    };
    // Sur une seule ligne : elle finira dans authorized_keys.
    let comment = key.comment().as_str_lossy().replace(['\r', '\n'], " ");
    let mut key = key.clone();
    key.set_comment(comment.as_str());
    Some(PublicInfo {
        algorithm,
        fingerprint: key.fingerprint(HashAlg::Sha256).to_string(),
        line: key.to_openssh().ok()?,
        comment,
    })
}

fn check_name(name: &str) -> Result<(), KeyError> {
    // Fichiers auxquels OpenSSH donne un autre sens.
    let reserved = ["config", "environment", "rc"].contains(&name)
        || name.starts_with("known_hosts")
        || name.starts_with("authorized_keys");
    let valid = name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "._-@".contains(c));
    let edges = !name.starts_with(['.', '-']) && !name.ends_with('.') && !name.ends_with(".pub");
    if name.is_empty() || name.len() > 100 || reserved || !valid || !edges {
        return Err(KeyError::BadName);
    }
    Ok(())
}

fn write_new(
    dir: &Path,
    name: &str,
    key: &PrivateKey,
    passphrase: Option<&str>,
) -> Result<KeyInfo, KeyError> {
    fs::create_dir_all(dir).map_err(|source| io_error(dir, source))?;
    let path = dir.join(name);
    let public = public_path(&path);
    if public.exists() {
        return Err(KeyError::Exists(format!("{name}.pub")));
    }
    write_private(&path, key, passphrase)?;
    let line = key.public_key().to_openssh().map_err(invalid)? + "\n";
    create(&public, line.as_bytes())?;
    describe_key(&path)
}

/// Écrit puis relit : mieux vaut échouer ici que découvrir plus tard une clé perdue.
fn write_private(path: &Path, key: &PrivateKey, passphrase: Option<&str>) -> Result<(), KeyError> {
    let passphrase = passphrase.filter(|given| !given.is_empty());
    let protected = match passphrase {
        Some(passphrase) => key.encrypt(&mut rand::rng(), passphrase),
        None => Ok(key.clone()),
    };
    let text = protected
        .and_then(|key| key.to_openssh(LineEnding::LF))
        .map_err(invalid)?;
    create(path, text.as_bytes())?;
    match open_key(path, passphrase) {
        Ok(written) if written.key_data() == key.key_data() => Ok(()),
        _ => {
            let _ = fs::remove_file(path);
            Err(KeyError::Invalid("relecture impossible".into()))
        }
    }
}

fn create(path: &Path, content: &[u8]) -> Result<(), KeyError> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    // Sous Windows, le fichier hérite des droits de `.ssh`, réservé à l'utilisateur.
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options
        .open(path)
        .and_then(|mut file| {
            file.write_all(content)?;
            file.sync_all()
        })
        .map_err(|source| match source.kind() {
            io::ErrorKind::AlreadyExists => {
                let name = path.file_name().unwrap_or_default().to_string_lossy();
                KeyError::Exists(name.into_owned())
            }
            _ => io_error(path, source),
        })
}

fn read(path: &Path) -> Result<String, KeyError> {
    let size = fs::metadata(path).map_err(|source| io_error(path, source))?;
    if !size.is_file() || size.len() > MAX_SIZE {
        return Err(KeyError::NotAKey);
    }
    let bytes = fs::read(path).map_err(|source| io_error(path, source))?;
    // PuTTY accepte des commentaires hors UTF-8 ; ils ne servent qu'à l'affichage.
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn beside(path: &Path, suffix: &str) -> PathBuf {
    let mut name = OsString::from(path);
    name.push(suffix);
    name.into()
}

fn public_path(path: &Path) -> PathBuf {
    beside(path, ".pub")
}

fn io_error(path: &Path, source: io::Error) -> KeyError {
    KeyError::Io {
        path: path.display().to_string(),
        source,
    }
}

fn invalid(error: impl std::fmt::Display) -> KeyError {
    KeyError::Invalid(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const PPK: &str = include_str!("../tests/fixtures/id_ed25519_123.ppk");

    #[test]
    fn a_new_key_is_listed_protected_and_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        // Le dossier .ssh n'existe pas toujours.
        let ssh = dir.path().join(".ssh");
        assert!(list_keys(&ssh).is_empty());
        let key = generate_key(&ssh, "id_test", NewKey::Ed25519, "bob@pc", Some("sésame")).unwrap();
        let public = key.public.clone().unwrap();
        assert!(key.locked && key.format == KeyFormat::OpenSsh);
        assert_eq!(
            (public.algorithm.as_str(), public.comment.as_str()),
            ("Ed25519", "bob@pc")
        );
        assert!(public.fingerprint.starts_with("SHA256:"));
        assert_eq!(
            fs::read_to_string(ssh.join("id_test.pub")).unwrap(),
            public.line + "\n"
        );
        fs::write(ssh.join("config"), "Host *\n").unwrap();
        assert_eq!(list_keys(&ssh), [key]);

        let before = fs::read(ssh.join("id_test")).unwrap();
        let again = generate_key(&ssh, "id_test", NewKey::Ed25519, "", None);
        assert!(matches!(again, Err(KeyError::Exists(_))));
        assert_eq!(fs::read(ssh.join("id_test")).unwrap(), before);
        for name in ["", "../x", "a b", "config", "x.pub", "authorized_keys", "é"] {
            let refused = generate_key(&ssh, name, NewKey::Ed25519, "", None);
            assert!(matches!(refused, Err(KeyError::BadName)), "{name}");
        }
    }

    #[test]
    fn the_passphrase_can_be_changed_and_removed() {
        let dir = tempfile::tempdir().unwrap();
        let info = generate_key(dir.path(), "k", NewKey::Ed25519, "c", Some("un")).unwrap();
        let path = info.path.as_path();
        let wrong = change_passphrase(path, Some("deux"), Some("trois"));
        assert!(matches!(wrong, Err(KeyError::WrongPassphrase)));
        assert!(open_key(path, Some("un")).is_ok());

        change_passphrase(path, Some("un"), Some("deux")).unwrap();
        assert!(open_key(path, Some("un")).is_err());
        let key = open_key(path, Some("deux")).unwrap();
        assert_eq!(key.comment().as_str_lossy(), "c");

        change_passphrase(path, Some("deux"), None).unwrap();
        let open = describe_key(path).unwrap();
        assert!(!open.locked);
        assert_eq!(open.public, info.public);
        // Aucun fichier temporaire ne traîne.
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[test]
    fn a_putty_key_is_described_then_converted() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("cle.ppk");
        fs::write(&source, PPK).unwrap();
        let info = describe_key(&source).unwrap();
        assert!(info.locked && info.format == KeyFormat::Putty);
        let public = info.public.clone().unwrap();
        assert_eq!(public.comment, "user@example.com");
        assert!(matches!(
            change_passphrase(&source, Some("123"), None),
            Err(KeyError::NotOpenSsh)
        ));

        let ssh = dir.path().join(".ssh");
        let wrong = import_key(&source, &ssh, "cle", Some("124"));
        assert!(matches!(wrong, Err(KeyError::WrongPassphrase)));
        let imported = import_key(&source, &ssh, "cle", Some("123")).unwrap();
        assert!(imported.locked && imported.format == KeyFormat::OpenSsh);
        assert_eq!(imported.public, Some(public));
        assert!(open_key(&imported.path, Some("123")).is_ok());
        assert_eq!(fs::read_to_string(&source).unwrap(), PPK);
    }

    #[test]
    fn other_files_are_not_keys() {
        let dir = tempfile::tempdir().unwrap();
        for (name, text) in [
            ("known_hosts", "demo ssh-ed25519 AAAA"),
            ("cert.pem", "-----BEGIN CERTIFICATE-----\nAAAA\n"),
            ("casse", "-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n"),
        ] {
            fs::write(dir.path().join(name), text).unwrap();
        }
        fs::create_dir(dir.path().join("dossier")).unwrap();
        assert!(list_keys(dir.path()).is_empty());
    }
}
