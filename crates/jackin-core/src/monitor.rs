//! Moniteur du serveur : un `sh` distant qui lit `/proc` à la demande. Rien n'est installé.

use std::{collections::HashMap, time::Duration};

use russh::{ChannelMsg, ChannelReadHalf};
use serde::Serialize;
use tokio::{
    sync::watch,
    time::{Instant, sleep_until, timeout},
};

use crate::{Error, Session};

const INTERVAL: Duration = Duration::from_secs(2);
/// Les pourcentages comparent deux mesures : la deuxième suit de près la première.
const FIRST_INTERVAL: Duration = Duration::from_millis(500);
const DISKS_INTERVAL: Duration = Duration::from_secs(30);
const START_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_LINE: usize = 64 * 1024;

/// Envoyé avant le script : un compte limité à un menu ou un équipement réseau n'y répond pas
/// comme un vrai shell, et ne reçoit donc jamais la suite.
const PROBE: &str = "echo jackin-$((40 + 2))\n";
const PROBE_ANSWER: &str = "jackin-42";
const SCRIPT: &str = include_str!("monitor.sh");

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reading {
    pub host: String,
    pub os: Option<String>,
    pub cores: Option<u32>,
    /// Part occupée depuis la mesure précédente, de 0 à 1.
    pub cpu: Option<f64>,
    /// Sur 1, 5 et 15 minutes.
    pub load: Option<[f64; 3]>,
    pub memory: Memory,
    pub network: Option<Network>,
    /// En secondes.
    pub uptime: f64,
    /// `/` d'abord, puis du plus grand au plus petit.
    pub disks: Vec<Disk>,
}

/// En octets.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Memory {
    pub total: u64,
    pub used: u64,
    pub swap_total: u64,
    pub swap_used: u64,
}

/// En octets par seconde.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Network {
    pub interface: String,
    pub down: f64,
    pub up: f64,
}

/// En octets ; `percent` est celui de `df`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Disk {
    pub mount: String,
    pub total: u64,
    pub used: u64,
    pub percent: u8,
}

impl Session {
    /// Mesure tant que `visible` est vrai. Retourne si le serveur ne s'y prête pas : autre chose
    /// que Linux, ou commandes refusées.
    pub async fn monitor(
        &self,
        mut visible: watch::Receiver<bool>,
        mut on_reading: impl FnMut(Reading) + Send,
    ) -> Result<(), Error> {
        if visible.wait_for(|visible| *visible).await.is_err() {
            return Ok(());
        }
        let channel = self.handle.channel_open_session().await?;
        channel.exec(true, "sh").await?;
        let (read, write) = channel.split();
        let mut lines = Lines {
            read,
            buffer: Vec::new(),
        };
        let mut parser = Parser::default();
        let started = timeout(START_TIMEOUT, async {
            write.data_bytes(PROBE).await.ok()?;
            // Un .bashrc bavard peut écrire avant la réponse.
            while !lines.next().await?.ends_with(PROBE_ANSWER) {}
            // Le shell a fini de lire la première ligne : il lira le script, puis nos demandes.
            write.data_bytes(SCRIPT).await.ok()?;
            while parser.line(&lines.next().await?) != Some(Step::Ready) {}
            Some(())
        });
        if !matches!(started.await, Ok(Some(()))) {
            let _ = write.close().await;
            return Ok(());
        }

        let mut waiting = false;
        let mut disks_waiting = false;
        let mut disks_due = Instant::now();
        let mut next = Instant::now();
        let mut last: Option<Instant> = None;
        loop {
            let shown = *visible.borrow_and_update();
            tokio::select! {
                line = lines.next() => {
                    let Some(line) = line else { return Ok(()) };
                    match parser.line(&line) {
                        Some(Step::Reading(reading)) => {
                            let now = Instant::now();
                            // Après une pause, la moyenne porte sur toute sa durée : la remplacer vite.
                            let fresh = last.is_some_and(|last| now - last < INTERVAL * 2);
                            next = now + if fresh { INTERVAL } else { FIRST_INTERVAL };
                            last = Some(now);
                            waiting = false;
                            on_reading(*reading);
                        }
                        Some(Step::Disks) => disks_waiting = false,
                        _ => {}
                    }
                }
                () = sleep_until(next), if shown && !waiting => {
                    // `df` peut rester bloqué : jamais deux à la fois.
                    let all = !disks_waiting && Instant::now() >= disks_due;
                    if all {
                        disks_waiting = true;
                        disks_due = Instant::now() + DISKS_INTERVAL;
                    }
                    write.data_bytes(if all { "all\n" } else { "tick\n" }).await?;
                    waiting = true;
                }
                changed = visible.changed() => {
                    if changed.is_err() {
                        return Ok(());
                    }
                }
            }
        }
    }
}

struct Lines {
    read: ChannelReadHalf,
    buffer: Vec<u8>,
}

impl Lines {
    /// `None` : le shell est fini, ou ce n'en est pas un. Peut être abandonné sans rien perdre.
    async fn next(&mut self) -> Option<String> {
        loop {
            if let Some(end) = self.buffer.iter().position(|byte| *byte == b'\n') {
                let line: Vec<u8> = self.buffer.drain(..=end).collect();
                return Some(String::from_utf8_lossy(&line).trim_end().into());
            }
            if self.buffer.len() > MAX_LINE {
                return None;
            }
            match self.read.wait().await? {
                ChannelMsg::Data { data } => self.buffer.extend_from_slice(&data),
                ChannelMsg::Failure | ChannelMsg::Eof | ChannelMsg::Close => return None,
                _ => {}
            }
        }
    }
}

#[derive(Debug, PartialEq)]
enum Step {
    Ready,
    Reading(Box<Reading>),
    Disks,
}

#[derive(Default)]
struct Parser {
    host: String,
    os: Option<String>,
    cores: Option<u32>,
    current: Sample,
    previous: Option<Sample>,
    /// Interfaces de la route par défaut, avec leur métrique.
    routes: Vec<(u32, String)>,
    /// `None` tant que la table de routage n'est pas lue.
    interface: Option<Option<String>>,
    found_disks: Vec<(String, Disk)>,
    disks: Vec<Disk>,
}

#[derive(Default)]
struct Sample {
    /// Temps occupé et temps total de tous les cœurs.
    cpu: Option<(u64, u64)>,
    load: Option<[f64; 3]>,
    uptime: f64,
    memory: HashMap<String, u64>,
    /// Octets reçus et envoyés par interface.
    traffic: HashMap<String, (u64, u64)>,
}

impl Parser {
    fn line(&mut self, line: &str) -> Option<Step> {
        let Some(tagged) = line.strip_prefix('@') else {
            self.counter(line);
            return None;
        };
        let (tag, rest) = tagged.split_once(' ').unwrap_or((tagged, ""));
        match tag {
            "host" => self.host = rest.into(),
            "os" => self.os = Some(rest.into()).filter(|os: &String| !os.is_empty()),
            "cores" => self.cores = rest.parse().ok(),
            "ready" => return Some(Step::Ready),
            "cpu" => self.current.cpu = parse_cpu(rest),
            "load" => {
                let mut values = rest.split(' ').map_while(|value| value.parse().ok());
                self.current.load = (|| Some([values.next()?, values.next()?, values.next()?]))();
            }
            "uptime" => {
                let first = rest.split(' ').next().unwrap_or_default();
                self.current.uptime = first.parse().unwrap_or_default();
            }
            "end" => return Some(Step::Reading(Box::new(self.finish()))),
            "route" => {
                let mut fields = rest.splitn(3, ' ');
                // Un masque non nul est une moitié d'Internet, telle qu'un VPN en déclare.
                if fields.next() == Some("00000000")
                    && let Some(Ok(metric)) = fields.next().map(str::parse)
                    && let Some(name) = fields.next()
                {
                    self.routes.push((metric, name.into()));
                }
            }
            "routes" => {
                let best = std::mem::take(&mut self.routes).into_iter().min();
                self.interface = Some(best.map(|(_, name)| name));
            }
            "disk" => self.found_disks.extend(parse_disk(rest)),
            "disks" => {
                self.disks = sort_disks(std::mem::take(&mut self.found_disks));
                return Some(Step::Disks);
            }
            _ => {}
        }
        None
    }

    /// Lignes de `/proc/meminfo` (`Clé: valeur kB`) et de `/proc/net/dev` (seize compteurs).
    fn counter(&mut self, line: &str) {
        let Some((name, values)) = line.split_once(':') else {
            return;
        };
        let name = name.trim();
        let values: Vec<u64> = values
            .split_whitespace()
            .map_while(|value| value.parse().ok())
            .collect();
        match values[..] {
            [received, _, _, _, _, _, _, _, sent, ..] => {
                self.current.traffic.insert(name.into(), (received, sent));
            }
            [kilobytes] => {
                self.current.memory.insert(name.into(), kilobytes * 1024);
            }
            _ => {}
        }
    }

    fn finish(&mut self) -> Reading {
        let sample = std::mem::take(&mut self.current);
        let previous = self.previous.as_ref();
        let cpu = previous.and_then(|previous| {
            let ((busy, total), (busy_before, total_before)) = (sample.cpu?, previous.cpu?);
            let elapsed = total.checked_sub(total_before).filter(|ticks| *ticks > 0)?;
            Some((busy.saturating_sub(busy_before) as f64 / elapsed as f64).min(1.0))
        });
        let network = previous.and_then(|previous| {
            let interface = match self.interface.as_ref()? {
                Some(interface) => interface,
                // Sans route par défaut : l'interface la plus active.
                None => {
                    sample
                        .traffic
                        .iter()
                        .filter(|(name, _)| *name != "lo")
                        .max_by_key(|(_, (down, up))| down + up)?
                        .0
                }
            };
            let (now, before) = (
                sample.traffic.get(interface)?,
                previous.traffic.get(interface)?,
            );
            let elapsed = sample.uptime - previous.uptime;
            (elapsed > 0.0).then(|| Network {
                interface: interface.clone(),
                down: now.0.saturating_sub(before.0) as f64 / elapsed,
                up: now.1.saturating_sub(before.1) as f64 / elapsed,
            })
        });
        let reading = Reading {
            host: self.host.clone(),
            os: self.os.clone(),
            cores: self.cores,
            cpu,
            load: sample.load,
            memory: memory(&sample.memory),
            network,
            uptime: sample.uptime,
            disks: self.disks.clone(),
        };
        self.previous = Some(sample);
        reading
    }
}

/// user nice system idle iowait irq softirq steal. La suite est déjà comptée dans user et nice.
fn parse_cpu(fields: &str) -> Option<(u64, u64)> {
    let ticks: Vec<u64> = fields
        .split_whitespace()
        .take(8)
        .map_while(|value| value.parse().ok())
        .collect();
    let idle = ticks.get(3)? + ticks.get(4).unwrap_or(&0);
    let total: u64 = ticks.iter().sum();
    Some((total - idle, total))
}

fn memory(values: &HashMap<String, u64>) -> Memory {
    let get = |name: &str| values.get(name).copied();
    let sum = |names: &[&str]| names.iter().filter_map(|name| get(name)).sum();
    let total = get("MemTotal").unwrap_or_default();
    // MemAvailable n'existe que depuis Linux 3.14.
    let available = get("MemAvailable")
        .unwrap_or_else(|| sum(&["MemFree", "Buffers", "Cached", "SReclaimable"]));
    let swap_total = get("SwapTotal").unwrap_or_default();
    Memory {
        total,
        used: total.saturating_sub(available),
        swap_total,
        swap_used: swap_total.saturating_sub(get("SwapFree").unwrap_or_default()),
    }
}

/// `périphérique blocs utilisés libres 58% montage`, où les deux extrémités peuvent contenir des
/// espaces.
fn parse_disk(line: &str) -> Option<(String, Disk)> {
    const VIRTUAL: [&str; 9] = [
        "tmpfs", "devtmpfs", "udev", "dev", "run", "none", "shm", "overlay", "efivarfs",
    ];
    let fields: Vec<&str> = line.split_whitespace().collect();
    let at = fields
        .iter()
        .position(|field| field.ends_with('%'))
        .filter(|at| *at >= 4)?;
    let percent = fields[at].trim_end_matches('%').parse().ok()?;
    let total: u64 = fields[at - 3].parse().ok()?;
    let used: u64 = fields[at - 2].parse().ok()?;
    let device = fields[..at - 3].join(" ");
    let mount = fields[at + 1..].join(" ");
    let real = mount == "/"
        || !(VIRTUAL.contains(&device.as_str())
            || device.starts_with("/dev/loop")
            // Fichiers que Docker monte un par un.
            || mount.starts_with("/etc/"));
    (real && total > 0 && !mount.is_empty()).then(|| {
        let disk = Disk {
            mount,
            total: total * 1024,
            used: used * 1024,
            percent,
        };
        (device, disk)
    })
}

/// Un périphérique monté plusieurs fois ne compte qu'une fois, à son chemin le plus court.
fn sort_disks(mut found: Vec<(String, Disk)>) -> Vec<Disk> {
    found.sort_by_key(|(_, disk)| disk.mount.len());
    let mut devices = Vec::new();
    let mut disks = Vec::new();
    for (device, disk) in found {
        if !devices.contains(&device) {
            devices.push(device);
            disks.push(disk);
        }
    }
    disks.sort_by_key(|disk| (disk.mount != "/", std::cmp::Reverse(disk.total)));
    disks
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed(parser: &mut Parser, text: &str) -> Vec<Reading> {
        text.lines()
            .filter_map(|line| match parser.line(line) {
                Some(Step::Reading(reading)) => Some(*reading),
                _ => None,
            })
            .collect()
    }

    const FIRST: &str = "\
@host demo-web
@os Debian GNU/Linux 13 (trixie)
@cores 4
@ready
@cpu 100 0 100 700 100 0 0 0 50 0
@load 0.42 0.30 0.25 1/234 5678
@uptime 1000.00 3500.00
MemTotal:       16000 kB
MemFree:         1000 kB
MemAvailable:   10000 kB
SwapTotal:       2000 kB
SwapFree:        1500 kB
HugePages_Total:       0
Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop
    lo: 9999999 1 0 0 0 0 0 0 9999999 1 0 0 0 0 0 0
  eth0:1000 1 0 0 0 0 0 0 500 1 0 0 0 0 0 0
@end
@route 00000080 0 wg0
@route 00000000 200 wlan0
@route 00000000 100 eth0
@routes
@disk Filesystem 1024-blocks Used Available Capacity Mounted on
@disk tmpfs 100 1 99 1% /run
@disk /dev/sdb1 9000 8190 810 91% /srv/mes données
@disk /dev/loop3 50 50 0 100% /snap/core/1
@disk /dev/sda1 1000 580 420 58% /
@disk /dev/sda1 1000 580 420 58% /var/lib/lien
@disk tank/data 5000 100 4900 2% /tank
@disks
";

    #[test]
    fn readings_match_the_server_tools() {
        let mut parser = Parser::default();
        let [first] = &feed(&mut parser, FIRST)[..] else {
            panic!("une seule mesure attendue");
        };
        assert_eq!(first.host, "demo-web");
        assert_eq!(first.os.as_deref(), Some("Debian GNU/Linux 13 (trixie)"));
        assert_eq!((first.cores, first.uptime), (Some(4), 1000.0));
        assert_eq!(first.load, Some([0.42, 0.30, 0.25]));
        // Rien à comparer pour l'instant.
        assert_eq!((first.cpu, &first.network), (None, &None));
        assert_eq!(
            first.memory,
            Memory {
                total: 16000 * 1024,
                used: 6000 * 1024,
                swap_total: 2000 * 1024,
                swap_used: 500 * 1024,
            }
        );

        let second = feed(
            &mut parser,
            "@cpu 150 0 125 800 125 0 0 0 99 0\n@uptime 1002.00 3500.00\n\
             eth0: 5000 1 0 0 0 0 0 0 700 1 0 0 0 0 0 0\n@end",
        )
        .remove(0);
        assert_eq!(second.cpu, Some(0.375));
        assert_eq!(
            second.network,
            Some(Network {
                interface: "eth0".into(),
                down: 2000.0,
                up: 100.0
            })
        );
        let disks: Vec<_> = second
            .disks
            .iter()
            .map(|disk| (disk.mount.as_str(), disk.percent))
            .collect();
        assert_eq!(disks, [("/", 58), ("/srv/mes données", 91), ("/tank", 2)]);

        // Noms attendus par l'interface, dans `src/lib/backend.ts`.
        let sent = serde_json::to_value(&second).unwrap();
        assert_eq!(sent["memory"]["swapTotal"], 0);
        assert_eq!(sent["network"]["down"], 2000.0);
        assert_eq!(sent["disks"][0]["percent"], 58);
        assert_eq!(sent["host"], "demo-web");
    }

    #[test]
    fn missing_or_garbled_values_do_not_invent_readings() {
        let mut parser = Parser::default();
        let empty = feed(&mut parser, "@cpu\n@load x\n@uptime\nbruit\n@end").remove(0);
        assert_eq!((empty.cpu, empty.load), (None, None));
        // Compteurs remis à zéro : pas de pic imaginaire.
        feed(&mut parser, FIRST);
        let reset = feed(
            &mut parser,
            "@cpu 1 0 1 1 0\n@uptime 1002.0 1\neth0: 5 1 0 0 0 0 0 0 5 1 0 0 0 0 0 0\n@end",
        )
        .remove(0);
        assert_eq!(reset.cpu, None);
        assert_eq!(reset.network.map(|n| (n.down, n.up)), Some((0.0, 0.0)));
    }

    #[test]
    fn old_kernels_without_available_memory() {
        let values = [("MemTotal", 100), ("MemFree", 10), ("Cached", 30)];
        let values = values.map(|(name, value)| (name.to_string(), value));
        assert_eq!(memory(&HashMap::from(values)).used, 60);
    }

    #[test]
    fn the_script_keeps_unix_line_endings() {
        assert!(!SCRIPT.contains('\r'));
    }
}
