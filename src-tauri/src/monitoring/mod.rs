//! SSH-based monitoring of Linux servers. Disabled until the user starts it
//! for a session. Each sample runs ONE fixed, read-only command (no user
//! input is ever interpolated) and parses /proc, df and ps output.

pub mod parse;
pub mod probes;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tokio::sync::oneshot;

use crate::error::AppResult;
use crate::ssh::{self, SshHandle};
pub use parse::{Sample, Snapshot};

/// The only command monitoring ever runs. Read-only.
pub const PROBE: &str = "LC_ALL=C; export LC_ALL; \
echo @@stat; head -n 1 /proc/stat; \
echo @@mem; cat /proc/meminfo; \
echo @@load; cat /proc/loadavg; \
echo @@uptime; cat /proc/uptime; \
echo @@net; cat /proc/net/dev; \
echo @@df; df -kP 2>/dev/null; \
echo @@host; hostname; \
echo @@kernel; uname -r; \
echo @@os; cat /etc/os-release 2>/dev/null; \
echo @@nproc; nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo; \
echo @@ps; ps -eo pid,user,pcpu,pmem,comm --sort=-pcpu 2>/dev/null | head -n 16; \
echo @@user; id -un; \
echo @@end";

/// Lighter probe for the status bar under SSH terminals: no process list.
/// Fixed and read-only, like `PROBE`.
pub const STATUS_PROBE: &str = "LC_ALL=C; export LC_ALL; \
echo @@stat; head -n 1 /proc/stat; \
echo @@mem; cat /proc/meminfo; \
echo @@load; cat /proc/loadavg; \
echo @@uptime; cat /proc/uptime; \
echo @@net; cat /proc/net/dev; \
echo @@df; df -kP 2>/dev/null; \
echo @@host; hostname; \
echo @@kernel; uname -r; \
echo @@os; cat /etc/os-release 2>/dev/null; \
echo @@nproc; nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo; \
echo @@user; id -un; \
echo @@end";

/// Status-bar refresh bounds (seconds). One small exec channel per refresh.
pub const STATUS_MIN_INTERVAL: u64 = 2;
pub const STATUS_MAX_INTERVAL: u64 = 60;

pub const MIN_INTERVAL: u64 = 5;
pub const MAX_INTERVAL: u64 = 3600;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum MonitorEvent {
    Sample { sample: Box<Sample> },
    Error { message: String },
    Stopped,
}

struct Running {
    stop: Option<oneshot::Sender<()>>,
    session_id: String,
    last: Option<Sample>,
    /// Status-bar monitors are not listed with the user's monitoring jobs.
    status_bar: bool,
}

/// The connection a monitor samples over: its own (closed when it stops) or
/// an SSH terminal's (left open).
enum Conn {
    /// The monitor's own connection, plus the ProxyJump chain handles to keep
    /// alive (hop 1 … last) and disconnect when the monitor stops.
    Owned(SshHandle, Vec<SshHandle>),
    Shared(Arc<SshHandle>),
}

impl Conn {
    fn handle(&self) -> &SshHandle {
        match self {
            Conn::Owned(h, _) => h,
            Conn::Shared(h) => h,
        }
    }
}

#[derive(Default, Clone)]
pub struct MonitorManager {
    inner: Arc<Mutex<HashMap<String, Running>>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorSummary {
    pub id: String,
    pub session_id: String,
    pub last: Option<Sample>,
}

impl MonitorManager {
    pub fn start(
        &self,
        id: String,
        session_id: String,
        handle: SshHandle,
        jumps: Vec<SshHandle>,
        interval: Duration,
        on_event: impl Fn(MonitorEvent) + Send + Sync + 'static,
    ) {
        self.start_with(id, session_id, Conn::Owned(handle, jumps), true, interval, on_event)
    }

    /// Status bar of an SSH terminal: runs `STATUS_PROBE` on the terminal's own
    /// connection (no new login) and never closes it.
    pub fn start_shared(
        &self,
        id: String,
        session_id: String,
        handle: Arc<SshHandle>,
        interval: Duration,
        on_event: impl Fn(MonitorEvent) + Send + Sync + 'static,
    ) {
        self.start_with(id, session_id, Conn::Shared(handle), false, interval, on_event)
    }

    fn start_with(
        &self,
        id: String,
        session_id: String,
        conn: Conn,
        processes: bool,
        interval: Duration,
        on_event: impl Fn(MonitorEvent) + Send + Sync + 'static,
    ) {
        let (stop_tx, mut stop_rx) = oneshot::channel();
        let status_bar = matches!(conn, Conn::Shared(_));
        self.inner
            .lock()
            .unwrap()
            .insert(id.clone(), Running { stop: Some(stop_tx), session_id, last: None, status_bar });
        let inner = self.inner.clone();
        tokio::spawn(async move {
            let mut prev: Option<Snapshot> = None;
            let mut failures = 0;
            // Which fixed probe to run: detected once from `uname -s`.
            let platform =
                match tokio::time::timeout(Duration::from_secs(15), ssh::exec(conn.handle(), probes::DETECT, 4096))
                    .await
                {
                    Ok(Ok((code, out))) => probes::platform_from_uname(code, &out),
                    _ => probes::Platform::Linux,
                };
            let probe = probes::probe(platform, processes);
            loop {
                let handle = conn.handle();
                let result = tokio::time::timeout(Duration::from_secs(30), ssh::exec(handle, &probe, 256 * 1024)).await;
                match result {
                    Ok(Ok((_, out))) if !out.contains("@@end") => {
                        failures += 1;
                        on_event(MonitorEvent::Error {
                            message: "this server does not provide statistics NexTerm can read (Linux, macOS, FreeBSD or Windows)".into(),
                        });
                    }
                    Ok(Ok((_, out))) => {
                        failures = 0;
                        let snap = parse::parse(&out);
                        let sample = parse::sample(&snap, prev.as_ref());
                        if let Some(r) = inner.lock().unwrap().get_mut(&id) {
                            r.last = Some(sample.clone());
                        }
                        on_event(MonitorEvent::Sample { sample: Box::new(sample) });
                        prev = Some(snap);
                    }
                    Ok(Err(e)) => {
                        failures += 1;
                        on_event(MonitorEvent::Error { message: e.to_string() });
                    }
                    Err(_) => {
                        failures += 1;
                        on_event(MonitorEvent::Error { message: "the monitoring command timed out".into() });
                    }
                }
                if failures >= 3 || handle.is_closed() {
                    on_event(MonitorEvent::Error { message: "monitoring stopped after repeated failures".into() });
                    break;
                }
                tokio::select! {
                    _ = tokio::time::sleep(interval) => {}
                    _ = &mut stop_rx => break,
                }
            }
            inner.lock().unwrap().remove(&id);
            if let Conn::Owned(handle, jumps) = conn {
                let _ = handle.disconnect(russh::Disconnect::ByApplication, "", "en").await;
                for j in jumps.into_iter().rev() {
                    let _ = j.disconnect(russh::Disconnect::ByApplication, "", "en").await;
                }
            }
            on_event(MonitorEvent::Stopped);
        });
    }

    pub fn stop(&self, id: &str) -> bool {
        match self.inner.lock().unwrap().get_mut(id).and_then(|r| r.stop.take()) {
            Some(tx) => tx.send(()).is_ok(),
            None => false,
        }
    }

    pub fn stop_all(&self) {
        for r in self.inner.lock().unwrap().values_mut() {
            if let Some(tx) = r.stop.take() {
                let _ = tx.send(());
            }
        }
    }

    pub fn summaries(&self) -> Vec<MonitorSummary> {
        self.inner
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, r)| !r.status_bar)
            .map(|(id, r)| MonitorSummary { id: id.clone(), session_id: r.session_id.clone(), last: r.last.clone() })
            .collect()
    }
}

pub fn clamp_interval(secs: u64) -> AppResult<Duration> {
    Ok(Duration::from_secs(secs.clamp(MIN_INTERVAL, MAX_INTERVAL)))
}
