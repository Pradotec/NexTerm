//! SSH tunnels: local forwarding, remote forwarding and dynamic SOCKS5.
//!
//! Each running tunnel owns its SSH connection. Listeners bind to the
//! configured address only (127.0.0.1 by default).

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::ipc::Channel;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

use crate::error::{AppError, AppResult};
use crate::models::{Tunnel, TunnelKind};
use crate::ssh::{ForwardMap, SshHandle};

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TunnelState {
    Stopped,
    Starting,
    Running,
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

struct Running {
    stop: watch::Sender<bool>,
    active: Arc<AtomicU64>,
    total: Arc<AtomicU64>,
}

#[derive(Clone, Default)]
pub struct TunnelManager {
    running: Arc<Mutex<HashMap<String, Running>>>,
    status: Arc<Mutex<HashMap<String, TunnelStatus>>>,
    subscriber: Arc<Mutex<Option<Channel<TunnelStatus>>>>,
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

    fn update(&self, id: &str, f: impl FnOnce(&mut TunnelStatus)) {
        let mut s = self.status.lock().unwrap().get(id).cloned().unwrap_or_else(|| TunnelStatus::stopped(id));
        if let Some(r) = self.running.lock().unwrap().get(id) {
            s.active_connections = r.active.load(Ordering::Relaxed);
            s.total_connections = r.total.load(Ordering::Relaxed);
        }
        f(&mut s);
        self.set(s);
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

    pub fn stop(&self, id: &str) {
        if let Some(r) = self.running.lock().unwrap().remove(id) {
            let _ = r.stop.send(true);
        }
        self.set(TunnelStatus::stopped(id));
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

    /// Starts a tunnel on an authenticated connection.
    pub async fn start(
        &self,
        t: Tunnel,
        listener: Option<TcpListener>,
        handle: SshHandle,
        jumps: Vec<SshHandle>,
        forwards: ForwardMap,
    ) -> AppResult<()> {
        let (stop_tx, mut stop_rx) = watch::channel(false);
        let active = Arc::new(AtomicU64::new(0));
        let total = Arc::new(AtomicU64::new(0));
        let handle = Arc::new(handle);
        let mut bound_port = Some(t.bind_port);

        match t.kind {
            TunnelKind::Remote => {
                let target_host = t.target_host.clone().unwrap_or_default();
                let target_port = t.target_port.unwrap_or(0);
                let port = handle
                    .tcpip_forward(t.bind_address.clone(), t.bind_port as u32)
                    .await
                    .map_err(|e| AppError::Ssh(format!("the server refused the remote forward: {e}")))?;
                let actual = if port == 0 { t.bind_port as u32 } else { port };
                bound_port = Some(actual as u16);
                forwards.lock().unwrap().insert((t.bind_address.clone(), actual), (target_host, target_port));
            }
            TunnelKind::Local | TunnelKind::Dynamic => {
                let listener = listener.ok_or_else(|| AppError::Other("listener missing".into()))?;
                let h = handle.clone();
                let (a, tt) = (active.clone(), total.clone());
                let mut stop = stop_rx.clone();
                let kind = t.kind;
                let target = (t.target_host.clone().unwrap_or_default(), t.target_port.unwrap_or(0));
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
            }
        }

        self.running.lock().unwrap().insert(t.id.clone(), Running { stop: stop_tx, active, total });
        self.set(TunnelStatus {
            state: TunnelState::Running,
            started_at: Some(chrono::Utc::now().to_rfc3339()),
            bound_port,
            ..TunnelStatus::stopped(&t.id)
        });

        // Watch the SSH connection: stop on request, report if it drops.
        let me = self.clone();
        let id = t.id.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = stop_rx.changed() => break,
                    _ = tokio::time::sleep(std::time::Duration::from_secs(2)) => {
                        if handle.is_closed() {
                            me.running.lock().unwrap().remove(&id);
                            me.update(&id, |s| {
                                s.state = TunnelState::Error;
                                s.error = Some("the SSH connection was closed".into());
                                s.active_connections = 0;
                            });
                            break;
                        }
                    }
                }
            }
            if t.kind == TunnelKind::Remote {
                if let Some(p) = bound_port {
                    let _ = handle.cancel_tcpip_forward(t.bind_address.clone(), p as u32).await;
                }
            }
            let _ = handle.disconnect(russh::Disconnect::ByApplication, "", "en").await;
            for j in jumps.into_iter().rev() {
                let _ = j.disconnect(russh::Disconnect::ByApplication, "", "en").await;
            }
        });
        Ok(())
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
