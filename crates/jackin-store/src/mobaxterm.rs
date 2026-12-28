//! Lecture des exports MobaXterm (`.mobaconf`, `.mxtsessions`, `.moba`) et de `MobaXterm.ini`.
//!
//! Format non documenté par Mobatek, décrit par la communauté :
//! <https://gist.github.com/Ruzgfpegk/ab597838e4abbe8de30d7224afd062ea>.

use std::{collections::HashMap, path::Path};

use crate::{Auth, Hop, Rdp, SavedSession};

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Imported {
    pub sessions: Vec<SavedSession>,
    /// Types que JackIn ne sait pas ouvrir, un par session écartée.
    pub skipped: Vec<&'static str>,
}

pub fn parse(bytes: &[u8], home: &Path) -> Imported {
    // MobaXterm écrit en Windows-1252 ; l'UTF-8 est accepté pour les fichiers retouchés.
    let text = std::str::from_utf8(bytes).map_or_else(
        |_| encoding_rs::WINDOWS_1252.decode(bytes).0.into_owned(),
        |text| text.trim_start_matches('\u{feff}').to_owned(),
    );
    let users = named_users(&text);
    let mut imported = Imported::default();
    // Un fichier .moba ne contient qu'une ligne de session, sans section.
    let mut in_bookmarks = true;
    let mut folder = Vec::new();
    for line in text.lines().map(str::trim) {
        if let Some(section) = section(line) {
            in_bookmarks = section == "Bookmarks" || section.starts_with("Bookmarks_");
            folder.clear();
        } else if !in_bookmarks {
        } else if let Some(path) = line.strip_prefix("SubRep=") {
            folder = path
                .split('\\')
                .filter(|part| !part.is_empty())
                .map(unescape)
                .collect();
        } else if let Some((name, fields)) = split_session(line) {
            match read(&fields, &users, home) {
                Ok((target, jumps, rdp)) => imported.sessions.push(SavedSession {
                    id: String::new(),
                    name: unescape(name),
                    icon: String::new(),
                    folder: folder.clone(),
                    position: None,
                    target,
                    jumps,
                    rdp,
                }),
                Err(kind) => imported.skipped.push(kind),
            }
        }
    }
    imported
}

fn section(line: &str) -> Option<&str> {
    line.strip_prefix('[')?.strip_suffix(']')
}

/// Identifiants nommés, `nom=utilisateur:mot de passe chiffré`, qu'une session désigne par
/// `[nom]`. Le mot de passe n'est pas lu.
fn named_users(text: &str) -> HashMap<&str, &str> {
    text.lines()
        .map(str::trim)
        .skip_while(|line| *line != "[Credentials]")
        .skip(1)
        .take_while(|line| section(line).is_none())
        .filter_map(|line| {
            let (name, value) = line.split_once('=')?;
            let (user, _) = value.split_once(':')?;
            Some((name.trim(), user.trim()))
        })
        .collect()
}

/// `nom= #109#0%hôte%22%…#police…` : l'icône, puis les champs séparés par `%`.
fn split_session(line: &str) -> Option<(&str, Vec<&str>)> {
    let icon = line.match_indices('#').find_map(|(at, _)| {
        let rest = &line[at + 1..];
        let digits = rest.find(|c: char| !c.is_ascii_digit())?;
        (digits > 0 && rest[digits..].starts_with('#')).then_some((at, at + digits + 2))
    })?;
    // Le nom peut contenir « = » : c'est le dernier avant l'icône qui sépare.
    let name = &line[..line[..icon.0].rfind('=')?];
    let fields = line[icon.1..].split('#').next()?.split('%').collect();
    Some((name.trim(), fields))
}

fn read(
    fields: &[&str],
    users: &HashMap<&str, &str>,
    home: &Path,
) -> Result<(Hop, Vec<Hop>, Option<Rdp>), &'static str> {
    let field = |index: usize| fields.get(index).copied().unwrap_or_default().trim();
    let is_rdp = match field(0) {
        "0" => false,
        "4" => true,
        "5" => return Err("VNC"),
        "7" => return Err("SFTP"),
        "11" => return Err("Navigateur"),
        _ => return Err("Autre type"),
    };
    // Sans sa passerelle SSH ou RDP, la session ne joindrait pas le serveur.
    if is_rdp && !(field(13).is_empty() && field(20).is_empty()) {
        return Err("RDP par une passerelle");
    }
    let default_port = if is_rdp { 3389 } else { 22 };
    let hop = |host: &str, port: &str, user: &str, key: &str| {
        let named = user
            .trim()
            .strip_prefix('[')
            .and_then(|u| u.strip_suffix(']'));
        // Identifiant absent du fichier : à compléter à la première connexion.
        let user = named.map_or(user, |name| users.get(name).copied().unwrap_or_default());
        hop(host, port, default_port, user, key, home)
    };
    if is_rdp {
        let target = hop(field(1), field(2), field(3), "").ok_or("RDP incomplète")?;
        let rdp = Rdp {
            nla: field(24) != "0",
            program: unescape(field(12)),
            clipboard: true,
        };
        return Ok((target, Vec::new(), Some(rdp)));
    }
    let target = hop(field(1), field(2), field(3), field(14)).ok_or("SSH incomplète")?;
    // Un bastion par position ; ports, utilisateurs et clés peuvent manquer.
    let list = |index: usize| field(index).split("__PIPE__").collect::<Vec<_>>();
    let (hosts, ports, users, keys) = (list(8), list(9), list(10), list(15));
    let at = |list: &[&'_ str], index: usize| -> String {
        list.get(index).copied().unwrap_or_default().to_owned()
    };
    let jumps = hosts
        .iter()
        .enumerate()
        .filter_map(|(i, host)| {
            let mut jump = hop(host, &at(&ports, i), &at(&users, i), &at(&keys, i))?;
            // Comme MobaXterm : sans utilisateur propre, celui de la session.
            if jump.user.is_empty() {
                jump.user.clone_from(&target.user);
            }
            Some(jump)
        })
        .collect();
    Ok((target, jumps, None))
}

fn hop(
    host: &str,
    port: &str,
    default_port: u16,
    user: &str,
    key: &str,
    home: &Path,
) -> Option<Hop> {
    let host = unescape(host.trim());
    if host.is_empty() {
        return None;
    }
    let port = match port.trim() {
        "" => default_port,
        port => port.parse().ok().filter(|port| *port != 0)?,
    };
    let user = match user.trim() {
        // Défini ailleurs dans MobaXterm : à compléter à la première connexion.
        "<default>" => String::new(),
        user => unescape(user),
    };
    let key = unescape(key.trim());
    let auth = if key.is_empty() {
        Auth::Password
    } else {
        let home = home.display().to_string();
        let drive = home
            .split(':')
            .next()
            .filter(|d| d.len() == 1)
            .unwrap_or("C");
        Auth::Key {
            path: key
                .replace("_CurrentDrive_", drive)
                .replace("_ProfileDir_", &home)
                .replace("_MyDocuments_", &format!(r"{home}\Documents")),
        }
    };
    Some(Hop {
        host,
        port,
        user,
        auth,
    })
}

fn unescape(text: &str) -> String {
    text.replace("__PTVIRG__", ";")
        .replace("__DIEZE__", "#")
        .replace("__PERCENT__", "%")
        .replace("__DBLQUO__", "\"")
        .replace("__PIPE__", "|")
}

#[cfg(test)]
mod tests {
    use super::*;

    const TAIL: &str = "#MobaFont%10%0%0%-1%15%236,236,236%30,30,30%180,180,192%0%-1%0%%xterm%-1%0%_Std_Colors_0_%80%24%0%0%-1%<none>%%0%0%-1%-1#0# #-1";

    fn import(text: &str) -> Imported {
        let bytes = encoding_rs::WINDOWS_1252.encode(text).0;
        parse(&bytes, Path::new(r"C:\Users\bob"))
    }

    fn password(host: &str, port: u16, user: &str) -> Hop {
        Hop {
            host: host.into(),
            port,
            user: user.into(),
            auth: Auth::Password,
        }
    }

    #[test]
    fn a_full_export_keeps_folders_keys_and_gateways() {
        let imported = import(&format!(
            "[Bookmarks]\r\nSubRep=\r\nImgNum=42\r\n\
             Référence € a=b= #109#0%localhost%22%<default>%%-1%-1%%%%%0%0%0%%%-1%0%0%0%%1080%%0%0%1%%0%%%%0%-1%-1%0{TAIL}\r\n\
             Deck=#109#0%192.168.137.40%2222%deck%%0%0%%%%%0%0%0%_CurrentDrive_:\\cles\\deck.ppk%%-1{TAIL}\r\n\
             \r\n[Bookmarks_1]\r\nSubRep=Prod\\Données\r\nImgNum=41\r\n\
             via=; logout#109#0%db%22%root%%-1%-1%%b1__PIPE__b2%22__PIPE__2200%alice__PIPE__%0%0%0%_ProfileDir_\\.ssh\\id%__PIPE___ProfileDir_\\.ssh\\b2%-1{TAIL}\r\n\
             salle= #131#5%ecran%5900%-1{TAIL}\r\n\
             [Misc]\r\npiege= #109#0%ailleurs%22%x{TAIL}\r\n"
        ));
        assert_eq!(imported.skipped, ["VNC"]);
        let [reference, deck, via] = imported.sessions.as_slice() else {
            panic!("{imported:#?}");
        };
        assert_eq!(reference.name, "Référence € a=b");
        assert!(reference.folder.is_empty() && reference.jumps.is_empty());
        assert_eq!(reference.target, password("localhost", 22, ""));

        assert_eq!(
            (deck.target.port, deck.target.user.as_str()),
            (2222, "deck")
        );
        let key = |path: &str| Auth::Key { path: path.into() };
        assert_eq!(deck.target.auth, key(r"C:\cles\deck.ppk"));

        assert_eq!(
            (via.name.as_str(), via.folder.join("/")),
            ("via", "Prod/Données".into())
        );
        assert_eq!(via.target.auth, key(r"C:\Users\bob\.ssh\id"));
        let second = Hop {
            auth: key(r"C:\Users\bob\.ssh\b2"),
            ..password("b2", 2200, "root")
        };
        assert_eq!(via.jumps, [password("b1", 22, "alice"), second]);
    }

    #[test]
    fn double_backslashes_and_single_session_files_are_accepted() {
        let nested = import(&format!(
            "[Bookmarks_2]\nSubRep=A\\\\B\nx=#109#0%h%22%u{TAIL}"
        ));
        assert_eq!(nested.sessions[0].folder, ["A", "B"]);
        assert_eq!(import(&format!("x= #109#0%h%22%u{TAIL}")).sessions.len(), 1);
    }

    #[test]
    fn a_configuration_export_resolves_named_users() {
        // Le fichier commence par les réglages, et les identifiants peuvent suivre les sessions.
        let imported = import(&format!(
            "[Misc]\r\nSkin=Dark\r\n[Bookmarks]\r\nSubRep=\r\nImgNum=42\r\n\
             a= #109#0%h1%22%[infra]%%-1%-1%%b%22%[infra]%{TAIL}\r\n\
             b= #109#0%h2%22%[inconnu]%%-1{TAIL}\r\n\
             [Credentials]\r\ninfra=root:c2VjcmV0\r\n[Passwords]\r\ninconnu=x:y\r\n"
        ));
        let [first, second] = imported.sessions.as_slice() else {
            panic!("{imported:#?}");
        };
        assert_eq!(first.target, password("h1", 22, "root"));
        assert_eq!(first.jumps, [password("b", 22, "root")]);
        assert_eq!(second.target.user, "");
        assert!(!format!("{imported:?}").contains("c2VjcmV0"));
    }

    #[test]
    fn remote_desktops_keep_their_program_and_login_mode() {
        let imported = import(
            "[Bookmarks]\r\nSubRep=\r\n\
             bureau= #91#4%win%%CORP\\bob%0%0%0%0%-1%0%0%-1%%%%%0%0%%-1%%-1%-1%0%-1%0#\r\n\
             psm= #91#4%psm%3390%bob%0%0%0%0%-1%0%0%-1%psm /u root /a db /c PSM-SSH%%%%0%0%%-1%%-1%-1%0%0%0#\r\n\
             loin= #91#4%win%3389%bob%0%0%0%0%-1%0%0%-1%%bastion%22%bob%0%0%%-1%%-1#\r\n\
             ancienne= #91#4%vieux%3389%bob%0#\r\n",
        );
        assert_eq!(imported.skipped, ["RDP par une passerelle"]);
        let [desktop, psm, old] = imported.sessions.as_slice() else {
            panic!("{imported:#?}");
        };
        assert_eq!(desktop.target, password("win", 3389, r"CORP\bob"));
        let rdp = |nla, program: &str| {
            Some(Rdp {
                nla,
                program: program.into(),
                clipboard: true,
            })
        };
        assert_eq!(desktop.rdp, rdp(true, ""));
        assert_eq!(psm.target.port, 3390);
        assert_eq!(psm.rdp, rdp(false, "psm /u root /a db /c PSM-SSH"));
        assert_eq!(old.rdp, rdp(true, ""));
    }

    #[test]
    fn unrelated_files_import_nothing() {
        assert_eq!(import("[Section]\na=b\n#1#0%h%22"), Imported::default());
        assert_eq!(import(""), Imported::default());
        assert_eq!(import("x= #109#0%%22%u").skipped, ["SSH incomplète"]);
        assert_eq!(import("x= #109#0%h%99999%u").skipped, ["SSH incomplète"]);
    }
}
