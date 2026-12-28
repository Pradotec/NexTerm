use std::sync::{Arc, Mutex};
use std::time::Duration;

use russh::client::{self, AuthResult, KeyboardInteractiveAuthResponse};
use russh::keys::{HashAlg, PrivateKeyWithHashAlg, PublicKey};
use russh::ChannelMsg;
use tokio::sync::mpsc;

use crate::database::known_hosts::HostKeyStatus;
use crate::database::Db;
use crate::error::{AppError, AppResult};
use crate::models::HostKeyPrompt;
use crate::terminal::{ConnectionStatus, OutputSink, TermInput, TerminalEvent, Utf8Decoder};

/// Authentication material, resolved from the vault just before connecting.
///
/// `Clone` so a long-lived supervisor (e.g. an auto-reconnecting tunnel) can
/// keep the resolved target and rebuild the connection without re-prompting.
#[derive(Clone)]
pub enum SshAuth {
    Password(String),
    Key { path: String, passphrase: Option<String> },
    Agent,
    KeyboardInteractive(Option<String>),
    None,
}

impl std::fmt::Debug for SshAuth {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Never print secrets.
        match self {
            SshAuth::Password(_) => write!(f, "Password(<redacted>)"),
            SshAuth::Key { path, .. } => write!(f, "Key({path})"),
            SshAuth::Agent => write!(f, "Agent"),
            SshAuth::KeyboardInteractive(_) => write!(f, "KeyboardInteractive"),
            SshAuth::None => write!(f, "None"),
        }
    }
}

#[derive(Debug, Clone)]
pub struct SshTarget {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth: SshAuth,
    pub connect_timeout: Duration,
    pub keepalive: Option<Duration>,
    /// Lets the server reach the local SSH agent (ForwardAgent). Only the
    /// final target ever gets it, never a bastion.
    pub agent_forwarding: bool,
    /// X11 forwarding state for this connection (final target only).
    pub x11: Option<Arc<super::x11::X11Forward>>,
    /// Offer zlib transport compression during key exchange. Negotiated only if
    /// the server also offers it; otherwise the connection stays uncompressed.
    pub compression: bool,
}

#[derive(Debug, Clone)]
pub struct ShellOptions {
    pub term: String,
    pub cols: u16,
    pub rows: u16,
    pub env: Vec<(String, String)>,
    pub startup_command: Option<String>,
    /// Ask the server to forward agent requests on this shell.
    pub agent_forwarding: bool,
    /// Ask the server for X11 forwarding on this shell (fake cookie).
    pub x11: Option<Arc<super::x11::X11Forward>>,
}

#[derive(Default)]
struct KeyCheck {
    outcome: Option<(HostKeyStatus, HostKeyPrompt)>,
}

/// Remote port forwards: (bound address, bound port) → local target.
pub type ForwardMap = Arc<Mutex<std::collections::HashMap<(String, u32), (String, u16)>>>;

pub struct ClientHandler {
    db: Db,
    host: String,
    port: u16,
    check: Arc<Mutex<KeyCheck>>,
    forwards: ForwardMap,
    /// Agent channels are refused unless agent forwarding was enabled.
    allow_agent: bool,
    /// X11 channels are refused unless X11 forwarding was enabled.
    x11: Option<Arc<super::x11::X11Forward>>,
}

pub fn describe_key(host: &str, port: u16, key: &PublicKey) -> HostKeyPrompt {
    let openssh = key.to_openssh().unwrap_or_default();
    // Strip the comment, keep "<type> <base64>".
    let public_key = openssh.split_whitespace().take(2).collect::<Vec<_>>().join(" ");
    HostKeyPrompt {
        host: host.to_lowercase(),
        port,
        key_type: key.algorithm().as_str().to_string(),
        fingerprint: key.fingerprint(HashAlg::Sha256).to_string(),
        public_key,
    }
}

impl client::Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &russh::keys::PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let key: PublicKey = match server_public_key {
            russh::keys::PublicKeyOrCertificate::PublicKey { key, .. } => key.clone(),
            russh::keys::PublicKeyOrCertificate::Certificate(cert) => cert.public_key().clone().into(),
        };
        let prompt = describe_key(&self.host, self.port, &key);
        let status = self
            .db
            .check_host_key(&prompt.host, prompt.port, &prompt.key_type, &prompt.public_key)
            .await
            .unwrap_or(HostKeyStatus::Unknown);
        let trusted = status == HostKeyStatus::Trusted;
        self.check.lock().unwrap().outcome = Some((status, prompt));
        Ok(trusted)
    }

    /// Connections arriving on a remote forward are piped to the configured
    /// local target. Unknown forwards are rejected.
    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: russh::Channel<client::Msg>,
        connected_address: &str,
        connected_port: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        let target = {
            let map = self.forwards.lock().unwrap();
            map.get(&(connected_address.to_string(), connected_port))
                .or_else(|| map.iter().find(|((_, p), _)| *p == connected_port).map(|(_, v)| v))
                .cloned()
        };
        let Some((host, port)) = target else {
            drop(reply);
            return Ok(());
        };
        reply.accept().await;
        tokio::spawn(async move {
            if let Ok(mut local) = tokio::net::TcpStream::connect((host.as_str(), port)).await {
                let mut remote = channel.into_stream();
                let _ = tokio::io::copy_bidirectional(&mut local, &mut remote).await;
            }
        });
        Ok(())
    }

    /// The server relays an agent request (from `ssh`/`git` run remotely):
    /// pipe it to the local agent, only if forwarding was enabled for this
    /// session. Signing happens in the local agent; keys never leave it.
    async fn server_channel_open_agent_forward(
        &mut self,
        channel: russh::Channel<client::Msg>,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        if !self.allow_agent {
            drop(reply);
            return Ok(());
        }
        match local_agent_stream().await {
            Ok(mut agent) => {
                reply.accept().await;
                tokio::spawn(async move {
                    let mut remote = channel.into_stream();
                    let _ = tokio::io::copy_bidirectional(&mut agent, &mut remote).await;
                });
            }
            Err(e) => {
                tracing::warn!("agent forwarding requested but no local agent is reachable: {e}");
                drop(reply);
            }
        }
        Ok(())
    }

    /// The server relays a remote X client. Refused unless X11 forwarding
    /// was enabled; the relay itself checks the fake cookie.
    async fn server_channel_open_x11(
        &mut self,
        channel: russh::Channel<client::Msg>,
        _originator_address: &str,
        _originator_port: u32,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        let Some(x11) = self.x11.clone() else {
            drop(reply);
            return Ok(());
        };
        reply.accept().await;
        tokio::spawn(async move {
            if let Err(e) = x11.relay(channel.into_stream()).await {
                tracing::warn!("X11 forwarding: {e}");
            }
        });
        Ok(())
    }
}

trait AgentStream: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send> AgentStream for T {}

/// Connects to the local SSH agent: `SSH_AUTH_SOCK` on Unix, the Windows
/// OpenSSH agent pipe on Windows (Pageant cannot be forwarded).
async fn local_agent_stream() -> std::io::Result<Box<dyn AgentStream>> {
    #[cfg(unix)]
    {
        let path = std::env::var_os("SSH_AUTH_SOCK")
            .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::NotFound, "SSH_AUTH_SOCK is not set"))?;
        Ok(Box::new(tokio::net::UnixStream::connect(path).await?))
    }
    #[cfg(windows)]
    {
        let pipe = tokio::net::windows::named_pipe::ClientOptions::new().open(r"\\.\pipe\openssh-ssh-agent")?;
        Ok(Box::new(pipe))
    }
}

pub type SshHandle = client::Handle<ClientHandler>;

fn config(target: &SshTarget) -> Arc<client::Config> {
    let mut cfg = client::Config {
        inactivity_timeout: None,
        keepalive_interval: target.keepalive,
        keepalive_max: 3,
        nodelay: true,
        ..Default::default()
    };
    if target.compression {
        // Offer zlib (and the delayed OpenSSH variant) ahead of "none". russh's
        // `flate2` feature — on by default and enabled here — provides the real
        // implementation; without it these names would simply be absent. The
        // server must also offer compression for it to be negotiated.
        cfg.preferred.compression = std::borrow::Cow::Borrowed(&[
            russh::compression::ZLIB,
            russh::compression::ZLIB_LEGACY,
            russh::compression::NONE,
        ]);
    }
    Arc::new(cfg)
}

fn map_connect_error(e: russh::Error, check: &Arc<Mutex<KeyCheck>>) -> AppError {
    if let Some((status, prompt)) = check.lock().unwrap().outcome.take() {
        match status {
            HostKeyStatus::Unknown => return AppError::HostKeyUnknown(prompt),
            HostKeyStatus::Mismatch => {
                return AppError::HostKeyMismatch(format!("{}:{} ({})", prompt.host, prompt.port, prompt.fingerprint))
            }
            HostKeyStatus::Trusted => {}
        }
    }
    AppError::Ssh(e.to_string())
}

/// Opens a transport to `target` (directly, or tunnelled through `jump`) and
/// authenticates. Returns the authenticated handle plus the jump handle,
/// which must be kept alive for as long as the session is used.
///
/// Backward-compatible single-hop entry point; new code should prefer
/// [`connect_chain`] for multi-hop ProxyJump chains.
pub async fn connect(db: &Db, target: SshTarget, jump: Option<SshTarget>) -> AppResult<(SshHandle, Option<SshHandle>)> {
    connect_with_forwards(db, target, jump, ForwardMap::default()).await
}

/// Like [`connect`], routing remote-forwarded connections through `forwards`.
pub async fn connect_with_forwards(
    db: &Db,
    target: SshTarget,
    jump: Option<SshTarget>,
    forwards: ForwardMap,
) -> AppResult<(SshHandle, Option<SshHandle>)> {
    let jumps: Vec<SshTarget> = jump.into_iter().collect();
    let (h, mut keep) = connect_chain_with_forwards(db, target, jumps, forwards).await?;
    // At most one jump here, so the keep-alive stack holds zero or one handle.
    Ok((h, keep.pop()))
}

/// Opens a transport to `target` through an ordered chain of jump hops and
/// authenticates. `jumps[0]` is dialed directly; each further hop is reached by
/// opening a direct-tcpip channel through the previous hop and speaking SSH over
/// that stream; the target is finally reached through the last hop (or directly
/// when the chain is empty). Every hop's host key is verified through the usual
/// known-hosts flow. Returns the authenticated target handle plus the hop
/// handles (hop 1 … last), which must be kept alive for the session's lifetime.
pub async fn connect_chain(
    db: &Db,
    target: SshTarget,
    jumps: Vec<SshTarget>,
) -> AppResult<(SshHandle, Vec<SshHandle>)> {
    connect_chain_with_forwards(db, target, jumps, ForwardMap::default()).await
}

/// Like [`connect_chain`], routing the target's remote-forwarded connections
/// through `forwards`.
pub async fn connect_chain_with_forwards(
    db: &Db,
    target: SshTarget,
    jumps: Vec<SshTarget>,
    forwards: ForwardMap,
) -> AppResult<(SshHandle, Vec<SshHandle>)> {
    // Keep-alive stack of hop handles. Bastions never get agent/X11 forwarding
    // or the target's forward map — those belong to the final connection only.
    let mut keep: Vec<SshHandle> = Vec::with_capacity(jumps.len());
    for (i, hop) in jumps.iter().enumerate() {
        let h = if i == 0 {
            let h = connect_direct(db, hop, ForwardMap::default(), false, None).await?;
            authenticate(h, hop).await?
        } else {
            let prev = keep.last().expect("previous hop handle");
            let h = connect_through(db, prev, hop, ForwardMap::default(), false, None).await?;
            authenticate(h, hop).await?
        };
        keep.push(h);
    }

    let target_handle = match keep.last() {
        None => {
            let h = connect_direct(db, &target, forwards, target.agent_forwarding, target.x11.clone()).await?;
            authenticate(h, &target).await?
        }
        Some(prev) => {
            let h = connect_through(db, prev, &target, forwards, target.agent_forwarding, target.x11.clone()).await?;
            authenticate(h, &target).await?
        }
    };
    Ok((target_handle, keep))
}

/// Opens a direct-tcpip channel through `prev` to `target.host:target.port`,
/// runs the SSH transport over that stream and verifies the target's host key.
async fn connect_through(
    db: &Db,
    prev: &SshHandle,
    target: &SshTarget,
    forwards: ForwardMap,
    allow_agent: bool,
    x11: Option<Arc<super::x11::X11Forward>>,
) -> AppResult<SshHandle> {
    let host = target.host.trim_start_matches('[').trim_end_matches(']').to_string();
    let channel = prev
        .channel_open_direct_tcpip(host.clone(), target.port as u32, "127.0.0.1", 0)
        .await
        .map_err(|e| AppError::Ssh(format!("jump host could not reach {}:{}: {e}", target.host, target.port)))?;
    let stream = channel.into_stream();
    let check = Arc::new(Mutex::new(KeyCheck::default()));
    let handler = ClientHandler {
        db: db.clone(),
        host: target.host.clone(),
        port: target.port,
        check: check.clone(),
        forwards,
        allow_agent,
        x11,
    };
    let fut = client::connect_stream(config(target), stream, handler);
    tokio::time::timeout(target.connect_timeout, fut)
        .await
        .map_err(|_| AppError::Ssh(format!("connection to {}:{} timed out", target.host, target.port)))?
        .map_err(|e| map_connect_error(e, &check))
}

async fn connect_direct(
    db: &Db,
    target: &SshTarget,
    forwards: ForwardMap,
    allow_agent: bool,
    x11: Option<Arc<super::x11::X11Forward>>,
) -> AppResult<SshHandle> {
    let check = Arc::new(Mutex::new(KeyCheck::default()));
    let handler = ClientHandler {
        db: db.clone(),
        host: target.host.clone(),
        port: target.port,
        check: check.clone(),
        forwards,
        allow_agent,
        x11,
    };
    let host = target.host.trim_start_matches('[').trim_end_matches(']').to_string();
    let fut = client::connect(config(target), (host, target.port), handler);
    tokio::time::timeout(target.connect_timeout, fut)
        .await
        .map_err(|_| AppError::Ssh(format!("connection to {}:{} timed out", target.host, target.port)))?
        .map_err(|e| map_connect_error(e, &check))
}

fn auth_failed(r: &AuthResult, method: &str) -> AppError {
    match r {
        AuthResult::Failure { remaining_methods, .. } => {
            let methods: Vec<String> = remaining_methods.iter().map(|m| format!("{m:?}").to_lowercase()).collect();
            AppError::Ssh(format!(
                "{method} authentication was rejected by the server{}",
                if methods.is_empty() { String::new() } else { format!(" (server accepts: {})", methods.join(", ")) }
            ))
        }
        AuthResult::Success => AppError::Ssh("unexpected authentication state".into()),
    }
}

async fn authenticate(mut h: SshHandle, target: &SshTarget) -> AppResult<SshHandle> {
    let user = target.username.clone();
    let ssh = |e: russh::Error| AppError::Ssh(e.to_string());
    match &target.auth {
        SshAuth::Password(pw) => {
            let r = h.authenticate_password(user, pw.clone()).await.map_err(ssh)?;
            if !r.success() {
                // Many servers only allow keyboard-interactive for passwords.
                if try_keyboard_interactive(&mut h, &target.username, Some(pw)).await? {
                    return Ok(h);
                }
                return Err(auth_failed(&r, "password"));
            }
        }
        SshAuth::KeyboardInteractive(pw) => {
            if !try_keyboard_interactive(&mut h, &target.username, pw.as_deref()).await? {
                return Err(AppError::Ssh("keyboard-interactive authentication failed".into()));
            }
        }
        SshAuth::Key { path, passphrase } => {
            let path = expand_home(path);
            let key = russh::keys::load_secret_key(&path, passphrase.as_deref()).map_err(|e| {
                AppError::Ssh(match e {
                    russh::keys::Error::KeyIsEncrypted => {
                        "the private key is encrypted: a passphrase is required".into()
                    }
                    other => format!("cannot load private key '{path}': {other}"),
                })
            })?;
            let hash = h.best_supported_rsa_hash().await.map_err(ssh)?.flatten();
            let r =
                h.authenticate_publickey(user, PrivateKeyWithHashAlg::new(Arc::new(key), hash)).await.map_err(ssh)?;
            if !r.success() {
                return Err(auth_failed(&r, "public key"));
            }
        }
        SshAuth::Agent => authenticate_agent(&mut h, &user).await?,
        SshAuth::None => {
            let r = h.authenticate_none(user).await.map_err(ssh)?;
            if !r.success() {
                return Err(auth_failed(&r, "none"));
            }
        }
    }
    Ok(h)
}

async fn try_keyboard_interactive(h: &mut SshHandle, user: &str, password: Option<&str>) -> AppResult<bool> {
    let ssh = |e: russh::Error| AppError::Ssh(e.to_string());
    let mut resp = h.authenticate_keyboard_interactive_start(user, None).await.map_err(ssh)?;
    for _ in 0..5 {
        match resp {
            KeyboardInteractiveAuthResponse::Success => return Ok(true),
            KeyboardInteractiveAuthResponse::Failure { .. } => return Ok(false),
            KeyboardInteractiveAuthResponse::InfoRequest { prompts, .. } => {
                // Only answer password-style prompts with the stored password;
                // never send it to an unexpected question.
                let answers: Vec<String> = prompts
                    .iter()
                    .map(|p| {
                        let lower = p.prompt.to_lowercase();
                        if !p.echo && (lower.contains("password") || lower.contains("passcode")) {
                            password.unwrap_or_default().to_string()
                        } else {
                            String::new()
                        }
                    })
                    .collect();
                resp = h.authenticate_keyboard_interactive_respond(answers).await.map_err(ssh)?;
            }
        }
    }
    Ok(false)
}

#[cfg(unix)]
async fn authenticate_agent(h: &mut SshHandle, user: &str) -> AppResult<()> {
    let mut agent = russh::keys::agent::client::AgentClient::connect_env()
        .await
        .map_err(|e| AppError::Ssh(format!("SSH agent unavailable: {e}")))?;
    run_agent_auth(h, user, &mut agent).await
}

#[cfg(windows)]
async fn authenticate_agent(h: &mut SshHandle, user: &str) -> AppResult<()> {
    // Prefer the Windows OpenSSH agent, fall back to Pageant.
    match russh::keys::agent::client::AgentClient::connect_named_pipe(r"\\.\pipe\openssh-ssh-agent").await {
        Ok(mut agent) => run_agent_auth(h, user, &mut agent).await,
        Err(_) => {
            let mut agent = russh::keys::agent::client::AgentClient::connect_pageant()
                .await
                .map_err(|e| AppError::Ssh(format!("no SSH agent available (OpenSSH agent or Pageant): {e}")))?;
            run_agent_auth(h, user, &mut agent).await
        }
    }
}

async fn run_agent_auth<R>(
    h: &mut SshHandle,
    user: &str,
    agent: &mut russh::keys::agent::client::AgentClient<R>,
) -> AppResult<()>
where
    R: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let identities = agent.request_identities().await.map_err(|e| AppError::Ssh(format!("SSH agent error: {e}")))?;
    if identities.is_empty() {
        return Err(AppError::Ssh("the SSH agent holds no keys".into()));
    }
    let hash = h.best_supported_rsa_hash().await.map_err(|e| AppError::Ssh(e.to_string()))?.flatten();
    for id in identities {
        let key = match id {
            russh::keys::agent::AgentIdentity::PublicKey { key, .. } => key,
            _ => continue,
        };
        match h.authenticate_publickey_with(user, key, hash, agent).await {
            Ok(r) if r.success() => return Ok(()),
            _ => continue,
        }
    }
    Err(AppError::Ssh("no key in the SSH agent was accepted by the server".into()))
}

pub fn expand_home(path: &str) -> String {
    if let Some(rest) = path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        let home = std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).unwrap_or_default();
        return std::path::Path::new(&home).join(rest).to_string_lossy().into_owned();
    }
    path.to_string()
}

/// Opens an interactive shell on an authenticated connection and pumps data
/// between the channel and the frontend until either side closes.
pub async fn start_shell(
    handle: std::sync::Arc<SshHandle>,
    jumps: Vec<SshHandle>,
    opts: ShellOptions,
    sink: OutputSink,
) -> AppResult<mpsc::UnboundedSender<TermInput>> {
    let ssh = |e: russh::Error| AppError::Ssh(e.to_string());
    let mut channel = handle.channel_open_session().await.map_err(ssh)?;
    for (k, v) in &opts.env {
        // Servers commonly restrict accepted variables (AcceptEnv); ignore refusals.
        let _ = channel.set_env(false, k.as_str(), v.as_str()).await;
    }
    if opts.agent_forwarding {
        // Best effort: servers may refuse (AllowAgentForwarding no).
        let _ = channel.agent_forward(false).await;
    }
    if let Some(x11) = &opts.x11 {
        channel
            .request_x11(true, false, super::x11::AUTH_PROTO, x11.fake_cookie_hex(), x11.display().screen())
            .await
            .map_err(ssh)?;
        // The server replies Success/Failure; a refusal (X11Forwarding no,
        // no xauth there) is reported in the terminal but is not fatal.
        loop {
            match channel.wait().await {
                Some(ChannelMsg::Success) => break,
                Some(ChannelMsg::Failure) => {
                    sink(TerminalEvent::Data {
                        data: "\x1b[33mNexTerm: the server refused X11 forwarding (X11Forwarding no, or xauth is not installed there).\x1b[0m\r\n".into(),
                    });
                    break;
                }
                Some(_) => continue,
                None => return Err(AppError::Ssh("channel closed during X11 setup".into())),
            }
        }
    }
    channel.request_pty(false, &opts.term, opts.cols as u32, opts.rows as u32, 0, 0, &[]).await.map_err(ssh)?;
    channel.request_shell(true).await.map_err(ssh)?;
    if let Some(cmd) = &opts.startup_command {
        // Sent exactly once, at session start — never replayed on reconnect.
        let mut line = cmd.clone().into_bytes();
        line.push(b'\n');
        channel.data_bytes(line).await.map_err(ssh)?;
    }
    sink(TerminalEvent::Status { status: ConnectionStatus::Connected, message: None });

    let (tx, mut rx) = mpsc::unbounded_channel::<TermInput>();
    tokio::spawn(async move {
        let mut channel = channel;
        let mut dec = Utf8Decoder::default();
        let mut exit_code: Option<i32> = None;
        loop {
            tokio::select! {
                msg = channel.wait() => match msg {
                    Some(ChannelMsg::Data { data }) | Some(ChannelMsg::ExtendedData { data, .. }) => {
                        let s = dec.decode(&data);
                        if !s.is_empty() {
                            sink(TerminalEvent::Data { data: s });
                        }
                    }
                    Some(ChannelMsg::ExitStatus { exit_status }) => exit_code = Some(exit_status as i32),
                    // EOF comes before the exit status: keep reading until the channel closes.
                    Some(ChannelMsg::Eof) => {}
                    Some(ChannelMsg::Close) | None => break,
                    Some(_) => {}
                },
                input = rx.recv() => match input {
                    Some(TermInput::Data(d)) => {
                        if channel.data_bytes(d).await.is_err() { break; }
                    }
                    Some(TermInput::Resize { cols, rows }) => {
                        let _ = channel.window_change(cols as u32, rows as u32, 0, 0).await;
                    }
                    Some(TermInput::Close) | None => {
                        let _ = channel.close().await;
                        break;
                    }
                }
            }
        }
        let _ = handle.disconnect(russh::Disconnect::ByApplication, "", "en").await;
        // Tear the chain down from the target back to the first hop.
        for j in jumps.into_iter().rev() {
            let _ = j.disconnect(russh::Disconnect::ByApplication, "", "en").await;
        }
        sink(TerminalEvent::Exit { code: exit_code });
    });
    Ok(tx)
}

/// Runs a single non-interactive command and returns (exit status, stdout+stderr).
pub async fn exec(handle: &SshHandle, command: &str, max_output: usize) -> AppResult<(Option<u32>, String)> {
    let ssh = |e: russh::Error| AppError::Ssh(e.to_string());
    let mut channel = handle.channel_open_session().await.map_err(ssh)?;
    channel.exec(true, command).await.map_err(ssh)?;
    let mut out = Vec::new();
    let mut code = None;
    while let Some(msg) = channel.wait().await {
        match msg {
            ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. } => {
                if out.len() < max_output {
                    out.extend_from_slice(&data[..data.len().min(max_output - out.len())]);
                }
            }
            ChannelMsg::ExitStatus { exit_status } => code = Some(exit_status),
            ChannelMsg::Close => break,
            _ => {}
        }
    }
    Ok((code, String::from_utf8_lossy(&out).into_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expand_home_only_touches_tilde_prefix() {
        assert_eq!(expand_home("/etc/key"), "/etc/key");
        assert!(!expand_home("~/.ssh/id_ed25519").starts_with('~'));
    }

    #[test]
    fn auth_debug_never_shows_secret() {
        let s = format!("{:?}", SshAuth::Password("hunter2".into()));
        assert!(!s.contains("hunter2"));
        let s = format!("{:?}", SshAuth::Key { path: "/k".into(), passphrase: Some("pp".into()) });
        assert!(!s.contains("pp"));
    }
}
