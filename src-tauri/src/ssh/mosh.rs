//! Mosh: NexTerm logs in over SSH (with its own host-key check and vault),
//! starts `mosh-server` there, then runs the local `mosh-client` in a
//! pseudo-terminal. The SSH connection is closed once the server has
//! answered: Mosh then talks UDP directly to the server.
//!
//! The session key travels only through the child's `MOSH_KEY` environment
//! variable, as with the official `mosh` wrapper; it is never logged.

use std::path::PathBuf;

use crate::error::{AppError, AppResult};

/// Fixed commands: no user value is interpolated. `-s` binds to the address
/// the SSH connection arrived on, `-c 256` advertises 256 colours. Mosh
/// needs a UTF-8 locale on the server: en_US.UTF-8 first (macOS, most
/// distributions), then C.UTF-8 (minimal Debian/Ubuntu images).
pub const SERVER_COMMANDS: [&str; 2] = [
    "mosh-server new -s -c 256 -l LANG=en_US.UTF-8 -l LC_ALL=en_US.UTF-8",
    "mosh-server new -s -c 256 -l LANG=C.UTF-8 -l LC_ALL=C.UTF-8",
];

pub struct MoshConnect {
    pub port: u16,
    pub key: String,
}

impl std::fmt::Debug for MoshConnect {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MoshConnect").field("port", &self.port).field("key", &"<redacted>").finish()
    }
}

/// Finds `MOSH CONNECT <port> <key>` in mosh-server's output.
pub fn parse_connect(out: &str) -> Option<MoshConnect> {
    out.lines().find_map(|l| {
        let rest = l.trim().strip_prefix("MOSH CONNECT ")?;
        let mut it = rest.split_whitespace();
        let port: u16 = it.next()?.parse().ok()?;
        let key = it.next()?;
        // Keys are 22 characters of base64 (128 bits).
        if port == 0 || key.len() != 22 || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '/') {
            return None;
        }
        Some(MoshConnect { port, key: key.to_string() })
    })
}

/// Explains a mosh-server failure from its output.
pub fn server_error(code: Option<u32>, out: &str) -> AppError {
    if code == Some(127) || out.contains("not found") {
        return AppError::Ssh("mosh-server is not installed on this server (install the 'mosh' package there)".into());
    }
    let tail: String = out.lines().rev().take(3).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" ");
    AppError::Ssh(format!(
        "mosh-server did not start{}",
        if tail.is_empty() { String::new() } else { format!(": {tail}") }
    ))
}

/// Starts mosh-server over an authenticated SSH connection.
pub async fn start_server(handle: &super::SshHandle) -> AppResult<MoshConnect> {
    let mut last = None;
    for cmd in SERVER_COMMANDS {
        let (code, out) = super::exec(handle, cmd, 64 * 1024).await?;
        if let Some(c) = parse_connect(&out) {
            return Ok(c);
        }
        let locale_problem = out.contains("locale") || out.contains("UTF-8");
        last = Some(server_error(code, &out));
        if !locale_problem {
            break;
        }
    }
    Err(last.unwrap_or_else(|| AppError::Ssh("mosh-server did not start".into())))
}

/// mosh-client refuses to run without a UTF-8 locale, and apps started from
/// a desktop often have none (macOS GUI apps get no LANG at all). Adds one
/// only when the current environment has no UTF-8 charset.
pub fn client_locale_env() -> Vec<(String, String)> {
    let utf8 = ["LC_ALL", "LC_CTYPE", "LANG"]
        .iter()
        .find_map(|k| std::env::var(k).ok().filter(|v| !v.is_empty()))
        .map(|v| v.to_uppercase().replace('-', "").contains("UTF8"))
        .unwrap_or(false);
    if utf8 {
        return vec![];
    }
    let loc = if cfg!(target_os = "macos") { "en_US.UTF-8" } else { "C.UTF-8" };
    vec![("LC_ALL".into(), loc.into()), ("LANG".into(), loc.into())]
}

/// The local `mosh-client` program, searched in PATH (and the usual
/// Homebrew prefixes, which GUI apps on macOS do not have in PATH).
pub fn find_client() -> AppResult<PathBuf> {
    let name = if cfg!(windows) { "mosh-client.exe" } else { "mosh-client" };
    let mut dirs: Vec<PathBuf> =
        std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].iter().map(PathBuf::from));
    dirs.into_iter().map(|d| d.join(name)).find(|p| p.is_file()).ok_or_else(|| {
        AppError::Validation(if cfg!(windows) {
            "Mosh needs mosh-client.exe, which has no official Windows build. Put a mosh-client.exe (for example from \
             a Cygwin or MSYS2 build) in your PATH, or use SSH."
                .into()
        } else if cfg!(target_os = "macos") {
            "Mosh needs mosh-client on this Mac: install it with 'brew install mosh'.".into()
        } else {
            "Mosh needs mosh-client on this computer: install the 'mosh' package.".into()
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_connect_line() {
        let out = "\r\nMOSH CONNECT 60001 AbCdEfGhIjKlMnOpQrStUv\r\n\nmosh-server (mosh 1.4.0) [build mosh 1.4.0]\n";
        let c = parse_connect(out).unwrap();
        assert_eq!(c.port, 60001);
        assert_eq!(c.key, "AbCdEfGhIjKlMnOpQrStUv");
        assert!(!format!("{c:?}").contains("AbCd"));
        assert!(parse_connect("MOSH CONNECT 0 AbCdEfGhIjKlMnOpQrStUv").is_none());
        assert!(parse_connect("MOSH CONNECT 60001 short").is_none());
        assert!(parse_connect("MOSH CONNECT 60001 AbCdEfGhIjKlMnOpQr;tUv").is_none());
        assert!(parse_connect("nothing here").is_none());
    }

    #[test]
    fn explains_missing_server() {
        let e = server_error(Some(127), "bash: mosh-server: command not found");
        assert!(e.to_string().contains("not installed"));
    }
}
