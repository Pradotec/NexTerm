//! SSH tunnels: local forwarding, remote forwarding and dynamic SOCKS5.
//!
//! Each running tunnel owns its SSH connection. Listeners bind to the
//! configured address only (127.0.0.1 by default).
//!
//! ## Self-healing (auto-reconnect)
//! A running tunnel is supervised exactly like a mounted drive
//! ([`crate::mount`]): a `supervise` loop watches the underlying SSH connection
//! and, when it drops **unexpectedly**, rebuilds it through the same connect
//! path `start` used — jump chain included — with bounded exponential backoff
//! (1, 2, 4, 8, 16 s, capped; at most [`MAX_RECONNECTS`] tries), surfacing a
//! [`TunnelState::Reconnecting`] state. A successful re-establish resets the
//! attempt budget. A **user-initiated** stop sets an `intentional` flag before
//! teardown and therefore never triggers a reconnect. After the budget is
//! exhausted the tunnel is marked [`TunnelState::Error`] with the last reason.
//!
//! The reconnect path needs the resolved [`SshTarget`]s (credentials included),
//! so they are captured once in a [`ReconnectCtx`] and kept for the tunnel's
//! lifetime — mirroring how a mount keeps its `MountSpec`. This lets a tunnel
//! recover even when it was started with a one-time (interactively typed)
//! secret, because the resolved material is retained in-process.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::ipc::Channel;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, Notify};

use crate::database::Db;
use crate::error::{AppError, AppResult};
use crate::models::{Tunnel, TunnelKind};
use crate::ssh::{self, ForwardMap, SshHandle, SshTarget};

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TunnelState {
    Stopped,
    Starting,
    Running,
    /// The SSH connection dropped unexpectedly after the tunnel was up; a
    /// bounded, backing-off reconnect is in progress.
    Reconnecting,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelStatus {
    pub id: String,
    pub state: TunnelState,
    pub error: Option<String>,
    pub active_connections: u64,
    pub total_connections: u64,
    pub started_at: Option<String>,
    /// The port actually bound (differs for remote forwards with port 0).
    pub bound_port: Option<u16>,
}

impl TunnelStatus {
    fn stopped(id: &str) -> Self {
        Self {
            id: id.into(),
            state: TunnelState::Stopped,
            error: None,
            active_connections: 0,
            total_connections: 0,
            started_at: None,
            bound_port: None,
        }
    }
}

/// Everything needed to rebuild a dropped tunnel's SSH connection through the
/// same (possibly multi-hop) path `start` used. Captured once at start and held
/// for the tunnel's lifetime; the resolved targets carry their credentials so a
/// reconnect never has to re-prompt.
#[derive(Clone)]
pub struct ReconnectCtx {
    pub db: Db,
    pub target: SshTarget,
    pub jumps: Vec<SshTarget>,
}

struct Running {
    /// Set by [`TunnelManager::stop`]/[`TunnelManager::stop_all`] before teardown
    /// so the supervisor can tell a user-initiated stop (no retry) from an
    /// unexpected drop (retry with backoff).
    intentional: Arc<AtomicBool>,
    /// Wakes the supervisor out of its health-watch / backoff immediately.
    stop: Arc<Notify>,
    active: Arc<AtomicU64>,
    total: Arc<AtomicU64>,
}

#[derive(Clone, Default)]
pub struct TunnelManager {
    running: Arc<Mutex<HashMap<String, Running>>>,
    status: Arc<Mutex<HashMap<String, TunnelStatus>>>,
    subscriber: Arc<Mutex<Option<Channel<TunnelStatus>>>>,
}

/// How many times an unexpectedly-dropped tunnel is reconnected before giving up.
const MAX_RECONNECTS: u32 = 5;

/// Backoff before reconnect `attempt` (0-based): 1s, 2s, 4s, 8s, 16s, capped at
/// 16s. Pure and unit-tested. Mirrors the mount supervisor's schedule.
fn reconnect_backoff(attempt: u32) -> Duration {
    Duration::from_secs((1u64 << attempt.min(4)).min(16))
}

/// Whether another reconnect should be attempted after a connection drop. A
/// user-initiated stop (`intentional`) never retries; neither does a tunnel that
/// never came up (`ever_ready` false — a start-time failure is surfaced to the
/// caller instead of hidden behind retries); retries are bounded by
/// `max_retries`. Pure and unit-tested; mirrors the mount supervisor's decision.
fn should_reconnect(intentional: bool, ever_ready: bool, attempt: u32, max_retries: u32) -> bool {
    !intentional && ever_ready && attempt < max_retries
}

/// One live, armed tunnel attempt: the SSH handle, the kept-alive jump handles,
/// the bound port and the canceller for this attempt's accept loop.
struct Armed {
    handle: Arc<SshHandle>,
    jumps: Vec<SshHandle>,
    bound_port: Option<u16>,
    cancel: watch::Sender<bool>,
}

/// Outcome of a bounded reconnect sequence.
enum Reconnected {
    Armed(Armed),
    /// A user stop happened during reconnect; [`TunnelManager::stop`] has already
    /// recorded the Stopped state.
    Stopped,
    /// The budget was exhausted; carries the last error for the Error state.
    Failed(String),
}

impl TunnelManager {
    pub fn subscribe(&self, ch: Channel<TunnelStatus>) {
        *self.subscriber.lock().unwrap() = Some(ch);
    }

    pub fn statuses(&self) -> Vec<TunnelStatus> {
        let running = self.running.lock().unwrap();
        self.status
            .lock()
            .unwrap()
            .values()
            .cloned()
            .map(|mut s| {
                if let Some(r) = running.get(&s.id) {
                    s.active_connections = r.active.load(Ordering::Relaxed);
                    s.total_connections = r.total.load(Ordering::Relaxed);
                }
                s
            })
            .collect()
    }

    pub fn is_running(&self, id: &str) -> bool {
        self.running.lock().unwrap().contains_key(id)
    }

    fn set(&self, s: TunnelStatus) {
        self.status.lock().unwrap().insert(s.id.clone(), s.clone());
        if let Some(ch) = self.subscriber.lock().unwrap().as_ref() {
            let _ = ch.send(s);
        }
    }

    /// Writes a status transition from the supervisor, but **only** if a user
    /// stop is not in effect — the `intentional` check and the write happen under
    /// the same status lock as [`TunnelManager::stop`]'s intentional-set + Stopped
    /// write, so a stop can never be overwritten by a racing Running/Reconnecting
    /// transition. Returns `false` when stopping (the supervisor must bail out).
    /// Never resurrects a forgotten tunnel: an absent status is treated as
    /// "stopping" so a deleted tunnel's row does not reappear.
    fn try_update(&self, id: &str, intentional: &AtomicBool, f: impl FnOnce(&mut TunnelStatus)) -> bool {
        let mut guard = self.status.lock().unwrap();
        if intentional.load(Ordering::SeqCst) {
            return false;
        }
        let Some(mut s) = guard.get(id).cloned() else {
            return false; // forgotten/deleted: do not recreate
        };
        f(&mut s);
        guard.insert(id.to_string(), s.clone());
        drop(guard);
        if let Some(ch) = self.subscriber.lock().unwrap().as_ref() {
            let _ = ch.send(s);
        }
        true
    }

    pub fn mark_starting(&self, id: &str) -> AppResult<()> {
        if self.is_running(id) {
            return Err(AppError::Validation("the tunnel is already running".into()));
        }
        self.set(TunnelStatus { state: TunnelState::Starting, ..TunnelStatus::stopped(id) });
        Ok(())
    }

    pub fn mark_error(&self, id: &str, e: &AppError) {
        self.set(TunnelStatus { state: TunnelState::Error, error: Some(e.to_string()), ..TunnelStatus::stopped(id) });
    }

    /// Stops a tunnel at the user's request: flags it intentional (so the
    /// supervisor never reconnects), wakes the supervisor to tear the SSH
    /// connection down, and records the Stopped state. The intentional flag is
    /// set and the Stopped status is written under the status lock so a racing
    /// supervisor transition cannot resurrect the tunnel.
    pub fn stop(&self, id: &str) {
        // Take the running entry out first (brief running lock, released before
        // the status lock is taken — keeps lock ordering free of nesting).
        let r = self.running.lock().unwrap().remove(id);
        let mut guard = self.status.lock().unwrap();
        if let Some(r) = &r {
            r.intentional.store(true, Ordering::SeqCst);
            r.active.store(0, Ordering::Relaxed);
            r.stop.notify_one();
        }
        guard.insert(id.to_string(), TunnelStatus::stopped(id));
        let s = guard.get(id).cloned();
        drop(guard);
        if let (Some(s), Some(ch)) = (s, self.subscriber.lock().unwrap().as_ref()) {
            let _ = ch.send(s);
        }
    }

    pub fn stop_all(&self) {
        let ids: Vec<String> = self.running.lock().unwrap().keys().cloned().collect();
        for id in ids {
            self.stop(&id);
        }
    }

    pub fn forget(&self, id: &str) {
        self.stop(id);
        self.status.lock().unwrap().remove(id);
    }

    /// Binds the local listener before connecting, so port conflicts are
    /// reported immediately and clearly.
    pub async fn bind_local(t: &Tunnel) -> AppResult<TcpListener> {
        let addr = format!("{}:{}", t.bind_address.trim_start_matches('[').trim_end_matches(']'), t.bind_port);
        TcpListener::bind(&addr).await.map_err(|e| match e.kind() {
            std::io::ErrorKind::AddrInUse => {
                AppError::Conflict(format!("port {} is already in use on {}", t.bind_port, t.bind_address))
            }
            std::io::ErrorKind::PermissionDenied => AppError::Validation(format!(
                "permission denied binding port {} (ports below 1024 need administrator rights)",
                t.bind_port
            )),
            _ => AppError::Io(e),
        })
    }

    /// Starts a tunnel on an authenticated connection. The first attempt is armed
    /// synchronously so set-up errors (port refused, remote forward rejected)
    /// reach the caller; a supervisor task then watches the connection and, when
    /// `reconnect` is supplied, self-heals unexpected drops.
    pub async fn start(
        &self,
        t: Tunnel,
        listener: Option<TcpListener>,
        handle: SshHandle,
        jumps: Vec<SshHandle>,
        forwards: ForwardMap,
        reconnect: Option<ReconnectCtx>,
    ) -> AppResult<()> {
        let active = Arc::new(AtomicU64::new(0));
        let total = Arc::new(AtomicU64::new(0));
        let intentional = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(Notify::new());
        let handle = Arc::new(handle);
        let listener = listener.map(Arc::new);

        // Arm the first attempt synchronously; on failure tear down and report.
        let (bound_port, cancel) =
            match self.arm(&t, handle.clone(), listener.clone(), &forwards, &active, &total).await {
                Ok(x) => x,
                Err(e) => {
                    teardown(&t, &handle, jumps, None).await;
                    return Err(e);
                }
            };

        self.running.lock().unwrap().insert(
            t.id.clone(),
            Running {
                intentional: intentional.clone(),
                stop: stop.clone(),
                active: active.clone(),
                total: total.clone(),
            },
        );
        self.set(TunnelStatus {
            state: TunnelState::Running,
            started_at: Some(chrono::Utc::now().to_rfc3339()),
            bound_port,
            ..TunnelStatus::stopped(&t.id)
        });

        let me = self.clone();
        let armed = Armed { handle, jumps, bound_port, cancel };
        tokio::spawn(async move {
            me.supervise(t, listener, forwards, reconnect, active, total, intentional, stop, armed).await;
        });
        Ok(())
    }

    /// Arms one tunnel attempt on a connected handle: requests the server-side
    /// listener (remote) or spawns the local accept loop (local/dynamic). Returns
    /// the bound port and a canceller that stops this attempt's accept loop.
    async fn arm(
        &self,
        t: &Tunnel,
        handle: Arc<SshHandle>,
        listener: Option<Arc<TcpListener>>,
        forwards: &ForwardMap,
        active: &Arc<AtomicU64>,
        total: &Arc<AtomicU64>,
    ) -> AppResult<(Option<u16>, watch::Sender<bool>)> {
        let (cancel_tx, cancel_rx) = watch::channel(false);
        match t.kind {
            TunnelKind::Remote => {
                let target_host = t.target_host.clone().unwrap_or_default();
                let target_port = t.target_port.unwrap_or(0);
                let port = handle
                    .tcpip_forward(t.bind_address.clone(), t.bind_port as u32)
                    .await
                    .map_err(|e| AppError::Ssh(format!("the server refused the remote forward: {e}")))?;
                let actual = if port == 0 { t.bind_port as u32 } else { port };
                forwards.lock().unwrap().insert((t.bind_address.clone(), actual), (target_host, target_port));
                Ok((Some(actual as u16), cancel_tx))
            }
            TunnelKind::Local | TunnelKind::Dynamic => {
                let listener = listener.ok_or_else(|| AppError::Other("listener missing".into()))?;
                let h = handle.clone();
                let (a, tt) = (active.clone(), total.clone());
                let kind = t.kind;
                let target = (t.target_host.clone().unwrap_or_default(), t.target_port.unwrap_or(0));
                let mut stop = cancel_rx;
                tokio::spawn(async move {
                    loop {
                        tokio::select! {
                            _ = stop.changed() => break,
                            acc = listener.accept() => {
                                let Ok((sock, peer)) = acc else { continue };
                                let h = h.clone();
                                let a = a.clone();
                                tt.fetch_add(1, Ordering::Relaxed);
                                let target = target.clone();
                                let mut stop = stop.clone();
                                tokio::spawn(async move {
                                    a.fetch_add(1, Ordering::Relaxed);
                                    tokio::select! {
                                        _ = stop.changed() => {}
                                        _ = async {
                                            let _ = match kind {
                                                TunnelKind::Dynamic => socks5(sock, peer, &h).await,
                                                _ => forward(sock, peer, &h, &target.0, target.1).await,
                                            };
                                        } => {}
                                    }
                                    a.fetch_sub(1, Ordering::Relaxed);
                                });
                            }
                        }
                    }
                });
                Ok((Some(t.bind_port), cancel_tx))
            }
        }
    }

    /// Health-watch → reconnect loop for one tracked tunnel. Owns the live attempt
    /// across reconnects and always leaves a terminal state behind.
    #[allow(clippy::too_many_arguments)]
    async fn supervise(
        &self,
        t: Tunnel,
        listener: Option<Arc<TcpListener>>,
        forwards: ForwardMap,
        reconnect: Option<ReconnectCtx>,
        active: Arc<AtomicU64>,
        total: Arc<AtomicU64>,
        intentional: Arc<AtomicBool>,
        stop: Arc<Notify>,
        mut armed: Armed,
    ) {
        let id = t.id.clone();
        loop {
            // Watch the live connection: wake on a user stop or on an unexpected
            // drop (polled, like the mount supervisor).
            let dropped = loop {
                tokio::select! {
                    _ = stop.notified() => break false,
                    _ = tokio::time::sleep(Duration::from_secs(2)) => {
                        if intentional.load(Ordering::SeqCst) {
                            break false;
                        }
                        if armed.handle.is_closed() {
                            break true;
                        }
                    }
                }
            };

            // Tear down this attempt (accept loop + SSH + any remote forward).
            let _ = armed.cancel.send(true);
            active.store(0, Ordering::Relaxed);
            teardown(&t, &armed.handle, std::mem::take(&mut armed.jumps), armed.bound_port).await;

            if !dropped {
                // User stop: `stop` already recorded Stopped and removed the entry.
                return;
            }

            // Unexpected drop. Without a reconnect context, report the error and
            // stop (the pre-self-healing behaviour).
            let Some(ctx) = reconnect.as_ref() else {
                self.running.lock().unwrap().remove(&id);
                self.try_update(&id, &intentional, |s| {
                    s.state = TunnelState::Error;
                    s.error = Some("the SSH connection was closed".into());
                    s.active_connections = 0;
                    s.bound_port = None;
                });
                return;
            };

            match self.reconnect(&t, ctx, &listener, &forwards, &active, &total, &intentional, &stop).await {
                Reconnected::Armed(next) => {
                    let bp = next.bound_port;
                    armed = next;
                    // A healthy reconnect clears the reconnecting banner.
                    if !self.try_update(&id, &intentional, |s| {
                        s.state = TunnelState::Running;
                        s.error = None;
                        s.bound_port = bp;
                    }) {
                        // Raced with a user stop: tear the fresh attempt down.
                        let _ = armed.cancel.send(true);
                        teardown(&t, &armed.handle, std::mem::take(&mut armed.jumps), armed.bound_port).await;
                        return;
                    }
                    // Loop back to the health-watch on the new connection.
                }
                Reconnected::Stopped => return,
                Reconnected::Failed(msg) => {
                    self.running.lock().unwrap().remove(&id);
                    self.try_update(&id, &intentional, |s| {
                        s.state = TunnelState::Error;
                        s.error = Some(msg);
                        s.active_connections = 0;
                        s.bound_port = None;
                    });
                    return;
                }
            }
        }
    }

    /// Bounded exponential-backoff reconnect through the original connect path.
    /// Surfaces the `Reconnecting` state on each attempt; interruptible by a user
    /// stop at every await.
    #[allow(clippy::too_many_arguments)]
    async fn reconnect(
        &self,
        t: &Tunnel,
        ctx: &ReconnectCtx,
        listener: &Option<Arc<TcpListener>>,
        forwards: &ForwardMap,
        active: &Arc<AtomicU64>,
        total: &Arc<AtomicU64>,
        intentional: &Arc<AtomicBool>,
        stop: &Arc<Notify>,
    ) -> Reconnected {
        let id = t.id.clone();
        let mut attempt: u32 = 0;
        let mut last_err = String::from("the SSH connection was closed");
        loop {
            if intentional.load(Ordering::SeqCst) {
                return Reconnected::Stopped;
            }
            // The tunnel was up before this drop, so `ever_ready` is always true
            // here; the pure predicate still gates on the budget.
            if !should_reconnect(false, true, attempt, MAX_RECONNECTS) {
                return Reconnected::Failed(format!("reconnection failed after {MAX_RECONNECTS} attempts: {last_err}"));
            }
            attempt += 1;
            if !self.try_update(&id, intentional, |s| {
                s.state = TunnelState::Reconnecting;
                s.active_connections = 0;
                s.error = Some(format!("reconnecting (attempt {attempt}/{MAX_RECONNECTS})"));
            }) {
                return Reconnected::Stopped;
            }

            // Back off (interruptible).
            let delay = reconnect_backoff(attempt - 1);
            tokio::select! {
                _ = tokio::time::sleep(delay) => {}
                _ = stop.notified() => {}
            }
            if intentional.load(Ordering::SeqCst) {
                return Reconnected::Stopped;
            }

            // Rebuild the connection through the same (multi-hop) path.
            let connect =
                ssh::connect_chain_with_forwards(&ctx.db, ctx.target.clone(), ctx.jumps.clone(), forwards.clone());
            let res = tokio::select! {
                r = connect => r,
                _ = stop.notified() => return Reconnected::Stopped,
            };
            if intentional.load(Ordering::SeqCst) {
                if let Ok((h, j)) = res {
                    teardown(t, &Arc::new(h), j, None).await;
                }
                return Reconnected::Stopped;
            }
            let (handle, jumps) = match res {
                Ok(x) => x,
                Err(e) => {
                    last_err = e.to_string();
                    continue;
                }
            };
            let handle = Arc::new(handle);
            match self.arm(t, handle.clone(), listener.clone(), forwards, active, total).await {
                Ok((bound_port, cancel)) => {
                    return Reconnected::Armed(Armed { handle, jumps, bound_port, cancel });
                }
                Err(e) => {
                    last_err = e.to_string();
                    teardown(t, &handle, jumps, None).await;
                    continue;
                }
            }
        }
    }
}

/// Tears down one tunnel attempt: cancels any server-side remote forward, then
/// disconnects the target and every jump handle (outermost last).
async fn teardown(t: &Tunnel, handle: &SshHandle, jumps: Vec<SshHandle>, bound_port: Option<u16>) {
    if t.kind == TunnelKind::Remote {
        if let Some(p) = bound_port {
            let _ = handle.cancel_tcpip_forward(t.bind_address.clone(), p as u32).await;
        }
    }
    let _ = handle.disconnect(russh::Disconnect::ByApplication, "", "en").await;
    for j in jumps.into_iter().rev() {
        let _ = j.disconnect(russh::Disconnect::ByApplication, "", "en").await;
    }
}

pub(crate) async fn forward(
    mut sock: TcpStream,
    peer: SocketAddr,
    h: &SshHandle,
    host: &str,
    port: u16,
) -> AppResult<()> {
    let ch = h
        .channel_open_direct_tcpip(host.to_string(), port as u32, peer.ip().to_string(), peer.port() as u32)
        .await
        .map_err(|e| AppError::Ssh(e.to_string()))?;
    let mut stream = ch.into_stream();
    let _ = tokio::io::copy_bidirectional(&mut sock, &mut stream).await;
    Ok(())
}

/// Minimal SOCKS5 server (RFC 1928): no authentication, CONNECT only.
async fn socks5(mut sock: TcpStream, peer: SocketAddr, h: &SshHandle) -> AppResult<()> {
    let mut head = [0u8; 2];
    sock.read_exact(&mut head).await?;
    if head[0] != 5 {
        return Err(AppError::Validation("not a SOCKS5 client".into()));
    }
    let mut methods = vec![0u8; head[1] as usize];
    sock.read_exact(&mut methods).await?;
    if !methods.contains(&0) {
        sock.write_all(&[5, 0xff]).await?;
        return Ok(());
    }
    sock.write_all(&[5, 0]).await?;
    let mut req = [0u8; 4];
    sock.read_exact(&mut req).await?;
    if req[1] != 1 {
        // Only CONNECT is supported.
        sock.write_all(&[5, 7, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
        return Ok(());
    }
    let host = match req[3] {
        1 => {
            let mut a = [0u8; 4];
            sock.read_exact(&mut a).await?;
            std::net::Ipv4Addr::from(a).to_string()
        }
        3 => {
            let mut len = [0u8; 1];
            sock.read_exact(&mut len).await?;
            let mut name = vec![0u8; len[0] as usize];
            sock.read_exact(&mut name).await?;
            String::from_utf8_lossy(&name).into_owned()
        }
        4 => {
            let mut a = [0u8; 16];
            sock.read_exact(&mut a).await?;
            std::net::Ipv6Addr::from(a).to_string()
        }
        _ => {
            sock.write_all(&[5, 8, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
            return Ok(());
        }
    };
    let mut p = [0u8; 2];
    sock.read_exact(&mut p).await?;
    let port = u16::from_be_bytes(p);
    match h.channel_open_direct_tcpip(host, port as u32, peer.ip().to_string(), peer.port() as u32).await {
        Ok(ch) => {
            sock.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
            let mut stream = ch.into_stream();
            let _ = tokio::io::copy_bidirectional(&mut sock, &mut stream).await;
        }
        Err(_) => {
            // Host unreachable.
            sock.write_all(&[5, 4, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_schedule_is_capped_exponential() {
        assert_eq!(reconnect_backoff(0), Duration::from_secs(1));
        assert_eq!(reconnect_backoff(1), Duration::from_secs(2));
        assert_eq!(reconnect_backoff(2), Duration::from_secs(4));
        assert_eq!(reconnect_backoff(3), Duration::from_secs(8));
        assert_eq!(reconnect_backoff(4), Duration::from_secs(16));
        // Capped thereafter (never grows unbounded).
        assert_eq!(reconnect_backoff(5), Duration::from_secs(16));
        assert_eq!(reconnect_backoff(100), Duration::from_secs(16));
    }

    #[test]
    fn reconnect_decision_respects_intent_readiness_and_budget() {
        // A user-initiated stop never retries, whatever else is true.
        assert!(!should_reconnect(true, true, 0, 5));
        assert!(!should_reconnect(true, true, 1, 5));
        // A tunnel that never came up (start-time failure) is not retried.
        assert!(!should_reconnect(false, false, 0, 5));
        // A healthy tunnel that dropped is retried within budget...
        assert!(should_reconnect(false, true, 0, 5));
        assert!(should_reconnect(false, true, 4, 5));
        // ...but never beyond it.
        assert!(!should_reconnect(false, true, 5, 5));
        assert!(!should_reconnect(false, true, 6, 5));
    }
}
