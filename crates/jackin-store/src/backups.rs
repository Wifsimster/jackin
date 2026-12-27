//! Copies datées du fichier des sessions, à côté de lui. Comme lui, elles ne contiennent aucun secret.

use std::{
    fs, io,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::Serialize;

use crate::{Error, File, read_file, write_new};

/// Copies gardées par motif : une journée de suppressions ne chasse pas celles des jours d'avant.
const KEPT: usize = 30;
const DAY: u64 = 24 * 3600 * 1000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    /// Avant le premier changement de la journée.
    Daily,
    /// Avant une suppression, un import ou une restauration.
    Precaution,
}

impl Reason {
    fn suffix(self) -> &'static str {
        match self {
            Self::Daily => "jour",
            Self::Precaution => "avant",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Backup {
    /// Nom du fichier.
    pub id: String,
    /// En millisecondes depuis 1970.
    pub at: u64,
    pub reason: Reason,
    pub sessions: usize,
}

/// Date et motif, lus dans un nom comme `1766822400000-jour.toml`.
fn parse_name(name: &str) -> Option<(u64, Reason)> {
    let (at, suffix) = name.strip_suffix(".toml")?.split_once('-')?;
    let reason = [Reason::Daily, Reason::Precaution]
        .into_iter()
        .find(|reason| reason.suffix() == suffix)?;
    Some((at.parse().ok()?, reason))
}

pub(crate) struct Backups(PathBuf);

impl Backups {
    /// `path` est le fichier des sessions.
    pub fn beside(path: &Path) -> Self {
        Self(path.with_file_name("sauvegardes"))
    }

    /// De la plus récente à la plus ancienne.
    fn names(&self) -> io::Result<Vec<(u64, Reason, String)>> {
        let entries = match fs::read_dir(&self.0) {
            Ok(entries) => entries,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(e),
        };
        let mut names: Vec<_> = entries
            .filter_map(|entry| {
                let name = entry.ok()?.file_name().into_string().ok()?;
                let (at, reason) = parse_name(&name)?;
                Some((at, reason, name))
            })
            .collect();
        names.sort_by_key(|(at, ..)| std::cmp::Reverse(*at));
        Ok(names)
    }

    /// Une copie illisible n'est pas proposée.
    pub fn list(&self) -> Result<Vec<Backup>, Error> {
        let names = self.names().map_err(|e| self.error(e))?;
        Ok(names
            .into_iter()
            .filter_map(|(at, reason, id)| {
                let sessions = self.read(&id).ok()?.sessions.len();
                Some(Backup {
                    id,
                    at,
                    reason,
                    sessions,
                })
            })
            .collect())
    }

    pub fn read(&self, id: &str) -> Result<File, Error> {
        // L'identifiant vient de l'interface : il ne doit désigner qu'une copie.
        if parse_name(id).is_none() {
            return Err(Error::UnknownBackup);
        }
        read_file(&self.0.join(id))?.ok_or(Error::UnknownBackup)
    }

    /// Garde `file`, tel qu'il était avant un changement.
    pub fn keep(&self, file: &File, reason: Reason) -> Result<(), Error> {
        if file.sessions.is_empty() && file.folders.is_empty() {
            return Ok(());
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_millis() as u64);
        self.keep_at(now, file, reason)
    }

    fn keep_at(&self, now: u64, file: &File, reason: Reason) -> Result<(), Error> {
        let names = self.names().map_err(|e| self.error(e))?;
        let same_day = |at: u64| at / DAY == now / DAY;
        if reason == Reason::Daily && names.iter().any(|(at, r, _)| *r == reason && same_day(*at)) {
            return Ok(());
        }
        let text = toml::to_string_pretty(file)?;
        // Deux suppressions de suite peuvent tomber dans la même milliseconde.
        let at = names.first().map_or(now, |(last, ..)| now.max(last + 1));
        let path = self.0.join(format!("{at}-{}.toml", reason.suffix()));
        write_new(&path, &text).map_err(|e| self.error(e))?;
        let old = names.iter().filter(|(_, r, _)| *r == reason);
        for (.., name) in old.skip(KEPT - 1) {
            // Une copie de trop ne gêne pas : elle partira la prochaine fois.
            let _ = fs::remove_file(self.0.join(name));
        }
        Ok(())
    }

    fn error(&self, source: io::Error) -> Error {
        Error::Io {
            path: self.0.display().to_string(),
            source,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Folder;

    fn library(name: &str) -> File {
        File {
            version: crate::VERSION,
            folders: vec![Folder {
                path: vec![name.into()],
                icon: String::new(),
                position: None,
            }],
            sessions: Vec::new(),
        }
    }

    #[test]
    fn a_day_is_kept_once_and_precautions_do_not_evict_days() {
        let dir = tempfile::tempdir().unwrap();
        let backups = Backups::beside(&dir.path().join("sessions.toml"));
        for day in 1..=40 {
            backups
                .keep_at(day * DAY, &library("matin"), Reason::Daily)
                .unwrap();
            backups
                .keep_at(day * DAY + 5, &library("soir"), Reason::Daily)
                .unwrap();
        }
        // Toutes au même instant.
        for _ in 0..50 {
            backups
                .keep_at(40 * DAY + 6, &library("avant"), Reason::Precaution)
                .unwrap();
        }
        let list = backups.list().unwrap();
        let count = |reason| list.iter().filter(|b| b.reason == reason).count();
        assert_eq!((count(Reason::Daily), count(Reason::Precaution)), (30, 30));
        assert!(list.is_sorted_by(|a, b| a.at > b.at));
        assert_eq!(list.last().unwrap().at, 11 * DAY);
        let first = backups.read(&list.last().unwrap().id).unwrap();
        assert_eq!(first.folders[0].path, ["matin"]);
    }

    #[test]
    fn only_backups_can_be_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sessions.toml");
        fs::write(&path, "version = 1").unwrap();
        let backups = Backups::beside(&path);
        for id in ["../sessions.toml", "1-autre.toml", "../1-jour.toml", ""] {
            assert!(
                matches!(backups.read(id), Err(Error::UnknownBackup)),
                "{id}"
            );
        }
        assert_eq!(backups.list().unwrap(), []);
    }
}
