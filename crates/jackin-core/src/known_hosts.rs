//! Lecture de `known_hosts` avec les règles d'OpenSSH que russh n'applique pas : marqueurs,
//! jokers, nom en majuscules, lignes abîmées.

use std::{io, path::Path};

use data_encoding::BASE64;
use hmac::{Hmac, KeyInit, Mac};
use russh::keys::{Algorithm, PublicKey, parse_public_key_base64};
use sha1::Sha1;

#[derive(Default)]
pub(crate) struct KnownHosts {
    keys: Vec<Recorded>,
    revoked: Vec<Recorded>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Recorded {
    pub line: usize,
    pub key: PublicKey,
}

#[derive(Debug, PartialEq)]
pub(crate) enum Verdict<'a> {
    Known,
    Changed(&'a Recorded),
    Revoked(&'a Recorded),
    Unknown,
}

impl KnownHosts {
    /// Ce que le fichier dit de ce serveur. Un fichier absent ne connaît personne.
    pub fn read(path: &Path, host: &str, port: u16) -> io::Result<Self> {
        match std::fs::read(path) {
            Ok(content) => Ok(Self::parse(&content, &host_name(host, port))),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Self::default()),
            Err(error) => Err(error),
        }
    }

    fn parse(content: &[u8], name: &str) -> Self {
        let mut known = Self::default();
        for (index, text) in content.split(|byte| *byte == b'\n').enumerate() {
            let line = index + 1;
            let text = String::from_utf8_lossy(text);
            let mut fields = text.split_ascii_whitespace().peekable();
            let marker = fields.next_if(|field| field.starts_with('@'));
            let Some(hosts) = fields.next() else { continue };
            if hosts.starts_with('#') || !matches(hosts, name) {
                continue;
            }
            // Comme OpenSSH, une ligne abîmée n'empêche pas de lire les autres.
            let Some(key) = fields.nth(1).and_then(|k| parse_public_key_base64(k).ok()) else {
                tracing::warn!(line, "ligne de known_hosts illisible, ignorée");
                continue;
            };
            match marker {
                None => known.keys.push(Recorded { line, key }),
                Some("@revoked") => known.revoked.push(Recorded { line, key }),
                // `@cert-authority` désigne une autorité, pas la clé du serveur.
                Some(_) => {}
            }
        }
        known
    }

    /// Demande d'abord les types déjà connus : sinon, un serveur connu qui a plusieurs clés
    /// semblerait en avoir changé.
    pub fn prefer(&self, algorithms: &[Algorithm]) -> Vec<Algorithm> {
        let mut ordered = algorithms.to_vec();
        ordered.sort_by_key(|algorithm| !self.keys.iter().any(|k| same_type(k, algorithm)));
        ordered
    }

    /// `requested` : les types demandés au serveur, dans l'ordre donné par [`Self::prefer`].
    pub fn check(&self, key: &PublicKey, requested: &[Algorithm]) -> Verdict<'_> {
        let same_key = |recorded: &&Recorded| recorded.key.key_data() == key.key_data();
        if let Some(revoked) = self.revoked.iter().find(same_key) {
            return Verdict::Revoked(revoked);
        }
        if self.keys.iter().any(|recorded| same_key(&recorded)) {
            return Verdict::Known;
        }
        // Une clé d'un autre type est aussi un changement : le type connu a été demandé en
        // premier, et le serveur ne l'a plus. Seul un type que JackIn ne sait pas demander
        // laisse le doute.
        self.keys
            .iter()
            .filter(|recorded| requested.iter().any(|a| same_type(recorded, a)))
            .min_by_key(|recorded| !same_type(recorded, &key.algorithm()))
            .map_or(Verdict::Unknown, Verdict::Changed)
    }

    pub fn is_empty(&self) -> bool {
        self.keys.is_empty()
    }
}

/// Nom sous lequel OpenSSH enregistre un serveur.
pub(crate) fn host_name(host: &str, port: u16) -> String {
    let host = host.to_ascii_lowercase();
    if port == 22 {
        host
    } else {
        format!("[{host}]:{port}")
    }
}

/// Une même clé RSA sert avec plusieurs algorithmes de signature.
fn same_type(recorded: &Recorded, algorithm: &Algorithm) -> bool {
    let known = recorded.key.algorithm();
    known == *algorithm || (known.is_rsa() && algorithm.clone().is_rsa())
}

fn matches(patterns: &str, name: &str) -> bool {
    let mut found = false;
    for pattern in patterns.split(',') {
        if let Some(hashed) = pattern.strip_prefix("|1|") {
            found |= matches_hash(hashed, name).unwrap_or(false);
        } else if let Some(excluded) = pattern.strip_prefix('!') {
            if matches_wildcard(excluded, name) {
                return false;
            }
        } else {
            found |= matches_wildcard(pattern, name);
        }
    }
    found
}

fn matches_hash(hashed: &str, name: &str) -> Option<bool> {
    let (salt, hash) = hashed.split_once('|')?;
    let salt = BASE64.decode(salt.as_bytes()).ok()?;
    let hash = BASE64.decode(hash.as_bytes()).ok()?;
    let mac = Hmac::<Sha1>::new_from_slice(&salt).ok()?;
    Some(mac.chain_update(name).verify_slice(&hash).is_ok())
}

/// `*` remplace n'importe quelle suite de caractères, `?` un seul.
fn matches_wildcard(pattern: &str, name: &str) -> bool {
    let (pattern, name) = (pattern.to_ascii_lowercase(), name.as_bytes());
    let pattern = pattern.as_bytes();
    let (mut p, mut n) = (0, 0);
    // Où reprendre si la suite ne correspond pas : l'étoile avale un caractère de plus.
    let mut retry = None;
    while n < name.len() {
        match pattern.get(p) {
            Some(b'*') => {
                retry = Some((p, n));
                p += 1;
            }
            Some(c) if *c == b'?' || *c == name[n] => {
                p += 1;
                n += 1;
            }
            _ => match retry {
                Some((star, eaten)) => {
                    retry = Some((star, eaten + 1));
                    p = star + 1;
                    n = eaten + 1;
                }
                None => return false,
            },
        }
    }
    pattern[p..].iter().all(|c| *c == b'*')
}

#[cfg(test)]
mod tests {
    use russh::Preferred;

    use super::*;

    // Clés produites par ssh-keygen.
    const ED25519: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFtAc+fpkACHkzlExVMEOgp5VSkJ+t0FHtmJcPjGRhbE";
    const OTHER_ED25519: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIIPf5azmKvhSqz+pH9SAG/sp2vzDPSD//fDnp3Pmr27J";
    const ECDSA: &str = "ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBMSQlyDOaE9GjxLKrZerGmg0HfRBoxNinRf4cOZNiRrR0W8PYEI/g/ZHAL8EZTFl6Me2ITX74dLs8fGRMyRpmRc=";
    const RSA: &str = "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQCj7ZZKIODJRQgs5Te4m3daXyAhVXnQ7OaIRs6JESFFLyhMwNdo8oWnhrv7yGk9ir/uoRiJVvzQBKZgh6Y2xf87leFNb5/LJIFSJ9Zpt1ahvqxljt+R4WYaNhAOHRfQ+E4VUnl2FNEd8gw5v7BY7tnaofd2PToa5B3Mt/1KCN0SMdiV9OqL44x4azDSqTjRFSqTrtA4qlkVuiiYIF5QR1UTiryW/SmbYn3//ZLnp5douvkjDxKW6f1E79pIKeENTvA0S7o6MlsrNsCNLV4kxYi+GXhD5AeCKCe/MM9BMgqzOqENUzEfGjz+arfMWmx6w3tuZHT3yrTPrDPav3vUN439KqRxLEQyRmKH+igN9xJy+LBvg8jEPCczD+kmP8HE2ac+ms+5WLQIC4Rs58cD/rzWzKSFlkE5FG5zLP1MC+83YMu5ZjC4+YB3x2/Ol5eesXY9AnqOQdrADpNiu2hHR0mZSLLtIOirIOe9x6pYpB7dZaB0qVxeTGjxKsU/2Qdlr58=";
    const DSA: &str = "ssh-dss AAAAB3NzaC1kc3MAAACBALjHsFkW6xgTW3iyt9WbG8cBkmKj5ANCAK1w6LOwyolI2K2wqfiLUIhzRNnTtyCBVqyb2Fw1SWM42c6Rq5lkkQOU6WRnMYQx3wUB3ogs3tglXDUDRz7IjLdywjMYZlhURh61UpgX26mlLVe3kMXbiBkohrEM+U/FkhhQ3mxNlit3AAAAFQCFpFTAVm1R+6tjoiZZg2AIb6iHMQAAAIB3pNVv2KKhaSFzbSpszxylqNlpX1JrLpAxzBJ6sPWQaH3Lc4ip6SGDxIeEOpXpuiA61PTXtpiynyGh6RGNnGnrVkivRmp6A/TMzO0Ny46lxwUiSiV+UYTwLtagJa4F9O7rnXzgCqv0nCgJ211qadajWhKrZNXZOXRJm58HvhG+NQAAAIEAju9T+v/nUQtmVmkPSxWuEd/n/tEhvsPHtI/Py4su2SubVoWWTmtn+CmTOebo5a3PdwzDZWJZiNS4dlXi35fp2CeUi96S+hE0HrSpnI18pMvdemVDBdNJ3xTfgBmOWU+upEMZMq+qDL3zm0aUMWmVmEfwwbxV3U1XOYmfbimK8VI=";
    /// `[demo-web]:2222`, haché par `ssh-keygen -H`.
    const HASHED: &str = "|1|YUE43xg7wf2C2y69Ig1dbRV50ck=|77ra2XnxPZFNdTngVUTkSLMpksU=";

    fn key(text: &str) -> PublicKey {
        PublicKey::from_openssh(text).unwrap()
    }

    fn check<'a>(known: &'a KnownHosts, received: &str) -> Verdict<'a> {
        known.check(&key(received), &Preferred::DEFAULT.key)
    }

    #[test]
    fn names_follow_the_openssh_rules() {
        for (patterns, name, expected) in [
            ("demo-web", "demo-web", true),
            ("demo-web", "demo-web2", false),
            ("Demo-Web", "demo-web", true),
            ("autre,demo-web", "demo-web", true),
            ("*.exemple.fr", "web.exemple.fr", true),
            ("*.exemple.fr", "exemple.fr", false),
            ("*.exemple.fr,!web.exemple.fr", "web.exemple.fr", false),
            ("!web.exemple.fr,*.exemple.fr", "db.exemple.fr", true),
            ("10.0.0.?", "10.0.0.7", true),
            ("10.0.0.?", "10.0.0.12", false),
            ("*a*b", "xayab", true),
            ("*", "[demo-web]:2222", true),
            ("[demo-web]:2222", "demo-web", false),
            ("|1|abîmé", "demo-web", false),
        ] {
            assert_eq!(matches(patterns, name), expected, "{patterns} / {name}");
        }
        assert_eq!(host_name("Demo-Web", 22), "demo-web");
        assert_eq!(host_name("::1", 2222), "[::1]:2222");
    }

    #[test]
    fn hashed_names_are_recognised() {
        let line = format!("{HASHED} {ED25519}\n");
        let known = KnownHosts::parse(line.as_bytes(), "[demo-web]:2222");
        assert_eq!(check(&known, ED25519), Verdict::Known);
        let elsewhere = KnownHosts::parse(line.as_bytes(), "demo-web");
        assert_eq!(check(&elsewhere, ED25519), Verdict::Unknown);
    }

    #[test]
    fn known_types_are_requested_first() {
        let known = KnownHosts::parse(format!("demo {RSA}").as_bytes(), "demo");
        let ordered = known.prefer(&Preferred::DEFAULT.key);
        assert!(ordered[..3].iter().all(|a| a.clone().is_rsa()));
        assert_eq!(ordered[3], Algorithm::Ed25519);
        assert_eq!(ordered.len(), Preferred::DEFAULT.key.len());

        let nobody = KnownHosts::default().prefer(&Preferred::DEFAULT.key);
        assert_eq!(nobody, Preferred::DEFAULT.key.to_vec());
    }

    #[test]
    fn a_changed_key_is_reported_with_its_real_line() {
        let file = format!("# commentaire\n\n\t# autre\r\ndemo {ECDSA}\r\ndemo {ED25519}\r\n");
        let known = KnownHosts::parse(file.as_bytes(), "demo");
        assert_eq!(check(&known, ED25519), Verdict::Known);
        assert_eq!(check(&known, ECDSA), Verdict::Known);
        // La clé du même type est la plus parlante à comparer.
        assert!(matches!(check(&known, OTHER_ED25519), Verdict::Changed(k) if k.line == 5));
        assert!(matches!(check(&known, RSA), Verdict::Changed(k) if k.line == 4));
    }

    #[test]
    fn a_type_that_cannot_be_requested_leaves_the_question_open() {
        let known = KnownHosts::parse(format!("demo {DSA}").as_bytes(), "demo");
        assert_eq!(check(&known, ED25519), Verdict::Unknown);
        assert!(!known.is_empty(), "l'écran doit pouvoir avertir");
    }

    #[test]
    fn markers_are_honoured() {
        let file = format!("demo {ED25519}\n@revoked * {ED25519}\n@cert-authority * {ECDSA}\n");
        let known = KnownHosts::parse(file.as_bytes(), "demo");
        assert!(matches!(check(&known, ED25519), Verdict::Revoked(k) if k.line == 2));

        // La clé d'une autorité n'est pas celle d'un serveur, et n'en fait pas un serveur connu.
        let authority = format!("@cert-authority * {ECDSA}");
        let known = KnownHosts::parse(authority.as_bytes(), "demo");
        assert_eq!(check(&known, ECDSA), Verdict::Unknown);
        assert!(known.is_empty());
    }

    #[test]
    fn a_damaged_line_does_not_hide_the_others() {
        let mut file = b"demo ssh-ed25519 AAAAabime\ndemo\ndemo ssh-rsa\n\xff\xfe\n".to_vec();
        file.extend_from_slice(format!("demo {ED25519}").as_bytes());
        let known = KnownHosts::parse(&file, "demo");
        assert_eq!(check(&known, ED25519), Verdict::Known);
        assert!(matches!(check(&known, OTHER_ED25519), Verdict::Changed(k) if k.line == 5));
    }

    #[test]
    fn only_a_missing_file_counts_as_empty() {
        let dir = tempfile::tempdir().unwrap();
        let missing = KnownHosts::read(&dir.path().join("absent"), "demo", 22).unwrap();
        assert!(missing.is_empty());
        assert!(KnownHosts::read(dir.path(), "demo", 22).is_err());
    }
}
