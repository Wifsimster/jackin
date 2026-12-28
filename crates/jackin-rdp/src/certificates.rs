//! Certificats acceptés à la main, un serveur par ligne : son adresse, puis l'empreinte SHA-256.

use std::{fs, io, path::PathBuf};

pub struct Certificates(PathBuf);

impl Certificates {
    pub fn at(path: PathBuf) -> Self {
        Self(path)
    }

    /// Empreinte acceptée pour ce serveur. Un fichier absent ne connaît personne.
    pub fn known(&self, host: &str, port: u16) -> io::Result<Option<String>> {
        let name = name(host, port);
        let lines = self.read()?;
        let found = lines.iter().find(|(server, _)| *server == name);
        Ok(found.map(|(_, fingerprint)| fingerprint.clone()))
    }

    /// Remplace l'empreinte précédente du serveur, s'il en avait une.
    pub fn accept(&self, host: &str, port: u16, fingerprint: &str) -> io::Result<()> {
        let name = name(host, port);
        let mut lines = self.read()?;
        lines.retain(|(server, _)| *server != name);
        lines.push((name, fingerprint.to_owned()));
        let text: String = lines
            .iter()
            .map(|(server, fingerprint)| format!("{server} {fingerprint}\n"))
            .collect();
        if let Some(folder) = self.0.parent() {
            fs::create_dir_all(folder)?;
        }
        // Écrit à côté puis remplace d'un coup : une coupure ne laisse pas un fichier à moitié écrit.
        let temporary = self.0.with_extension("tmp");
        fs::write(&temporary, text)?;
        fs::rename(temporary, &self.0)
    }

    fn read(&self) -> io::Result<Vec<(String, String)>> {
        let text = match fs::read_to_string(&self.0) {
            Ok(text) => text,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error),
        };
        let entry = |line: &str| {
            let (server, fingerprint) = line.trim().rsplit_once(' ')?;
            Some((server.to_owned(), fingerprint.to_owned()))
        };
        Ok(text.lines().filter_map(entry).collect())
    }
}

fn name(host: &str, port: u16) -> String {
    format!("[{}]:{port}", host.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_accepted_certificate_replaces_the_previous_one() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nouveau").join("certificats-rdp.txt");
        let certificates = Certificates::at(path.clone());
        assert_eq!(certificates.known("win", 3389).unwrap(), None);
        certificates.accept("win", 3389, "AA:01").unwrap();
        certificates.accept("fe80::1", 3390, "BB:02").unwrap();
        certificates.accept("WIN", 3389, "CC:03").unwrap();

        let reread = Certificates::at(path);
        let known = |host, port| reread.known(host, port).unwrap();
        assert_eq!(known("win", 3389).as_deref(), Some("CC:03"));
        assert_eq!(known("fe80::1", 3390).as_deref(), Some("BB:02"));
        assert_eq!(known("win", 3390), None);
    }
}
