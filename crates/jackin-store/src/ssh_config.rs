//! Lecture de `~/.ssh/config`, jamais modifié. Suit `ssh_config(5)` pour ce dont JackIn se sert :
//! la première valeur trouvée l'emporte, et un bastion peut être l'alias d'un autre serveur.

use std::{
    fs,
    path::{Path, PathBuf},
};

use crate::{Auth, Hop, Imported, SavedSession};

/// Dossier où vont les serveurs importés.
const FOLDER: &str = "Config SSH";
/// Comme OpenSSH, contre un fichier qui s'inclut lui-même.
const MAX_INCLUDES: usize = 16;
const MAX_JUMPS: usize = 8;

/// `None` si le fichier n'existe pas.
pub fn read(home: &Path) -> std::io::Result<Option<Imported>> {
    let path = home.join(".ssh").join("config");
    if !path.exists() {
        return Ok(None);
    }
    let mut lines = Vec::new();
    expand(&read_text(&path)?, home, 0, &mut lines);
    Ok(Some(convert(&lines, home)))
}

fn read_text(path: &Path) -> std::io::Result<String> {
    Ok(String::from_utf8_lossy(&fs::read(path)?).into_owned())
}

type Line = (String, Vec<String>);

/// Remplace chaque `Include` par le contenu des fichiers désignés.
fn expand(text: &str, home: &Path, depth: usize, lines: &mut Vec<Line>) {
    for (key, values) in text.lines().filter_map(split) {
        if key != "include" {
            lines.push((key, values));
            continue;
        }
        if depth >= MAX_INCLUDES {
            continue;
        }
        // Un `Host` ouvert dans le fichier inclus s'y arrête.
        let open = lines.iter().rfind(|(key, _)| is_block(key)).cloned();
        for path in values.iter().flat_map(|value| included(value, home)) {
            if let Ok(text) = read_text(&path) {
                expand(&text, home, depth + 1, lines);
                lines.push(open.clone().unwrap_or(("host".into(), vec!["*".into()])));
            }
        }
    }
}

fn is_block(key: &str) -> bool {
    key == "host" || key == "match"
}

/// Fichiers désignés par un `Include`, dont le nom peut contenir des jokers.
fn included(value: &str, home: &Path) -> Vec<PathBuf> {
    let path = home.join(".ssh").join(local(value, home));
    let (Some(folder), Some(name)) = (path.parent(), path.file_name()) else {
        return Vec::new();
    };
    let name = name.to_string_lossy();
    let mut paths: Vec<_> = fs::read_dir(folder)
        .into_iter()
        .flatten()
        .filter_map(|entry| Some(entry.ok()?.path()))
        .filter(|path| {
            let file = path.file_name().unwrap_or_default().to_string_lossy();
            path.is_file() && matches(&name, &file)
        })
        .collect();
    paths.sort();
    paths
}

/// `Clé valeur`, `Clé=valeur` ou `Clé "valeur avec espaces"`. La clé est rendue en minuscules.
fn split(line: &str) -> Option<Line> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') {
        return None;
    }
    let end = line.find(|c: char| c.is_whitespace() || c == '=')?;
    let (key, rest) = line.split_at(end);
    let rest = rest.trim_start();
    let rest = rest.strip_prefix('=').unwrap_or(rest);
    let mut values = Vec::new();
    let mut value = String::new();
    let (mut quoted, mut started) = (false, false);
    for c in rest.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                started = true;
            }
            '#' if !quoted && !started => break,
            c if c.is_whitespace() && !quoted => {
                if started {
                    values.push(std::mem::take(&mut value));
                }
                started = false;
            }
            c => {
                value.push(c);
                started = true;
            }
        }
    }
    if started {
        values.push(value);
    }
    (!values.is_empty()).then(|| (key.to_lowercase(), values))
}

/// `*` et `?`, sans tenir compte de la casse.
fn matches(pattern: &str, text: &str) -> bool {
    fn inner(pattern: &[char], text: &[char]) -> bool {
        match pattern.split_first() {
            None => text.is_empty(),
            Some(('*', rest)) => (0..=text.len()).any(|skip| inner(rest, &text[skip..])),
            Some((c, rest)) => text
                .split_first()
                .is_some_and(|(first, text)| (*c == '?' || c == first) && inner(rest, text)),
        }
    }
    let chars = |text: &str| text.to_lowercase().chars().collect::<Vec<_>>();
    inner(&chars(pattern), &chars(text))
}

fn applies(patterns: &[String], alias: &str) -> bool {
    let excluded = |p: &String| p.strip_prefix('!').is_some_and(|p| matches(p, alias));
    !patterns.iter().any(excluded) && patterns.iter().any(|p| matches(p, alias))
}

struct Config<'a> {
    lines: &'a [Line],
    home: &'a Path,
}

impl Config<'_> {
    /// Première valeur de `key` pour ce serveur. Les blocs `Match` sont ignorés : leurs conditions
    /// dépendent du moment de la connexion.
    fn get(&self, alias: &str, key: &str) -> Option<&str> {
        let mut active = true;
        for (name, values) in self.lines {
            match name.as_str() {
                "host" => active = applies(values, alias),
                "match" => active = false,
                _ if active && name == key => return values.first().map(String::as_str),
                _ => {}
            }
        }
        None
    }

    fn hop(&self, alias: &str, user: Option<&str>, port: Option<u16>) -> Option<Hop> {
        let host = self.get(alias, "hostname").unwrap_or(alias);
        let port = match (port, self.get(alias, "port")) {
            (Some(port), _) => port,
            (None, Some(port)) => port.parse().ok().filter(|port| *port != 0)?,
            (None, None) => 22,
        };
        Some(Hop {
            host: host.replace("%h", alias).replace("%%", "%"),
            port,
            // Sans utilisateur : à compléter à la première connexion.
            user: user
                .or_else(|| self.get(alias, "user"))
                .unwrap_or_default()
                .into(),
            auth: self.auth(alias),
        })
    }

    fn auth(&self, alias: &str) -> Auth {
        let ssh = self.home.join(".ssh");
        let chosen = self
            .get(alias, "identityfile")
            .filter(|path| !path.eq_ignore_ascii_case("none"))
            .map(|path| ssh.join(local(path, self.home)));
        // Sans clé désignée, `ssh` essaie celles qui portent un nom habituel.
        let usual = || {
            ["id_ed25519", "id_ecdsa", "id_rsa"]
                .map(|name| ssh.join(name))
                .into_iter()
                .find(|path| path.is_file())
        };
        chosen
            .or_else(usual)
            .map_or(Auth::Password, |path| Auth::Key {
                path: path.display().to_string(),
            })
    }

    /// Bastions à traverser, dans l'ordre.
    fn jumps(&self, alias: &str, depth: usize) -> Option<Vec<Hop>> {
        let list = self.get(alias, "proxyjump").unwrap_or("none");
        if list.eq_ignore_ascii_case("none") {
            return Some(Vec::new());
        }
        if depth >= MAX_JUMPS {
            return None;
        }
        let mut jumps = Vec::new();
        for (index, text) in list.split(',').enumerate() {
            let (user, host, port) = destination(text.trim())?;
            // Le premier peut lui-même se trouver derrière un bastion.
            if index == 0 {
                jumps = self.jumps(host, depth + 1)?;
            }
            jumps.push(self.hop(host, user, port)?);
        }
        Some(jumps)
    }
}

/// `[ssh://][utilisateur@]hôte[:port]`, avec `[…]` autour d'une IPv6.
fn destination(text: &str) -> Option<(Option<&str>, &str, Option<u16>)> {
    let text = text.strip_prefix("ssh://").unwrap_or(text);
    let (user, rest) = match text.rsplit_once('@') {
        Some((user, rest)) => (Some(user), rest),
        None => (None, text),
    };
    let (host, port) = match rest.strip_prefix('[').and_then(|rest| rest.split_once(']')) {
        Some((host, port)) => (host, port.strip_prefix(':')),
        None => match rest.split_once(':') {
            Some((host, port)) if !port.contains(':') => (host, Some(port)),
            _ => (rest, None),
        },
    };
    let port = match port {
        Some(port) => Some(port.parse().ok()?),
        None => None,
    };
    (!host.is_empty()).then_some((user, host, port))
}

/// Remplace `~` et `%d`, le dossier personnel. Un chemin relatif le reste.
fn local(path: &str, home: &Path) -> PathBuf {
    let path = path.replace("%d", &home.display().to_string());
    match path.strip_prefix("~/").or(path.strip_prefix(r"~\")) {
        Some(rest) => home.join(rest.replace('/', std::path::MAIN_SEPARATOR_STR)),
        None => path.into(),
    }
}

fn convert(lines: &[Line], home: &Path) -> Imported {
    let config = Config { lines, home };
    let mut imported = Imported::default();
    let mut seen = Vec::new();
    let hosts = lines.iter().filter(|(key, _)| key == "host");
    for alias in hosts.flat_map(|(_, values)| values) {
        // Un joker donne des réglages, pas un serveur.
        if alias.contains(['*', '?', '!']) || seen.contains(&alias) {
            continue;
        }
        seen.push(alias);
        if config
            .get(alias, "proxycommand")
            .is_some_and(|command| !command.eq_ignore_ascii_case("none"))
        {
            imported.skipped.push("ProxyCommand");
            continue;
        }
        let Some((target, jumps)) = config
            .hop(alias, None, None)
            .and_then(|target| Some((target, config.jumps(alias, 0)?)))
        else {
            imported.skipped.push("SSH incomplète");
            continue;
        };
        // GitHub, GitLab et les autres n'ouvrent pas de terminal.
        if target.user == "git" {
            imported.skipped.push("dépôt Git");
            continue;
        }
        let jumps = jumps
            .into_iter()
            .map(|mut jump| {
                if jump.user.is_empty() {
                    jump.user.clone_from(&target.user);
                }
                jump
            })
            .collect();
        imported.sessions.push(SavedSession {
            id: String::new(),
            name: alias.clone(),
            icon: String::new(),
            folder: vec![FOLDER.into()],
            position: None,
            target,
            jumps,
            rdp: None,
        });
    }
    imported
}

#[cfg(test)]
mod tests {
    use super::*;

    fn import(files: &[(&str, &str)]) -> (tempfile::TempDir, Imported) {
        let home = tempfile::tempdir().unwrap();
        for (name, text) in files {
            let path = home.path().join(".ssh").join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        let imported = read(home.path()).unwrap().unwrap();
        (home, imported)
    }

    fn describe(hop: &Hop) -> String {
        format!("{}@{}:{}", hop.user, hop.host, hop.port)
    }

    #[test]
    fn the_first_value_wins_and_wildcards_complete() {
        let (home, imported) = import(&[(
            "config",
            "# commentaire\nHost web web2 *.lan\n  HostName=%h.exemple.fr\n  User bob # moi\n\
             Host web2\n\tUser alice\n  Port 2222\n  IdentityFile \"~/.ssh/ma clé\"\n\
             Match user root\n  Port 1\n\
             Host * !web\n  IdentityFile id_commun\n  Port 23\n",
        )]);
        let [web, web2] = imported.sessions.as_slice() else {
            panic!("{imported:#?}");
        };
        assert_eq!(describe(&web.target), "bob@web.exemple.fr:22");
        assert_eq!(web.target.auth, Auth::Password);
        assert_eq!((web.name.as_str(), web.folder[0].as_str()), ("web", FOLDER));
        assert_eq!(describe(&web2.target), "bob@web2.exemple.fr:2222");
        let key = home.path().join(".ssh").join("ma clé");
        assert_eq!(
            web2.target.auth,
            Auth::Key {
                path: key.display().to_string()
            }
        );
    }

    #[test]
    fn jump_hosts_are_resolved_in_order() {
        let (_home, imported) = import(&[(
            "config",
            "Host cible\n User bob\n ProxyJump second,root@10.0.0.3:2200\n\
             Host second\n HostName 10.0.0.2\n User eve\n ProxyJump premier\n\
             Host premier\n HostName 10.0.0.1\n\
             Host boucle\n ProxyJump boucle\n",
        )]);
        let target = &imported.sessions[0];
        let jumps: Vec<_> = target.jumps.iter().map(describe).collect();
        assert_eq!(
            jumps,
            ["bob@10.0.0.1:22", "eve@10.0.0.2:22", "root@10.0.0.3:2200"]
        );
        assert_eq!(imported.sessions.len(), 3);
        assert_eq!(imported.skipped, ["SSH incomplète"]);
    }

    #[test]
    fn includes_are_followed_and_the_rest_is_reported() {
        let (_home, imported) = import(&[
            (
                "config",
                "Host a\n User bob\n Include conf.d/*.conf config\n Port 2022\n\
                 Host github.com\n User git\nHost b\n ProxyCommand nc %h %p\n",
            ),
            ("conf.d/1.conf", "Host inclus\n HostName 10.1.1.1\n"),
            ("conf.d/ignoré.txt", "Host non\n"),
            ("id_rsa", "clé"),
        ]);
        let names: Vec<_> = imported.sessions.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["a", "inclus"]);
        assert_eq!(describe(&imported.sessions[0].target), "bob@a:2022");
        assert!(matches!(&imported.sessions[0].target.auth,
            Auth::Key { path } if path.ends_with("id_rsa")));
        assert_eq!(imported.skipped, ["dépôt Git", "ProxyCommand"]);
    }

    #[test]
    fn a_missing_file_is_not_an_error() {
        let home = tempfile::tempdir().unwrap();
        assert_eq!(read(home.path()).unwrap(), None);
    }
}
