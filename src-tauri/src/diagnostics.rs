use std::{
    sync::OnceLock,
    time::{Duration, Instant},
};

use serde::Serialize;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use tauri::State;

pub struct Started {
    at: Instant,
    ready: OnceLock<Duration>,
}

impl Started {
    pub fn now() -> Self {
        Self {
            at: Instant::now(),
            ready: OnceLock::new(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Measures {
    version: &'static str,
    startup_ms: Option<u128>,
    /// JackIn seul, puis avec les processus WebView2 qu'il a lancés.
    app_bytes: u64,
    total_bytes: u64,
    processes: usize,
}

#[tauri::command]
pub fn interface_ready(started: State<'_, Started>) {
    let elapsed = started.at.elapsed();
    if started.ready.set(elapsed).is_ok() {
        tracing::info!(ms = elapsed.as_millis(), "interface prête");
    }
}

#[tauri::command]
pub async fn measure(started: State<'_, Started>) -> Result<Measures, String> {
    let mut system = System::new().map_err(|e| e.to_string())?;
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().with_memory(),
    );
    let own = Pid::from_u32(std::process::id());
    let mut family = vec![own];
    let mut next = 0;
    while let Some(parent) = family.get(next).copied() {
        next += 1;
        for (pid, process) in system.processes() {
            if process.parent() == Some(parent) && !family.contains(pid) {
                family.push(*pid);
            }
        }
    }
    let memory = |pid: &Pid| system.process(*pid).map_or(0, |p| p.memory());
    Ok(Measures {
        version: env!("CARGO_PKG_VERSION"),
        startup_ms: started.ready.get().map(Duration::as_millis),
        app_bytes: memory(&own),
        total_bytes: family.iter().map(memory).sum(),
        processes: family.len(),
    })
}
