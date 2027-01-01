//! Tout ce que les agents font dans JackIn : une ligne JSON au début de chaque action, une autre à sa
//! fin. Les commandes y sont en clair, jamais leurs sorties.

use std::{
    collections::HashMap,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Au-delà, le fichier est mis de côté. Un seul ancien est gardé.
const MAX_BYTES: u64 = 2 * 1024 * 1024;

/// Ce qu'un agent s'apprête à faire.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Action {
    /// Nom que l'agent se donne, parfois vide : rien ne le prouve.
    pub agent: String,
    /// Nom de l'outil MCP.
    pub tool: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Ending {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Code de sortie d'une commande.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<u32>,
    /// Commande arrêtée avant sa fin.
    #[serde(default)]
    pub stopped: bool,
}

/// Les dates sont en millisecondes depuis 1970.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Entry {
    pub id: String,
    pub at: u64,
    #[serde(flatten)]
    pub action: Action,
    /// Absente tant que l'action dure, ou si JackIn s'est arrêté entre-temps.
    pub end: Option<End>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct End {
    pub at: u64,
    #[serde(flatten)]
    pub ending: Ending,
}

#[derive(Serialize, Deserialize)]
struct Line {
    id: String,
    at: u64,
    #[serde(flatten)]
    event: Event,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Event {
    Start(Action),
    End(Ending),
}

pub struct History {
    path: PathBuf,
    writing: Mutex<()>,
}

impl History {
    pub fn at(path: PathBuf) -> Self {
        Self {
            path,
            writing: Mutex::default(),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Retourne de quoi noter la fin.
    pub fn start(&self, action: Action) -> io::Result<String> {
        let id = Uuid::new_v4().to_string();
        self.append(id.clone(), Event::Start(action))?;
        Ok(id)
    }

    pub fn end(&self, id: String, ending: Ending) -> io::Result<()> {
        self.append(id, Event::End(ending))
    }

    /// Les `count` dernières actions, de la plus récente à la plus ancienne.
    pub fn last(&self, count: usize) -> io::Result<Vec<Entry>> {
        let _writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
        let mut entries: Vec<Entry> = Vec::new();
        let mut places = HashMap::new();
        for path in [&self.older(), &self.path] {
            let bytes = match fs::read(path) {
                Ok(bytes) => bytes,
                Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e),
            };
            // Une ligne abîmée par une coupure de courant ne cache pas les autres.
            let lines = bytes
                .split(|byte| *byte == b'\n')
                .filter_map(|line| serde_json::from_slice::<Line>(line).ok());
            for Line { id, at, event } in lines {
                match event {
                    Event::Start(action) => {
                        places.insert(id.clone(), entries.len());
                        entries.push(Entry {
                            id,
                            at,
                            action,
                            end: None,
                        });
                    }
                    Event::End(ending) => {
                        if let Some(place) = places.get(&id) {
                            entries[*place].end = Some(End { at, ending });
                        }
                    }
                }
            }
        }
        Ok(entries.into_iter().rev().take(count).collect())
    }

    fn older(&self) -> PathBuf {
        self.path.with_extension("ancien.jsonl")
    }

    fn append(&self, id: String, event: Event) -> io::Result<()> {
        let at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |since| since.as_millis() as u64);
        let mut line = serde_json::to_vec(&Line { id, at, event })?;
        line.push(b'\n');
        let _writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(folder) = self.path.parent() {
            fs::create_dir_all(folder)?;
        }
        if fs::metadata(&self.path).is_ok_and(|file| file.len() > MAX_BYTES) {
            fs::rename(&self.path, self.older())?;
        }
        let mut file = fs::File::options()
            .create(true)
            .append(true)
            .open(&self.path)?;
        file.write_all(&line)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command(text: &str) -> Action {
        Action {
            agent: "claude-code".into(),
            tool: "run_command".into(),
            server: Some("demo".into()),
            command: Some(text.into()),
            ..Action::default()
        }
    }

    #[test]
    fn actions_survive_a_restart_with_their_ending() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("logs/agents.jsonl");
        let history = History::at(path.clone());
        assert_eq!(history.last(9).unwrap(), []);
        let first = history.start(command("df -h\nuptime")).unwrap();
        history.start(command("sleep 99")).unwrap();
        // Une ligne abîmée au milieu.
        let mut file = fs::File::options().append(true).open(&path).unwrap();
        file.write_all(b"{\"id\":\"x\n").unwrap();
        let ending = Ending {
            status: Some(1),
            ..Ending::default()
        };
        history.end(first, ending.clone()).unwrap();

        let entries = History::at(path).last(9).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].action, command("sleep 99"));
        assert_eq!(entries[0].end, None);
        assert_eq!(entries[1].action, command("df -h\nuptime"));
        assert_eq!(entries[1].end.as_ref().unwrap().ending, ending);
    }

    #[test]
    fn a_full_file_is_set_aside_and_still_read() {
        let folder = tempfile::tempdir().unwrap();
        let history = History::at(folder.path().join("agents.jsonl"));
        let long = history
            .start(command(&"x".repeat(MAX_BYTES as usize)))
            .unwrap();
        history.end(long, Ending::default()).unwrap();
        history.start(command("df -h")).unwrap();
        let entries = history.last(9).unwrap();
        assert_eq!(entries.len(), 2);
        assert!(entries[1].end.is_some());
        assert!(fs::metadata(history.path()).unwrap().len() < 1000);
        assert_eq!(history.last(1).unwrap().len(), 1);
    }
}
