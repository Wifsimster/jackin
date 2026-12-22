use url::{Host, Url};

#[derive(Debug, PartialEq, Eq)]
pub enum LinkTarget {
    /// À ouvrir tel quel sur le PC.
    External(Url),
    /// Désigne le serveur distant : un tunnel est nécessaire.
    RemoteLocal { url: Url, host: String, port: u16 },
}

/// Un serveur peut afficher n'importe quel lien : seuls ces protocoles sont ouverts.
pub fn classify_link(raw: &str) -> Option<LinkTarget> {
    let url = Url::parse(raw.trim()).ok()?;
    match url.scheme() {
        "mailto" => return Some(LinkTarget::External(url)),
        "http" | "https" => {}
        _ => return None,
    }
    let local = match url.host()? {
        Host::Domain(name) => {
            let name = name.trim_end_matches('.');
            name == "localhost" || name.ends_with(".localhost")
        }
        Host::Ipv4(ip) => ip.is_loopback() || ip.is_unspecified(),
        Host::Ipv6(ip) => ip.is_loopback() || ip.is_unspecified(),
    };
    if !local {
        return Some(LinkTarget::External(url));
    }
    let port = url.port_or_known_default()?;
    let host = match url.host()? {
        Host::Ipv4(ip) if ip.is_loopback() => ip.to_string(),
        Host::Ipv6(ip) if ip.is_loopback() => ip.to_string(),
        _ => "localhost".into(),
    };
    Some(LinkTarget::RemoteLocal { url, host, port })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dangerous_schemes_are_refused() {
        for raw in [
            "file:///C:/Windows/System32/calc.exe",
            "javascript:alert(1)",
            "ms-msdt:/id",
            r"\\serveur\partage\x.exe",
            "C:\\Windows\\System32\\calc.exe",
            "pas un lien",
        ] {
            assert_eq!(classify_link(raw), None, "{raw}");
        }
    }

    #[test]
    fn server_local_links_need_a_tunnel() {
        for (raw, host, port) in [
            ("http://localhost:3000/a?b=1", "localhost", 3000),
            ("http://127.0.0.1:8080", "127.0.0.1", 8080),
            ("http://0.0.0.0:5173/", "localhost", 5173),
            ("https://[::1]/", "::1", 443),
            ("http://app.localhost:80", "localhost", 80),
        ] {
            match classify_link(raw) {
                Some(LinkTarget::RemoteLocal {
                    host: h, port: p, ..
                }) => {
                    assert_eq!((h.as_str(), p), (host, port), "{raw}");
                }
                other => panic!("{raw} : {other:?}"),
            }
        }
    }

    #[test]
    fn web_links_open_directly() {
        for raw in [
            "https://example.com/x",
            "mailto:a@example.com",
            "http://localhost.example.com",
        ] {
            assert!(
                matches!(classify_link(raw), Some(LinkTarget::External(_))),
                "{raw}"
            );
        }
    }
}
