//! RDP sessions through the platform's native client.
//!
//! NexTerm does not re-implement RDP. It launches FreeRDP (`sdl-freerdp3`,
//! `xfreerdp3`, `xfreerdp`, `wlfreerdp`) when installed, or the system client
//! (`mstsc.exe` on Windows, the default `.rdp` handler on macOS), and tracks
//! the process. Passwords are passed to FreeRDP on standard input, never on
//! the command line; `mstsc` asks for them in its own secure dialog.

pub mod embedded;

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::oneshot;

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ClientKind {
    FreeRdp3,
    FreeRdp2,
    Mstsc,
    MacOpen,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RdpClient {
    pub kind: ClientKind,
    pub path: PathBuf,
    pub name: String,
}

/// Finds the native client to use on this machine.
pub fn find_client() -> Option<RdpClient> {
    let freerdp3 = ["sdl-freerdp3", "xfreerdp3", "sdl-freerdp", "wfreerdp"];
    let freerdp2 = ["xfreerdp", "wlfreerdp"];
    for name in freerdp3 {
        if let Ok(path) = which::which(name) {
            return Some(RdpClient { kind: ClientKind::FreeRdp3, path, name: name.into() });
        }
    }
    for name in freerdp2 {
        if let Ok(path) = which::which(name) {
            return Some(RdpClient { kind: ClientKind::FreeRdp2, path, name: name.into() });
        }
    }
    if cfg!(windows) {
        if let Ok(path) = which::which("mstsc.exe") {
            return Some(RdpClient { kind: ClientKind::Mstsc, path, name: "Remote Desktop Connection (mstsc)".into() });
        }
    }
    if cfg!(target_os = "macos") {
        return Some(RdpClient {
            kind: ClientKind::MacOpen,
            path: "/usr/bin/open".into(),
            name: "default RDP app".into(),
        });
    }
    None
}

#[derive(Debug, Clone, Default)]
pub struct RdpParams {
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    pub domain: Option<String>,
    /// "WIDTHxHEIGHT", "fullscreen" or empty for the client default.
    pub resolution: Option<String>,
    pub clipboard: bool,
    pub multimon: bool,
}

fn clean(v: &str, what: &str) -> AppResult<String> {
    if v.chars().any(|c| c.is_control()) {
        return Err(AppError::Validation(format!("{what} contains control characters")));
    }
    Ok(v.trim().to_string())
}

impl RdpParams {
    pub fn validate(&self) -> AppResult<()> {
        if self.host.is_empty() || !self.host.chars().all(|c| c.is_ascii_alphanumeric() || "._-:[]".contains(c)) {
            return Err(AppError::Validation(format!("'{}' is not a valid host name or address", self.host)));
        }
        if let Some(u) = &self.username {
            clean(u, "user name")?;
            if u.starts_with('/') || u.starts_with('+') || u.starts_with('-') {
                return Err(AppError::Validation("user name cannot start with '/', '+' or '-'".into()));
            }
        }
        if let Some(d) = &self.domain {
            clean(d, "domain")?;
            if d.starts_with('/') || d.starts_with('+') || d.starts_with('-') {
                return Err(AppError::Validation("domain cannot start with '/', '+' or '-'".into()));
            }
        }
        self.size()?;
        Ok(())
    }

    fn fullscreen(&self) -> bool {
        self.resolution.as_deref().is_some_and(|r| r.eq_ignore_ascii_case("fullscreen"))
    }

    fn size(&self) -> AppResult<Option<(u32, u32)>> {
        match self.resolution.as_deref().map(str::trim) {
            None | Some("") => Ok(None),
            Some(r) if r.eq_ignore_ascii_case("fullscreen") => Ok(None),
            Some(r) => {
                let (w, h) = r
                    .split_once(['x', 'X'])
                    .and_then(|(w, h)| Some((w.trim().parse::<u32>().ok()?, h.trim().parse::<u32>().ok()?)))
                    .ok_or_else(|| AppError::Validation(format!("resolution '{r}' must look like 1920x1080")))?;
                if !(200..=8192).contains(&w) || !(200..=8192).contains(&h) {
                    return Err(AppError::Validation("resolution must be between 200 and 8192 pixels".into()));
                }
                Ok(Some((w, h)))
            }
        }
    }

    fn address(&self) -> String {
        if self.host.contains(':') && !self.host.starts_with('[') {
            format!("[{}]:{}", self.host, self.port)
        } else {
            format!("{}:{}", self.host, self.port)
        }
    }
}

/// FreeRDP command-line arguments. Each value is a separate argument; no
/// shell is involved. The password is never part of the arguments.
pub fn freerdp_args(kind: ClientKind, p: &RdpParams, password_on_stdin: bool) -> AppResult<Vec<String>> {
    p.validate()?;
    let mut a = vec![format!("/v:{}", p.address())];
    if let Some(u) = p.username.as_deref().filter(|u| !u.is_empty()) {
        a.push(format!("/u:{u}"));
    }
    if let Some(d) = p.domain.as_deref().filter(|d| !d.is_empty()) {
        a.push(format!("/d:{d}"));
    }
    if p.fullscreen() {
        a.push("/f".into());
    } else if let Some((w, h)) = p.size()? {
        a.push(format!("/size:{w}x{h}"));
    } else {
        a.push("/dynamic-resolution".into());
    }
    if p.clipboard {
        a.push("+clipboard".into());
    }
    if p.multimon {
        a.push("/multimon".into());
    }
    a.push("/title:NexTerm RDP".into());
    if password_on_stdin {
        a.push(if kind == ClientKind::FreeRdp3 { "/from-stdin:force".into() } else { "/from-stdin".into() });
    }
    Ok(a)
}

/// Contents of a `.rdp` connection file (mstsc, macOS clients). No password.
pub fn rdp_file(p: &RdpParams) -> AppResult<String> {
    p.validate()?;
    let mut lines = vec![format!("full address:s:{}", p.address())];
    if let Some(u) = p.username.as_deref().filter(|u| !u.is_empty()) {
        let user = match p.domain.as_deref().filter(|d| !d.is_empty()) {
            Some(d) => format!("{d}\\{u}"),
            None => u.to_string(),
        };
        lines.push(format!("username:s:{user}"));
    }
    if p.fullscreen() {
        lines.push("screen mode id:i:2".into());
    } else if let Some((w, h)) = p.size()? {
        lines.push("screen mode id:i:1".into());
        lines.push(format!("desktopwidth:i:{w}"));
        lines.push(format!("desktopheight:i:{h}"));
    } else {
        lines.push("screen mode id:i:1".into());
        lines.push("dynamic resolution:i:1".into());
    }
    lines.push(format!("redirectclipboard:i:{}", p.clipboard as u8));
    lines.push(format!("use multimon:i:{}", p.multimon as u8));
    lines.push("prompt for credentials:i:1".into());
    lines.push("authentication level:i:2".into());
    Ok(lines.join("\r\n") + "\r\n")
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "state")]
pub enum RdpEvent {
    Running { pid: Option<u32> },
    Output { line: String },
    Exited { code: Option<i32>, message: Option<String> },
}

struct Running {
    kill: Option<oneshot::Sender<()>>,
}

#[derive(Default, Clone)]
pub struct RdpManager {
    inner: Arc<Mutex<HashMap<String, Running>>>,
}

/// Lines from the client's output that may contain secrets are dropped.
fn safe_line(line: &str) -> Option<String> {
    let lower = line.to_ascii_lowercase();
    if lower.contains("password") || lower.contains("/p:") {
        return None;
    }
    Some(line.chars().take(400).collect())
}

impl RdpManager {
    /// Launches `program args`, writes `stdin_secret` (if any) followed by a
    /// newline to its standard input, and reports its lifecycle through `on_event`.
    /// `on_exit` runs when the process ends (to close tunnels, delete files).
    pub fn launch(
        &self,
        id: String,
        program: &Path,
        args: Vec<String>,
        stdin_secret: Option<String>,
        on_event: impl Fn(RdpEvent) + Send + Sync + 'static,
        on_exit: impl FnOnce() + Send + 'static,
    ) -> AppResult<()> {
        let mut cmd = Command::new(program);
        cmd.args(&args)
            .stdin(if stdin_secret.is_some() { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child =
            cmd.spawn().map_err(|e| AppError::RemoteDesktop(format!("cannot start {}: {e}", program.display())))?;
        if let (Some(secret), Some(mut stdin)) = (stdin_secret, child.stdin.take()) {
            tokio::spawn(async move {
                let mut data = secret.into_bytes();
                data.push(b'\n');
                let _ = stdin.write_all(&data).await;
                let _ = stdin.flush().await;
                data.fill(0);
            });
        }
        let on_event = Arc::new(on_event);
        on_event(RdpEvent::Running { pid: child.id() });
        let tail = Arc::new(Mutex::new(VecDeque::<String>::new()));
        for out in [
            child.stdout.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Send + Unpin>),
            child.stderr.take().map(|s| Box::new(s) as _),
        ]
        .into_iter()
        .flatten()
        {
            let ev = on_event.clone();
            let tail = tail.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(out).lines();
                while let Ok(Some(l)) = lines.next_line().await {
                    if let Some(l) = safe_line(&l) {
                        let mut t = tail.lock().unwrap();
                        t.push_back(l.clone());
                        if t.len() > 20 {
                            t.pop_front();
                        }
                        drop(t);
                        ev(RdpEvent::Output { line: l });
                    }
                }
            });
        }
        let (kill_tx, kill_rx) = oneshot::channel();
        self.inner.lock().unwrap().insert(id.clone(), Running { kill: Some(kill_tx) });
        let inner = self.inner.clone();
        tokio::spawn(async move {
            let status = tokio::select! {
                s = child.wait() => s.ok(),
                _ = kill_rx => {
                    let _ = child.kill().await;
                    None
                }
            };
            inner.lock().unwrap().remove(&id);
            let code = status.and_then(|s| s.code());
            let message = match code {
                Some(0) | None => None,
                Some(c) => {
                    let last =
                        tail.lock().unwrap().iter().rev().find(|l| l.contains("ERROR") || l.contains("error")).cloned();
                    Some(last.unwrap_or_else(|| format!("the RDP client exited with code {c}")))
                }
            };
            on_exit();
            on_event(RdpEvent::Exited { code, message });
        });
        Ok(())
    }

    pub fn stop(&self, id: &str) -> bool {
        if let Some(r) = self.inner.lock().unwrap().get_mut(id) {
            if let Some(k) = r.kill.take() {
                let _ = k.send(());
                return true;
            }
        }
        false
    }

    pub fn stop_all(&self) {
        for r in self.inner.lock().unwrap().values_mut() {
            if let Some(k) = r.kill.take() {
                let _ = k.send(());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params() -> RdpParams {
        RdpParams {
            host: "win.lan".into(),
            port: 3389,
            username: Some("admin".into()),
            domain: Some("CORP".into()),
            resolution: Some("1600x900".into()),
            clipboard: true,
            multimon: false,
        }
    }

    #[test]
    fn freerdp_arguments() {
        let a = freerdp_args(ClientKind::FreeRdp3, &params(), true).unwrap();
        assert_eq!(
            a,
            [
                "/v:win.lan:3389",
                "/u:admin",
                "/d:CORP",
                "/size:1600x900",
                "+clipboard",
                "/title:NexTerm RDP",
                "/from-stdin:force"
            ]
        );
        let mut p = params();
        p.resolution = Some("fullscreen".into());
        p.host = "fe80::1".into();
        let a = freerdp_args(ClientKind::FreeRdp2, &p, false).unwrap();
        assert!(a.contains(&"/f".to_string()));
        assert_eq!(a[0], "/v:[fe80::1]:3389");
        assert!(!a.iter().any(|x| x.starts_with("/from-stdin")));
    }

    #[test]
    fn rejects_injection() {
        let mut p = params();
        p.username = Some("/p:secret".into());
        assert!(freerdp_args(ClientKind::FreeRdp3, &p, false).is_err());
        let mut p = params();
        p.host = "a b".into();
        assert!(p.validate().is_err());
        let mut p = params();
        p.domain = Some("CORP\nfull address:s:evil".into());
        assert!(rdp_file(&p).is_err());
        let mut p = params();
        p.resolution = Some("99999x1".into());
        assert!(p.validate().is_err());
    }

    #[test]
    fn rdp_file_has_no_password() {
        let f = rdp_file(&params()).unwrap();
        assert!(f.contains("full address:s:win.lan:3389\r\n"));
        assert!(f.contains("username:s:CORP\\admin"));
        assert!(f.contains("desktopwidth:i:1600"));
        assert!(!f.to_lowercase().contains("password"));
    }

    #[test]
    fn output_filter_drops_secrets() {
        assert!(safe_line("Password: hunter2").is_none());
        assert_eq!(safe_line("[ERROR] connect failed").unwrap(), "[ERROR] connect failed");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn launches_client_and_feeds_password_on_stdin() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("out.txt");
        let script = dir.path().join("fake-freerdp");
        std::fs::write(
            &script,
            format!("#!/bin/sh\nread pw\necho \"args=$* pw=$pw\" > {}\necho started\nexit 3\n", out.display()),
        )
        .unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let mgr = RdpManager::default();
        let events = Arc::new(Mutex::new(Vec::new()));
        let ev = events.clone();
        let (done_tx, done_rx) = oneshot::channel();
        let args = freerdp_args(ClientKind::FreeRdp3, &params(), true).unwrap();
        mgr.launch(
            "r1".into(),
            &script,
            args,
            Some("s3cret".into()),
            move |e| ev.lock().unwrap().push(e),
            move || {
                let _ = done_tx.send(());
            },
        )
        .unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(10), done_rx).await.unwrap().unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        let written = std::fs::read_to_string(&out).unwrap();
        assert!(written.contains("pw=s3cret"));
        assert!(written.contains("/v:win.lan:3389"));
        assert!(!written.split("pw=").next().unwrap().contains("s3cret"), "password must not be in the arguments");
        let ev = events.lock().unwrap();
        assert!(matches!(ev.first(), Some(RdpEvent::Running { .. })));
        assert!(matches!(ev.last(), Some(RdpEvent::Exited { code: Some(3), .. })));
    }
}
