use std::sync::Arc;
use std::time::Duration;

use serde::Deserialize;
use tauri::ipc::Channel;
use tauri::State;

use crate::database::Db;
use crate::error::{AppError, AppResult};
use crate::models::{new_id, AuthMethod, Protocol, Session};
use crate::security::secrets::SecretStore;
use crate::ssh::{self, ShellOptions, SshAuth, SshTarget};
use crate::state::AppState;
use crate::terminal::local::{spawn_local, LocalSpawn};
use crate::terminal::logging::{resolve_logging_mode, LoggingMode, SessionLogger};
use crate::terminal::shells::detect_shells;
use crate::terminal::{rlogin, serial, telnet};
use crate::terminal::{ConnectionStatus, OutputSink, TermInput, TerminalEvent, TerminalInfo, TerminalManager};

const MAX_COLS: u16 = 1000;
const MAX_ROWS: u16 = 500;

fn clamp_size(cols: u16, rows: u16) -> (u16, u16) {
    (cols.clamp(2, MAX_COLS), rows.clamp(1, MAX_ROWS))
}

/// Builds the output sink: forwards events to the frontend channel, tees output
/// to the session log file when logging is enabled, and on exit unregisters the
/// terminal and records history.
fn make_sink(
    channel: Channel<TerminalEvent>,
    terminals: TerminalManager,
    terminal_id: String,
    db: Db,
    session: Option<Session>,
    logger: Option<Arc<SessionLogger>>,
) -> OutputSink {
    Arc::new(move |ev: TerminalEvent| {
        match &ev {
            // Tee decoded output into the log file before forwarding it.
            TerminalEvent::Data { data } => {
                if let Some(log) = &logger {
                    log.write(data);
                }
            }
            TerminalEvent::Exit { code } => {
                terminals.unregister(&terminal_id);
                if let Some(s) = session.clone() {
                    let db = db.clone();
                    let msg = code.map(|c| format!("exit status {c}"));
                    tauri::async_runtime::spawn(async move {
                        let _ = db.record_connection_event(&s, "disconnected", msg.as_deref()).await;
                    });
                }
                // The logger (an Arc held only by this sink) is dropped when the
                // sink is, closing the file; nothing else needs to happen here.
            }
            TerminalEvent::Status { .. } => {}
        }
        let _ = channel.send(ev);
    })
}

/// Resolves the logging mode for a session (per-session override over the global
/// `terminal.logging` setting) and, when enabled, opens its log file. Failures
/// to open the file are logged and treated as "no logging" so a connection is
/// never blocked by a logging problem.
async fn session_logger(state: &AppState, session: Option<&Session>) -> Option<Arc<SessionLogger>> {
    let session = session?;
    let global = state
        .db
        .get_settings()
        .await
        .ok()
        .and_then(|s| s.get("terminal.logging").and_then(|v| v.as_str().map(str::to_owned)));
    let mode = resolve_logging_mode(session.options.logging.as_deref(), global.as_deref());
    if mode == LoggingMode::Off {
        return None;
    }
    let dir = state.paths.data_dir.join("logs");
    match SessionLogger::create(&dir, &session.name, mode) {
        Ok(logger) => {
            tracing::info!(session = %session.name, path = %logger.path().display(), "session logging enabled");
            Some(Arc::new(logger))
        }
        Err(e) => {
            tracing::warn!(session = %session.name, error = %e, "could not open session log file");
            None
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenLocalRequest {
    /// A saved local session, or none for an ad-hoc terminal.
    pub session_id: Option<String>,
    /// A shell id from `list_shells` (ignored when the session defines one).
    pub shell_id: Option<String>,
    pub cols: u16,
    pub rows: u16,
}

#[tauri::command]
pub async fn open_local_terminal(
    state: State<'_, AppState>,
    request: OpenLocalRequest,
    on_event: Channel<TerminalEvent>,
) -> AppResult<TerminalInfo> {
    let (cols, rows) = clamp_size(request.cols, request.rows);
    let session = match &request.session_id {
        Some(id) => Some(state.db.get_session(id).await?),
        None => None,
    };
    if let Some(s) = &session {
        if s.protocol != Protocol::Local {
            return Err(AppError::Validation("session is not a local terminal".into()));
        }
    }
    let shells = tauri::async_runtime::spawn_blocking(detect_shells).await.unwrap_or_default();
    let (program, args, title) = match session.as_ref().and_then(|s| s.options.shell.clone()) {
        Some(program) => {
            // A shell configured on the session: either a detected shell id or an explicit program path.
            if let Some(sh) = shells.iter().find(|sh| sh.id == program) {
                (sh.program.clone(), sh.args.clone(), sh.name.clone())
            } else {
                let p = std::path::Path::new(&program);
                if !(p.is_absolute() && p.exists()) && which::which(&program).is_err() {
                    return Err(AppError::Validation(format!("shell '{program}' was not found")));
                }
                (program.clone(), session.as_ref().unwrap().options.shell_args.clone(), program.clone())
            }
        }
        None => {
            let sh = match &request.shell_id {
                Some(id) => shells.iter().find(|s| &s.id == id),
                None => shells.iter().find(|s| s.is_default),
            }
            .or(shells.first())
            .ok_or_else(|| AppError::Terminal("no local shell was found on this system".into()))?;
            (sh.program.clone(), sh.args.clone(), sh.name.clone())
        }
    };
    let title = session.as_ref().map(|s| s.name.clone()).unwrap_or(title);
    let env = session
        .as_ref()
        .map(|s| s.options.env.iter().map(|e| (e.name.clone(), e.value.clone())).collect())
        .unwrap_or_default();
    let cwd = session.as_ref().and_then(|s| s.options.working_directory.clone());

    let id = new_id();
    let info = TerminalInfo { id: id.clone(), kind: "local".into(), session_id: request.session_id.clone(), title };
    let logger = session_logger(&state, session.as_ref()).await;
    let sink = make_sink(on_event, state.terminals.clone(), id.clone(), state.db.clone(), session.clone(), logger);
    let tx = spawn_local(LocalSpawn { program, args, cwd, env, cols, rows }, sink, Box::new(|| {}))?;
    state.terminals.register(info.clone(), tx);
    if let Some(s) = &session {
        let _ = state.db.mark_session_connected(&s.id).await;
        let _ = state.db.record_connection_event(s, "connected", None).await;
    }
    tracing::info!(terminal = %id, "local terminal opened");
    Ok(info)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectSshRequest {
    pub session_id: String,
    pub cols: u16,
    pub rows: u16,
}

/// One-time secret typed by the user in a prompt. Never persisted.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OneTimeSecret {
    pub password: Option<String>,
    pub passphrase: Option<String>,
}

impl std::fmt::Debug for OneTimeSecret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("OneTimeSecret(<redacted>)")
    }
}

pub(crate) async fn resolve_target(
    db: &Db,
    vault: &dyn SecretStore,
    s: &Session,
    secret: Option<&OneTimeSecret>,
) -> AppResult<SshTarget> {
    let username = s
        .username
        .clone()
        .filter(|u| !u.is_empty())
        .ok_or_else(|| AppError::Validation(format!("session '{}' has no username", s.name)))?;
    let stored = match &s.credential_id {
        Some(cid) => db.resolve_secret(cid, vault).await?,
        None => None,
    };
    let auth = match s.auth_method {
        AuthMethod::Password => {
            let pw = secret.and_then(|x| x.password.clone()).or(stored);
            match pw {
                Some(pw) => SshAuth::Password(pw),
                None => return Err(AppError::AuthRequired(format!("password required for {username}@{}", s.host))),
            }
        }
        AuthMethod::KeyboardInteractive => {
            SshAuth::KeyboardInteractive(secret.and_then(|x| x.password.clone()).or(stored))
        }
        AuthMethod::Key => {
            // A key from the key manager takes precedence over a raw path.
            let managed = match &s.ssh_key_id {
                Some(kid) => db.get_ssh_key(kid).await.ok(),
                None => None,
            };
            let path = managed
                .as_ref()
                .and_then(|k| k.private_key_path.clone())
                .or_else(|| s.private_key_path.clone())
                .ok_or_else(|| AppError::Validation(format!("session '{}' has no private key", s.name)))?;
            let key_passphrase = match managed.as_ref().and_then(|k| k.passphrase_credential_id.clone()) {
                Some(cid) if stored.is_none() => db.resolve_secret(&cid, vault).await?,
                _ => None,
            };
            SshAuth::Key { path, passphrase: secret.and_then(|x| x.passphrase.clone()).or(stored).or(key_passphrase) }
        }
        AuthMethod::Agent => SshAuth::Agent,
        AuthMethod::None => SshAuth::None,
    };
    Ok(SshTarget {
        host: s.host.clone(),
        port: s.effective_port().unwrap_or(22),
        username,
        auth,
        connect_timeout: Duration::from_secs(s.options.connect_timeout_secs.unwrap_or(15) as u64),
        keepalive: match s.options.keepalive_secs.unwrap_or(30) {
            0 => None,
            k => Some(Duration::from_secs(k as u64)),
        },
        agent_forwarding: s.options.agent_forwarding,
        // Set by connect_ssh only: other uses of the connection never get X11.
        x11: None,
        compression: s.options.compression.unwrap_or(false),
    })
}

/// Resolves the ordered ProxyJump chain for `s` into connectable SSH targets.
/// Merges the legacy single `jump_host` with the new `jump_chain`, enforces the
/// hop cap and rejects cycles/self-reference, then resolves each hop's auth
/// (from a saved session or inline details). Empty when there is no bastion.
pub(crate) async fn resolve_chain(db: &Db, vault: &dyn SecretStore, s: &Session) -> AppResult<Vec<SshTarget>> {
    let hops = crate::models::validate_jump_chain(&s.options.effective_jump_chain(), &s.id)?;
    let mut targets = Vec::with_capacity(hops.len());
    for hop in hops {
        let target = match hop.session_ref() {
            Some(jid) => {
                let js = db.get_session(jid).await?;
                if !matches!(js.protocol, Protocol::Ssh | Protocol::Sftp) {
                    return Err(AppError::Validation("a jump host must be an SSH session".into()));
                }
                resolve_target(db, vault, &js, None).await.map_err(|e| match e {
                    AppError::AuthRequired(_) => AppError::Validation(format!(
                        "bastion '{}' needs a saved credential to be used as a jump host",
                        js.name
                    )),
                    other => other,
                })?
            }
            None => {
                // Inline hop: resolve auth against a synthetic SSH session.
                let synth = inline_hop_session(&hop)?;
                resolve_target(db, vault, &synth, None).await.map_err(|e| match e {
                    AppError::AuthRequired(_) => {
                        AppError::Validation(format!("inline jump host '{}' needs a saved credential", synth.host))
                    }
                    other => other,
                })?
            }
        };
        targets.push(target);
    }
    Ok(targets)
}

/// Builds a minimal SSH [`Session`] from an inline jump hop so the usual auth
/// resolution ([`resolve_target`]) applies uniformly to inline and saved hops.
fn inline_hop_session(hop: &crate::models::JumpHop) -> AppResult<Session> {
    use crate::models::Environment;
    let host = hop.inline_host().ok_or_else(|| AppError::Validation("inline jump host has no host".into()))?;
    Ok(Session {
        id: String::new(),
        name: format!("jump {host}"),
        protocol: Protocol::Ssh,
        host: host.to_string(),
        port: hop.port,
        username: hop.username.clone(),
        auth_method: hop.auth_method.unwrap_or(AuthMethod::Agent),
        credential_id: hop.credential_id.clone(),
        ssh_key_id: hop.ssh_key_id.clone(),
        private_key_path: hop.private_key_path.clone(),
        folder_id: None,
        environment: Environment::Other,
        favorite: false,
        color: None,
        icon: None,
        description: None,
        options: Default::default(),
        tags: Vec::new(),
        sort_order: 0,
        last_connected_at: None,
        created_at: String::new(),
        updated_at: String::new(),
    })
}

/// Connects the SSH jump chain for a non-SSH session (Telnet/Rlogin/RDP…) that
/// tunnels its traffic through bastions. Returns the handle of the *last* hop —
/// the one a direct-tcpip channel to the real target is opened on — together
/// with every hop handle, which must be kept alive while the tunnel is used.
/// `None` when the session has no bastion (connect directly instead).
pub(crate) async fn connect_jump_chain(
    db: &Db,
    vault: &dyn SecretStore,
    s: &Session,
) -> AppResult<Option<(ssh::SshHandle, Vec<ssh::SshHandle>)>> {
    let mut jumps = resolve_chain(db, vault, s).await?;
    let Some(last) = jumps.pop() else {
        return Ok(None);
    };
    let (handle, keep) = ssh::connect_chain(db, last, jumps).await?;
    Ok(Some((handle, keep)))
}

/// Opens an authenticated SSH connection for a saved SSH/SFTP session
/// (used by SFTP, tunnels, monitoring and multi-execution).
pub(crate) async fn open_ssh(
    state: &AppState,
    session: &Session,
    secret: Option<&OneTimeSecret>,
) -> AppResult<(ssh::SshHandle, Vec<ssh::SshHandle>)> {
    if !matches!(session.protocol, Protocol::Ssh | Protocol::Sftp) {
        return Err(AppError::Validation(format!("'{}' is not an SSH or SFTP session", session.name)));
    }
    let _ = state.db.record_connection_event(session, "attempt", None).await;
    let result = async {
        let target = resolve_target(&state.db, state.vault.as_ref(), session, secret).await?;
        let jumps = resolve_chain(&state.db, state.vault.as_ref(), session).await?;
        ssh::connect_chain(&state.db, target, jumps).await
    }
    .await;
    match &result {
        Ok(_) => {
            let _ = state.db.mark_session_connected(&session.id).await;
            let _ = state.db.record_connection_event(session, "connected", None).await;
        }
        Err(e) if !matches!(e, AppError::AuthRequired(_) | AppError::HostKeyUnknown(_)) => {
            let _ = state.db.record_connection_event(session, "error", Some(&e.to_string())).await;
        }
        Err(_) => {}
    }
    result
}

#[tauri::command]
pub async fn connect_ssh(
    state: State<'_, AppState>,
    request: ConnectSshRequest,
    secret: Option<OneTimeSecret>,
    on_event: Channel<TerminalEvent>,
) -> AppResult<TerminalInfo> {
    let (cols, rows) = clamp_size(request.cols, request.rows);
    let session = state.db.get_session(&request.session_id).await?;
    if session.protocol != Protocol::Ssh {
        return Err(AppError::Validation("session is not an SSH session".into()));
    }
    let _ = on_event.send(TerminalEvent::Status {
        status: ConnectionStatus::Connecting,
        message: Some(format!("Connecting to {}:{}…", session.host, session.effective_port().unwrap_or(22))),
    });
    let _ = state.db.record_connection_event(&session, "attempt", None).await;

    if session.options.mosh {
        return connect_mosh(&state, &session, secret.as_ref(), cols, rows, on_event).await;
    }
    let x11 = if session.options.x11_forwarding {
        Some(ssh::x11::X11Forward::new(ssh::x11::resolve_display(session.options.x11_display.as_deref())?))
    } else {
        None
    };

    let result = async {
        let mut target = resolve_target(&state.db, state.vault.as_ref(), &session, secret.as_ref()).await?;
        target.x11 = x11.clone();
        let jumps = resolve_chain(&state.db, state.vault.as_ref(), &session).await?;
        ssh::connect_chain(&state.db, target, jumps).await
    }
    .await;

    let (handle, jumps) = match result {
        Ok(h) => h,
        Err(e) => {
            // Prompts (password / host key) are user decisions, not failures.
            if !matches!(e, AppError::AuthRequired(_) | AppError::HostKeyUnknown(_)) {
                let _ = state.db.record_connection_event(&session, "error", Some(&e.to_string())).await;
            }
            return Err(e);
        }
    };

    let id = new_id();
    let info = TerminalInfo {
        id: id.clone(),
        kind: "ssh".into(),
        session_id: Some(session.id.clone()),
        title: session.name.clone(),
    };
    let logger = session_logger(&state, Some(&session)).await;
    let sink =
        make_sink(on_event, state.terminals.clone(), id.clone(), state.db.clone(), Some(session.clone()), logger);
    let opts = ShellOptions {
        term: session.options.terminal_type.clone().unwrap_or_else(|| "xterm-256color".into()),
        cols,
        rows,
        env: session.options.env.iter().map(|e| (e.name.clone(), e.value.clone())).collect(),
        startup_command: session.options.startup_command.clone(),
        agent_forwarding: session.options.agent_forwarding,
        x11,
    };
    let handle = Arc::new(handle);
    let tx = match ssh::start_shell(handle.clone(), jumps, opts, sink).await {
        Ok(tx) => tx,
        Err(e) => {
            let _ = state.db.record_connection_event(&session, "error", Some(&e.to_string())).await;
            return Err(e);
        }
    };
    state.terminals.register_ssh(info.clone(), tx, handle);
    let _ = state.db.mark_session_connected(&session.id).await;
    let _ = state.db.record_connection_event(&session, "connected", None).await;
    tracing::info!(terminal = %id, host = %session.host, "ssh session opened");
    crate::commands::tools::auto_start_tunnels(&state, &session.id).await;
    Ok(info)
}

/// Mosh: log in over SSH (host key + vault as usual), start mosh-server,
/// close SSH, then run the local mosh-client in a pseudo-terminal.
async fn connect_mosh(
    state: &AppState,
    session: &Session,
    secret: Option<&OneTimeSecret>,
    cols: u16,
    rows: u16,
    on_event: Channel<TerminalEvent>,
) -> AppResult<TerminalInfo> {
    if !session.options.effective_jump_chain().is_empty() {
        return Err(AppError::Validation(
            "Mosh cannot go through a bastion: its UDP traffic must reach the server directly".into(),
        ));
    }
    let client = ssh::mosh::find_client()?;
    let _ = state.db.record_connection_event(session, "attempt", None).await;
    let result = async {
        let target = resolve_target(&state.db, state.vault.as_ref(), session, secret).await?;
        let port = target.port;
        let (handle, _) = ssh::connect(&state.db, target, None).await?;
        let started = ssh::mosh::start_server(&handle).await;
        let _ = handle.disconnect(russh::Disconnect::ByApplication, "", "en").await;
        let connect = started?;
        let host = session.host.trim_start_matches('[').trim_end_matches(']').to_string();
        let ip = tokio::net::lookup_host((host.as_str(), port))
            .await
            .ok()
            .and_then(|mut a| a.next())
            .map(|a| a.ip().to_string())
            .ok_or_else(|| AppError::Ssh(format!("cannot resolve {host}")))?;
        Ok::<_, AppError>((ip, connect))
    }
    .await;
    let (ip, connect) = match result {
        Ok(v) => v,
        Err(e) => {
            if !matches!(e, AppError::AuthRequired(_) | AppError::HostKeyUnknown(_)) {
                let _ = state.db.record_connection_event(session, "error", Some(&e.to_string())).await;
            }
            return Err(e);
        }
    };
    let id = new_id();
    let info = TerminalInfo {
        id: id.clone(),
        kind: "mosh".into(),
        session_id: Some(session.id.clone()),
        title: session.name.clone(),
    };
    let logger = session_logger(state, Some(session)).await;
    let sink =
        make_sink(on_event, state.terminals.clone(), id.clone(), state.db.clone(), Some(session.clone()), logger);
    let mut env = vec![("MOSH_KEY".to_string(), connect.key)];
    env.extend(ssh::mosh::client_locale_env());
    env.extend(session.options.env.iter().map(|e| (e.name.clone(), e.value.clone())));
    let spec = LocalSpawn {
        program: client.to_string_lossy().into_owned(),
        args: vec![ip, connect.port.to_string()],
        cwd: None,
        env,
        cols,
        rows,
    };
    let tx = spawn_local(spec, sink, Box::new(|| {}))?;
    state.terminals.register(info.clone(), tx);
    let _ = state.db.mark_session_connected(&session.id).await;
    let _ = state.db.record_connection_event(session, "connected", None).await;
    tracing::info!(terminal = %id, host = %session.host, "mosh session opened");
    Ok(info)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionTestResult {
    pub ok: bool,
    pub elapsed_ms: u128,
    pub remote_info: Option<String>,
}

/// Connects, authenticates and runs `uname -a` (no user-supplied command).
#[tauri::command]
pub async fn test_ssh_connection(
    state: State<'_, AppState>,
    session_id: String,
    secret: Option<OneTimeSecret>,
) -> AppResult<ConnectionTestResult> {
    let session = state.db.get_session(&session_id).await?;
    let started = std::time::Instant::now();
    let target = resolve_target(&state.db, state.vault.as_ref(), &session, secret.as_ref()).await?;
    let jumps = resolve_chain(&state.db, state.vault.as_ref(), &session).await?;
    let (handle, jumps) = ssh::connect_chain(&state.db, target, jumps).await?;
    let info = ssh::exec(&handle, "uname -a", 4096).await.ok().map(|(_, out)| out.trim().to_string());
    let _ = handle.disconnect(russh::Disconnect::ByApplication, "", "en").await;
    for j in jumps.into_iter().rev() {
        let _ = j.disconnect(russh::Disconnect::ByApplication, "", "en").await;
    }
    Ok(ConnectionTestResult { ok: true, elapsed_ms: started.elapsed().as_millis(), remote_info: info })
}

#[tauri::command]
pub fn terminal_write(state: State<'_, AppState>, id: String, data: String) -> AppResult<()> {
    if data.len() > 1024 * 1024 {
        return Err(AppError::Validation("input chunk too large".into()));
    }
    state.terminals.send(&id, TermInput::Data(data.into_bytes()))
}

#[tauri::command]
pub fn terminal_resize(state: State<'_, AppState>, id: String, cols: u16, rows: u16) -> AppResult<()> {
    let (cols, rows) = clamp_size(cols, rows);
    state.terminals.send(&id, TermInput::Resize { cols, rows })
}

#[tauri::command]
pub fn terminal_close(state: State<'_, AppState>, id: String) {
    state.terminals.close(&id);
}

#[tauri::command]
pub fn list_terminals(state: State<'_, AppState>) -> Vec<TerminalInfo> {
    state.terminals.list()
}

/// A stream that keeps another value (an SSH bastion connection) alive.
struct Keep<S> {
    stream: S,
    _keep: Box<dyn std::any::Any + Send + Sync>,
}

impl<S: tokio::io::AsyncRead + Unpin> tokio::io::AsyncRead for Keep<S> {
    fn poll_read(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.stream).poll_read(cx, buf)
    }
}

impl<S: tokio::io::AsyncWrite + Unpin> tokio::io::AsyncWrite for Keep<S> {
    fn poll_write(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        std::pin::Pin::new(&mut self.stream).poll_write(cx, buf)
    }
    fn poll_flush(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.stream).poll_flush(cx)
    }
    fn poll_shutdown(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.stream).poll_shutdown(cx)
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenSessionTerminalRequest {
    pub session_id: String,
    pub cols: u16,
    pub rows: u16,
}

/// Opens a Telnet session (directly, or through the session's SSH bastion).
/// Telnet is unencrypted: the UI warns before connecting without a bastion.
#[tauri::command]
pub async fn connect_telnet(
    state: State<'_, AppState>,
    request: OpenSessionTerminalRequest,
    on_event: Channel<TerminalEvent>,
) -> AppResult<TerminalInfo> {
    let (cols, rows) = clamp_size(request.cols, request.rows);
    let session = state.db.get_session(&request.session_id).await?;
    if session.protocol != Protocol::Telnet {
        return Err(AppError::Validation("session is not a Telnet session".into()));
    }
    let port = session.port.unwrap_or(23);
    let _ = on_event.send(TerminalEvent::Status {
        status: ConnectionStatus::Connecting,
        message: Some(format!("Connecting to {}:{port}…", session.host)),
    });
    let _ = state.db.record_connection_event(&session, "attempt", None).await;
    let timeout = Duration::from_secs(session.options.connect_timeout_secs.unwrap_or(15) as u64);
    let id = new_id();
    let logger = session_logger(&state, Some(&session)).await;
    let sink =
        make_sink(on_event, state.terminals.clone(), id.clone(), state.db.clone(), Some(session.clone()), logger);
    let term = session.options.terminal_type.clone().unwrap_or_else(|| "xterm-256color".into());
    let result: AppResult<_> = async {
        match connect_jump_chain(&state.db, state.vault.as_ref(), &session).await? {
            Some((h, keep)) => {
                let ch = h
                    .channel_open_direct_tcpip(session.host.clone(), port as u32, "127.0.0.1".to_string(), 0)
                    .await
                    .map_err(|e| AppError::Ssh(format!("the bastion could not reach {}:{port}: {e}", session.host)))?;
                // Keep every hop handle (the last one included) alive for the tunnel.
                let mut hold = keep;
                hold.push(h);
                Ok(telnet::start(Keep { stream: ch.into_stream(), _keep: Box::new(hold) }, term, cols, rows, sink))
            }
            None => {
                let sock = tokio::time::timeout(timeout, tokio::net::TcpStream::connect((session.host.as_str(), port)))
                    .await
                    .map_err(|_| AppError::Terminal(format!("connection to {}:{port} timed out", session.host)))?
                    .map_err(|e| AppError::Terminal(format!("cannot connect to {}:{port}: {e}", session.host)))?;
                let _ = sock.set_nodelay(true);
                Ok(telnet::start(sock, term, cols, rows, sink))
            }
        }
    }
    .await;
    let tx = match result {
        Ok(tx) => tx,
        Err(e) => {
            let _ = state.db.record_connection_event(&session, "error", Some(&e.to_string())).await;
            return Err(e);
        }
    };
    let info =
        TerminalInfo { id, kind: "telnet".into(), session_id: Some(session.id.clone()), title: session.name.clone() };
    state.terminals.register(info.clone(), tx);
    let _ = state.db.mark_session_connected(&session.id).await;
    let _ = state.db.record_connection_event(&session, "connected", None).await;
    Ok(info)
}

/// Opens an Rlogin session (directly, or through the session's SSH bastion).
/// Rlogin is unencrypted: the UI warns before connecting without a bastion.
/// The session username is used for both the local-user and remote-user fields
/// of the rlogin startup record (see `terminal::rlogin`).
#[tauri::command]
pub async fn connect_rlogin(
    state: State<'_, AppState>,
    request: OpenSessionTerminalRequest,
    on_event: Channel<TerminalEvent>,
) -> AppResult<TerminalInfo> {
    let (cols, rows) = clamp_size(request.cols, request.rows);
    let session = state.db.get_session(&request.session_id).await?;
    if session.protocol != Protocol::Rlogin {
        return Err(AppError::Validation("session is not an Rlogin session".into()));
    }
    let port = session.port.unwrap_or(513);
    let _ = on_event.send(TerminalEvent::Status {
        status: ConnectionStatus::Connecting,
        message: Some(format!("Connecting to {}:{port}…", session.host)),
    });
    let _ = state.db.record_connection_event(&session, "attempt", None).await;
    let timeout = Duration::from_secs(session.options.connect_timeout_secs.unwrap_or(15) as u64);
    let id = new_id();
    let logger = session_logger(&state, Some(&session)).await;
    let sink =
        make_sink(on_event, state.terminals.clone(), id.clone(), state.db.clone(), Some(session.clone()), logger);
    let term = session.options.terminal_type.clone().unwrap_or_else(|| "xterm-256color".into());
    let user = session.username.clone().unwrap_or_default();
    let result: AppResult<_> = async {
        match connect_jump_chain(&state.db, state.vault.as_ref(), &session).await? {
            Some((h, keep)) => {
                let ch = h
                    .channel_open_direct_tcpip(session.host.clone(), port as u32, "127.0.0.1".to_string(), 0)
                    .await
                    .map_err(|e| AppError::Ssh(format!("the bastion could not reach {}:{port}: {e}", session.host)))?;
                let mut hold = keep;
                hold.push(h);
                Ok(rlogin::start(
                    Keep { stream: ch.into_stream(), _keep: Box::new(hold) },
                    user.clone(),
                    user,
                    term,
                    cols,
                    rows,
                    sink,
                ))
            }
            None => {
                let sock = tokio::time::timeout(timeout, tokio::net::TcpStream::connect((session.host.as_str(), port)))
                    .await
                    .map_err(|_| AppError::Terminal(format!("connection to {}:{port} timed out", session.host)))?
                    .map_err(|e| AppError::Terminal(format!("cannot connect to {}:{port}: {e}", session.host)))?;
                let _ = sock.set_nodelay(true);
                Ok(rlogin::start(sock, user.clone(), user, term, cols, rows, sink))
            }
        }
    }
    .await;
    let tx = match result {
        Ok(tx) => tx,
        Err(e) => {
            let _ = state.db.record_connection_event(&session, "error", Some(&e.to_string())).await;
            return Err(e);
        }
    };
    let info =
        TerminalInfo { id, kind: "rlogin".into(), session_id: Some(session.id.clone()), title: session.name.clone() };
    state.terminals.register(info.clone(), tx);
    let _ = state.db.mark_session_connected(&session.id).await;
    let _ = state.db.record_connection_event(&session, "connected", None).await;
    Ok(info)
}

#[tauri::command]
pub async fn open_serial(
    state: State<'_, AppState>,
    request: OpenSessionTerminalRequest,
    on_event: Channel<TerminalEvent>,
) -> AppResult<TerminalInfo> {
    let session = state.db.get_session(&request.session_id).await?;
    if session.protocol != Protocol::Serial {
        return Err(AppError::Validation("session is not a serial session".into()));
    }
    let port = session
        .options
        .serial_port
        .clone()
        .ok_or_else(|| AppError::Validation("the session has no serial port".into()))?;
    let baud = session.options.baud_rate.unwrap_or(115_200);
    let id = new_id();
    let logger = session_logger(&state, Some(&session)).await;
    let sink =
        make_sink(on_event, state.terminals.clone(), id.clone(), state.db.clone(), Some(session.clone()), logger);
    let _ = state.db.record_connection_event(&session, "attempt", None).await;
    let tx = match tokio::task::spawn_blocking(move || serial::start(&port, baud, sink))
        .await
        .map_err(|e| AppError::Terminal(e.to_string()))?
    {
        Ok(tx) => tx,
        Err(e) => {
            let _ = state.db.record_connection_event(&session, "error", Some(&e.to_string())).await;
            return Err(e);
        }
    };
    let info =
        TerminalInfo { id, kind: "serial".into(), session_id: Some(session.id.clone()), title: session.name.clone() };
    state.terminals.register(info.clone(), tx);
    let _ = state.db.mark_session_connected(&session.id).await;
    let _ = state.db.record_connection_event(&session, "connected", None).await;
    Ok(info)
}

#[tauri::command]
pub async fn list_serial_ports() -> Vec<serial::SerialPortInfo> {
    tokio::task::spawn_blocking(serial::list_ports).await.unwrap_or_default()
}
