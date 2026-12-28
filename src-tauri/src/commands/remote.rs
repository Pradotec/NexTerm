//! Remote desktop commands: embedded VNC viewer and native RDP client launcher.

use std::time::Duration;

use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;
use tokio::net::{TcpListener, TcpStream};

use crate::commands::terminal::{connect_jump_chain, OneTimeSecret};
use crate::error::{AppError, AppResult};
use crate::models::{new_id, Protocol, Session};
use crate::rdp::embedded::{EmbedParams, RdpEmbedded, RdpInput, RdpViewEvent};
use crate::rdp::{self, ClientKind, RdpClient, RdpEvent, RdpParams};
use crate::ssh::SshHandle;
use crate::state::AppState;
use crate::vnc::{Stream, VncConnection, VncEvent, VncInput};

async fn password_for(state: &AppState, s: &Session, secret: Option<&OneTimeSecret>) -> AppResult<Option<String>> {
    if let Some(p) = secret.and_then(|s| s.password.clone()).filter(|p| !p.is_empty()) {
        return Ok(Some(p));
    }
    match &s.credential_id {
        Some(cid) => state.db.resolve_secret(cid, state.vault.as_ref()).await,
        None => Ok(None),
    }
}

/// Opens the ProxyJump chain of `s`, if it has one. Returns the handle of the
/// last hop (where the direct-tcpip channel to the desktop is opened) and all
/// hop handles to keep alive for the tunnel's lifetime.
async fn bastion(state: &AppState, s: &Session) -> AppResult<Option<(SshHandle, Vec<SshHandle>)>> {
    connect_jump_chain(&state.db, state.vault.as_ref(), s).await
}

// ------------------------------------------------------------------ VNC ---

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VncInfo {
    pub id: String,
    pub width: u16,
    pub height: u16,
    pub name: String,
    pub via_bastion: bool,
}

#[tauri::command]
pub async fn vnc_connect(
    state: State<'_, AppState>,
    session_id: String,
    secret: Option<OneTimeSecret>,
    on_event: Channel<VncEvent>,
    on_frame: Channel<InvokeResponseBody>,
) -> AppResult<VncInfo> {
    let s = state.db.get_session(&session_id).await?;
    if s.protocol != Protocol::Vnc {
        return Err(AppError::Validation(format!("'{}' is not a VNC session", s.name)));
    }
    let port = s.port.unwrap_or(5900);
    let timeout = Duration::from_secs(s.options.connect_timeout_secs.unwrap_or(15) as u64);
    let _ = state.db.record_connection_event(&s, "attempt", None).await;
    let result = async {
        let password = password_for(&state, &s, secret.as_ref()).await?;
        let jump = bastion(&state, &s).await?;
        let (stream, keepalive): (Box<dyn Stream>, Option<Box<dyn std::any::Any + Send + Sync>>) = match jump {
            Some((h, keep)) => {
                let ch = h
                    .channel_open_direct_tcpip(s.host.clone(), port as u32, "127.0.0.1".to_string(), 0)
                    .await
                    .map_err(|e| AppError::Ssh(format!("the bastion could not reach {}:{port}: {e}", s.host)))?;
                let mut hold = keep;
                hold.push(h);
                (Box::new(ch.into_stream()), Some(Box::new(hold)))
            }
            None => {
                let sock = tokio::time::timeout(timeout, TcpStream::connect((s.host.as_str(), port)))
                    .await
                    .map_err(|_| AppError::RemoteDesktop(format!("connection to {}:{port} timed out", s.host)))?
                    .map_err(|e| AppError::RemoteDesktop(format!("cannot connect to {}:{port}: {e}", s.host)))?;
                let _ = sock.set_nodelay(true);
                (Box::new(sock), None)
            }
        };
        let via_bastion = keepalive.is_some();
        let id = new_id();
        let db = state.db.clone();
        let session = s.clone();
        let manager = state.vnc.clone();
        let close_id = id.clone();
        let (info, conn) = tokio::time::timeout(
            timeout,
            VncConnection::start(
                stream,
                password.as_deref(),
                move |batch| {
                    let _ = on_frame.send(InvokeResponseBody::Raw(batch));
                },
                move |ev| {
                    if let VncEvent::Closed { reason } = &ev {
                        manager.remove(&close_id);
                        let db = db.clone();
                        let session = session.clone();
                        let reason = reason.clone();
                        tokio::spawn(async move {
                            let event = if reason.is_some() { "error" } else { "disconnected" };
                            let _ = db.record_connection_event(&session, event, reason.as_deref()).await;
                        });
                    }
                    let _ = on_event.send(ev);
                },
                keepalive,
            ),
        )
        .await
        .map_err(|_| AppError::RemoteDesktop("the VNC handshake timed out".into()))??;
        state.vnc.insert(id.clone(), conn);
        Ok(VncInfo { id, width: info.width, height: info.height, name: info.name, via_bastion })
    }
    .await;
    match &result {
        Ok(_) => {
            let _ = state.db.record_connection_event(&s, "connected", None).await;
            let _ = state.db.mark_session_connected(&s.id).await;
        }
        Err(AppError::AuthRequired(_)) => {}
        Err(e) => {
            let _ = state.db.record_connection_event(&s, "error", Some(&e.to_string())).await;
        }
    }
    result
}

#[tauri::command]
pub fn vnc_input(state: State<'_, AppState>, id: String, input: VncInput) -> AppResult<()> {
    if let VncInput::Clipboard { text } = &input {
        if text.len() > 1 << 20 {
            return Err(AppError::Validation("clipboard text is too large".into()));
        }
    }
    state.vnc.get(&id)?.send(input)
}

#[tauri::command]
pub fn vnc_disconnect(state: State<'_, AppState>, id: String) {
    state.vnc.remove(&id);
}

// --------------------------------------------------------- embedded RDP ---

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RdpViewInfo {
    pub id: String,
    pub width: u16,
    pub height: u16,
    pub via_bastion: bool,
}

/// Opens an RDP session drawn in the tab (IronRDP).
#[tauri::command]
pub async fn rdp_view_connect(
    state: State<'_, AppState>,
    session_id: String,
    width: u16,
    height: u16,
    secret: Option<OneTimeSecret>,
    on_event: Channel<RdpViewEvent>,
    on_frame: Channel<InvokeResponseBody>,
) -> AppResult<RdpViewInfo> {
    let s = state.db.get_session(&session_id).await?;
    if s.protocol != Protocol::Rdp {
        return Err(AppError::Validation(format!("'{}' is not an RDP session", s.name)));
    }
    let username = s.username.clone().filter(|u| !u.trim().is_empty()).ok_or_else(|| {
        AppError::Validation(format!("'{}' has no user name: set one in the session to connect", s.name))
    })?;
    let Some(password) = password_for(&state, &s, secret.as_ref()).await? else {
        return Err(AppError::AuthRequired(format!("Password for {username} on {}", s.host)));
    };
    // Even sizes in a sane range (some servers reject odd widths).
    let (width, height) = ((width.clamp(640, 4096) / 2) * 2, (height.clamp(480, 4096) / 2) * 2);
    let (width, height) = match s.options.resolution.as_deref().and_then(parse_resolution) {
        Some(fixed) => fixed,
        None => (width, height),
    };
    let port = s.port.unwrap_or(3389);
    let timeout = Duration::from_secs(s.options.connect_timeout_secs.unwrap_or(15) as u64);
    let _ = state.db.record_connection_event(&s, "attempt", None).await;
    let result = async {
        let jump = bastion(&state, &s).await?;
        let (stream, client_addr, keepalive): (
            Box<dyn Stream>,
            std::net::SocketAddr,
            Option<Box<dyn std::any::Any + Send + Sync>>,
        ) = match jump {
            Some((h, keep)) => {
                let ch = h
                    .channel_open_direct_tcpip(s.host.clone(), port as u32, "127.0.0.1".to_string(), 0)
                    .await
                    .map_err(|e| AppError::Ssh(format!("the bastion could not reach {}:{port}: {e}", s.host)))?;
                let mut hold = keep;
                hold.push(h);
                (Box::new(ch.into_stream()), ([127, 0, 0, 1], 0).into(), Some(Box::new(hold)))
            }
            None => {
                let host = s.host.trim_start_matches('[').trim_end_matches(']').to_string();
                let sock = tokio::time::timeout(timeout, TcpStream::connect((host.as_str(), port)))
                    .await
                    .map_err(|_| AppError::RemoteDesktop(format!("connection to {}:{port} timed out", s.host)))?
                    .map_err(|e| AppError::RemoteDesktop(format!("cannot connect to {}:{port}: {e}", s.host)))?;
                let _ = sock.set_nodelay(true);
                let local = sock.local_addr()?;
                (Box::new(sock), local, None)
            }
        };
        let via_bastion = keepalive.is_some();
        let id = new_id();
        let db = state.db.clone();
        let session = s.clone();
        let manager = state.rdp_view.clone();
        let close_id = id.clone();
        let params = EmbedParams {
            host: s.host.clone(),
            port,
            username: username.clone(),
            password,
            domain: s.options.domain.clone().filter(|d| !d.is_empty()),
            width,
            height,
            clipboard: true,
        };
        let (size, conn) = tokio::time::timeout(
            timeout + Duration::from_secs(15),
            RdpEmbedded::start(
                &state.db,
                stream,
                client_addr,
                params,
                move |batch| {
                    let _ = on_frame.send(InvokeResponseBody::Raw(batch));
                },
                move |ev| {
                    let RdpViewEvent::Closed { reason } = &ev else {
                        let _ = on_event.send(ev);
                        return;
                    };
                    manager.remove(&close_id);
                    let db = db.clone();
                    let session = session.clone();
                    let reason = reason.clone();
                    tokio::spawn(async move {
                        let event = if reason.is_some() { "error" } else { "disconnected" };
                        let _ = db.record_connection_event(&session, event, reason.as_deref()).await;
                    });
                    let _ = on_event.send(ev);
                },
                keepalive,
            ),
        )
        .await
        .map_err(|_| AppError::RemoteDesktop("the RDP connection timed out".into()))??;
        state.rdp_view.insert(id.clone(), conn);
        Ok(RdpViewInfo { id, width: size.width, height: size.height, via_bastion })
    }
    .await;
    match &result {
        Ok(_) => {
            let _ = state.db.record_connection_event(&s, "connected", None).await;
            let _ = state.db.mark_session_connected(&s.id).await;
        }
        Err(AppError::AuthRequired(_)) | Err(AppError::HostKeyUnknown(_)) => {}
        Err(e) => {
            let _ = state.db.record_connection_event(&s, "error", Some(&e.to_string())).await;
        }
    }
    result
}

/// "1920x1080" → (1920, 1080); anything else (dynamic, fullscreen) → None.
fn parse_resolution(r: &str) -> Option<(u16, u16)> {
    let (w, h) = r.split_once(['x', 'X', '×'])?;
    let (w, h): (u16, u16) = (w.trim().parse().ok()?, h.trim().parse().ok()?);
    ((640..=8192).contains(&w) && (480..=8192).contains(&h)).then_some((w, h))
}

#[tauri::command]
pub fn rdp_view_input(state: State<'_, AppState>, id: String, input: RdpInput) -> AppResult<()> {
    match &input {
        RdpInput::Text { text } if text.len() > 64 * 1024 => {
            return Err(AppError::Validation("text is too large".into()));
        }
        RdpInput::Clipboard { text } if text.chars().count() > crate::rdp::embedded::MAX_CLIPBOARD => {
            return Err(AppError::Validation("clipboard text is too large".into()));
        }
        _ => {}
    }
    state.rdp_view.get(&id)?.send(input)
}

#[tauri::command]
pub fn rdp_view_disconnect(state: State<'_, AppState>, id: String) {
    state.rdp_view.remove(&id);
}

// ------------------------------------------------------------------ RDP ---

#[tauri::command]
pub fn rdp_client_info() -> Option<RdpClient> {
    rdp::find_client()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RdpLaunch {
    pub id: String,
    pub client: RdpClient,
    /// Local port of the SSH tunnel when the session goes through a bastion.
    pub tunnel_port: Option<u16>,
    pub password_sent: bool,
}

#[tauri::command]
pub async fn rdp_launch(
    state: State<'_, AppState>,
    session_id: String,
    secret: Option<OneTimeSecret>,
    on_event: Channel<RdpEvent>,
) -> AppResult<RdpLaunch> {
    let s = state.db.get_session(&session_id).await?;
    if s.protocol != Protocol::Rdp {
        return Err(AppError::Validation(format!("'{}' is not an RDP session", s.name)));
    }
    let client = rdp::find_client().ok_or_else(|| {
        AppError::RemoteDesktop(
            "no RDP client found. Install FreeRDP (sdl-freerdp3 or xfreerdp) or use Windows' Remote Desktop Connection"
                .into(),
        )
    })?;
    let mut params = RdpParams {
        host: s.host.clone(),
        port: s.port.unwrap_or(3389),
        username: s.username.clone(),
        domain: s.options.domain.clone(),
        resolution: s.options.resolution.clone(),
        clipboard: true,
        multimon: false,
    };
    params.validate()?;

    let freerdp = matches!(client.kind, ClientKind::FreeRdp2 | ClientKind::FreeRdp3);
    let password = if freerdp { password_for(&state, &s, secret.as_ref()).await? } else { None };
    if freerdp && password.is_none() && params.username.is_some() {
        return Err(AppError::AuthRequired(format!(
            "Password for {} on {}",
            params.username.clone().unwrap_or_default(),
            s.host
        )));
    }

    let _ = state.db.record_connection_event(&s, "attempt", None).await;
    // Through a bastion: a private local forward that lives as long as the client.
    let mut tunnel_task = None;
    let mut tunnel_port = None;
    if let Some((h, keep)) = bastion(&state, &s).await? {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
        let port = listener.local_addr()?.port();
        let (host, rport) = (params.host.clone(), params.port);
        let h = std::sync::Arc::new(h);
        tunnel_task = Some(tokio::spawn(async move {
            // Keep every earlier hop alive for as long as the forward runs.
            let _keep = keep;
            while let Ok((sock, peer)) = listener.accept().await {
                if !peer.ip().is_loopback() {
                    continue;
                }
                let h = h.clone();
                let host = host.clone();
                tokio::spawn(async move {
                    let _ = crate::tunnels::forward(sock, peer, &h, &host, rport).await;
                });
            }
        }));
        params.host = "127.0.0.1".into();
        params.port = port;
        tunnel_port = Some(port);
    }

    let id = new_id();
    let mut temp_file = None;
    let (program, args) = match client.kind {
        ClientKind::FreeRdp2 | ClientKind::FreeRdp3 => {
            (client.path.clone(), rdp::freerdp_args(client.kind, &params, password.is_some())?)
        }
        ClientKind::Mstsc | ClientKind::MacOpen => {
            let path = state.paths.edit_dir.join(format!("nexterm-{id}.rdp"));
            write_private(&path, rdp::rdp_file(&params)?.as_bytes())?;
            temp_file = Some(path.clone());
            let mut args = vec![path.to_string_lossy().into_owned()];
            if client.kind == ClientKind::MacOpen {
                args.insert(0, "-W".into());
            }
            (client.path.clone(), args)
        }
    };

    let db = state.db.clone();
    let session = s.clone();
    let password_sent = password.is_some();
    let launched = state.rdp.launch(
        id.clone(),
        &program,
        args,
        password,
        move |ev| {
            if let RdpEvent::Exited { message, .. } = &ev {
                let db = db.clone();
                let session = session.clone();
                let message = message.clone();
                tokio::spawn(async move {
                    let event = if message.is_some() { "error" } else { "disconnected" };
                    let _ = db.record_connection_event(&session, event, message.as_deref()).await;
                });
            }
            let _ = on_event.send(ev);
        },
        move || {
            if let Some(t) = tunnel_task {
                t.abort();
            }
            if let Some(f) = temp_file {
                let _ = std::fs::remove_file(f);
            }
        },
    );
    match launched {
        Ok(()) => {
            let _ = state.db.record_connection_event(&s, "connected", Some(&format!("launched {}", client.name))).await;
            let _ = state.db.mark_session_connected(&s.id).await;
            Ok(RdpLaunch { id, client, tunnel_port, password_sent })
        }
        Err(e) => {
            let _ = state.db.record_connection_event(&s, "error", Some(&e.to_string())).await;
            Err(e)
        }
    }
}

#[tauri::command]
pub fn rdp_stop(state: State<'_, AppState>, id: String) -> bool {
    state.rdp.stop(&id)
}

fn write_private(path: &std::path::Path, data: &[u8]) -> AppResult<()> {
    use std::io::Write;
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    let mut f = o.open(path)?;
    f.write_all(data)?;
    Ok(())
}

// ----------------------------------------------------------- monitoring ---

#[tauri::command]
pub async fn monitor_start(
    state: State<'_, AppState>,
    session_id: String,
    interval_secs: Option<u64>,
    secret: Option<OneTimeSecret>,
    on_event: Channel<crate::monitoring::MonitorEvent>,
) -> AppResult<String> {
    let s = state.db.get_session(&session_id).await?;
    if s.protocol != Protocol::Ssh {
        return Err(AppError::Validation("monitoring works with SSH sessions to Linux servers".into()));
    }
    let interval = crate::monitoring::clamp_interval(interval_secs.unwrap_or(15))?;
    let (handle, jump) = crate::commands::terminal::open_ssh(&state, &s, secret.as_ref()).await?;
    let id = new_id();
    let _ = state
        .db
        .log_activity(
            "monitoring",
            Some(&s.id),
            &format!("Monitoring started for '{}'", s.name),
            Some(&format!("every {} s", interval.as_secs())),
            "info",
        )
        .await;
    let db = state.db.clone();
    let session = s.clone();
    state.monitors.start(id.clone(), s.id.clone(), handle, jump, interval, move |ev| {
        if matches!(ev, crate::monitoring::MonitorEvent::Stopped) {
            let db = db.clone();
            let s = session.clone();
            tokio::spawn(async move {
                let _ = db
                    .log_activity(
                        "monitoring",
                        Some(&s.id),
                        &format!("Monitoring stopped for '{}'", s.name),
                        None,
                        "info",
                    )
                    .await;
            });
        }
        let _ = on_event.send(ev);
    });
    Ok(id)
}

/// Status bar under an SSH terminal: samples the server over the terminal's
/// own connection (no new login, nothing logged to history) until stopped or
/// the connection closes.
#[tauri::command]
pub async fn terminal_monitor_start(
    state: State<'_, AppState>,
    terminal_id: String,
    interval_secs: Option<u64>,
    on_event: Channel<crate::monitoring::MonitorEvent>,
) -> AppResult<String> {
    let (handle, session_id, _) = state.terminals.ssh_connection(&terminal_id)?;
    let secs = interval_secs
        .unwrap_or(3)
        .clamp(crate::monitoring::STATUS_MIN_INTERVAL, crate::monitoring::STATUS_MAX_INTERVAL);
    let id = new_id();
    state.monitors.start_shared(
        id.clone(),
        session_id.unwrap_or_default(),
        handle,
        std::time::Duration::from_secs(secs),
        move |ev| {
            let _ = on_event.send(ev);
        },
    );
    Ok(id)
}

#[tauri::command]
pub fn monitor_stop(state: State<'_, AppState>, id: String) -> bool {
    state.monitors.stop(&id)
}

#[tauri::command]
pub fn monitor_list(state: State<'_, AppState>) -> Vec<crate::monitoring::MonitorSummary> {
    state.monitors.summaries()
}
