//! Reads a MobaXterm `.mobaconf` export so a user can import their own saved
//! sessions, folders and (with the master password) passwords into NexTerm.
//!
//! The file is a Windows INI: `[Section]` headers and `Key=Value` lines, CRLF,
//! sometimes a UTF-8 BOM. Only a few sections matter:
//!
//! * `[Bookmarks]`, `[Bookmarks_1]`, … — one folder of sessions each. `SubRep`
//!   is the folder path (back-slash separated, may be empty for the root);
//!   `ImgNum` is its icon. Every other line is a session: the key is the display
//!   name and the value encodes the connection as
//!   `#<icon>#<type>%<host>%<port>%<user>%…`.
//! * `[Passwords]` — encrypted session passwords, keyed by an entry like
//!   `user@host` or `proto:port@host` (see [`entry_user_host`]).
//! * `[Misc] SessionP` — the seed used by the no-master substitution cipher.
//!
//! Nothing in the file is executed. Values are treated as data only.

pub mod crypt;

use crate::models::Protocol;
use std::collections::BTreeMap;

/// A session found in a `[Bookmarks*]` section, already mapped to NexTerm terms.
#[derive(Debug, Clone, PartialEq)]
pub struct MobaSession {
    /// Folder path using `/` separators (empty for the root).
    pub folder: String,
    pub name: String,
    pub protocol: Option<Protocol>,
    /// The raw MobaXterm session type number, for diagnostics.
    pub type_raw: u32,
    pub host: String,
    pub port: Option<u16>,
    pub username: Option<String>,
    /// Settings present but not imported (shown to the user).
    pub unsupported: Vec<String>,
}

/// The useful contents of a `.mobaconf` file.
#[derive(Debug, Default)]
pub struct MobaConfig {
    pub sessions: Vec<MobaSession>,
    /// `[Passwords]` entry name → encrypted value (still encrypted).
    pub passwords: BTreeMap<String, String>,
    /// `[Misc] SessionP`, if present.
    pub session_p: Option<String>,
}

/// Maps a MobaXterm session type number to a NexTerm protocol. `None` means the
/// protocol is not supported (the session is still listed, with a note).
fn protocol_for(type_raw: u32) -> Option<Protocol> {
    match type_raw {
        0 => Some(Protocol::Ssh),
        1 => Some(Protocol::Telnet),
        4 => Some(Protocol::Rdp),
        5 => Some(Protocol::Vnc),
        6 => Some(Protocol::Ftp),
        7 => Some(Protocol::Sftp),
        8 => Some(Protocol::Serial),
        12 => Some(Protocol::Ssh),            // Mosh runs over SSH
        13 => Some(Protocol::S3),             // AWS S3 (and S3-compatible)
        9 | 10 | 14 => Some(Protocol::Local), // File / Shell / WSL
        // Rlogin is intentionally left unmapped: NexTerm supports the protocol
        // (Protocol::Rlogin), but MobaXterm's numeric session-type code for it
        // could not be verified. The reverse-engineered `.mxtsessions` format
        // (see the type order 0=SSH, 1=Telnet, 2=Rsh, 3=Xdmcp, 4=RDP, 5=VNC,
        // 6=FTP, 7=SFTP, 8=Serial, 9=File, 10=Shell, 11=Browser, 12=Mosh,
        // 13=Aws S3, 14=WSL) has no slot for Rlogin, so guessing a code risks
        // mis-importing another session type. Rlogin sessions are therefore
        // listed-but-skipped (like Rsh/Xdmcp) until a real value is confirmed.
        _ => None, // Rsh, Rlogin, Xdmcp, Browser, …
    }
}

fn type_label(type_raw: u32) -> &'static str {
    match type_raw {
        2 => "Rsh",
        3 => "Xdmcp",
        11 => "Browser",
        _ => "this session type",
    }
}

/// Splits a `[Bookmarks*]` session value into its `%`-separated fields, after
/// the leading `#icon#type` token. Returns `(type_raw, fields)`.
fn parse_value(value: &str) -> Option<(u32, Vec<&str>)> {
    let value = value.trim();
    let mut parts = value.split('%');
    let head = parts.next()?; // "#icon#type"
    let type_raw = head.rsplit('#').next()?.parse::<u32>().ok()?;
    Some((type_raw, parts.collect()))
}

/// Normalizes a `[Passwords]` entry name into `(user, host)` for matching.
/// Handles `user@host`, `proto:port@user@host` and `proto:user@host` shapes by
/// taking the text after the last `@` as the host and, from the remainder, the
/// text after the last `:` as the user.
pub fn entry_user_host(entry: &str) -> Option<(String, String)> {
    let (left, host) = entry.rsplit_once('@')?;
    if host.is_empty() {
        return None;
    }
    let user = left.rsplit(':').next().unwrap_or(left);
    Some((user.to_string(), host.to_string()))
}

fn strip_bom(s: &str) -> &str {
    s.strip_prefix('\u{feff}').unwrap_or(s)
}

/// Parses the whole file. Never fails: unknown sections and malformed lines are
/// skipped so a slightly different export still imports what it can.
pub fn parse(text: &str) -> MobaConfig {
    let mut cfg = MobaConfig::default();
    let mut section = String::new();
    let mut sub_rep = String::new();

    for raw in strip_bom(text).lines() {
        let line = raw.trim_end_matches('\r');
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(name) = trimmed.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            section = name.to_string();
            sub_rep = String::new();
            continue;
        }
        let Some((key, value)) = line.split_once('=') else { continue };
        let key = key.trim();

        if section == "Misc" {
            if key == "SessionP" {
                cfg.session_p = Some(value.trim().to_string());
            }
            continue;
        }
        if section == "Passwords" {
            cfg.passwords.insert(key.to_string(), value.trim().to_string());
            continue;
        }
        if section == "Bookmarks" || section.starts_with("Bookmarks_") {
            match key {
                "SubRep" => sub_rep = value.trim().replace('\\', "/"),
                "ImgNum" => {}
                _ => {
                    if let Some(s) = build_session(&sub_rep, key, value) {
                        cfg.sessions.push(s);
                    }
                }
            }
        }
    }
    cfg
}

fn build_session(folder: &str, name: &str, value: &str) -> Option<MobaSession> {
    let (type_raw, fields) = parse_value(value)?;
    let protocol = protocol_for(type_raw);
    let host = fields.first().map(|s| s.trim().to_string()).unwrap_or_default();
    let port = fields.get(1).and_then(|s| s.trim().parse::<u16>().ok()).filter(|p| *p != 0);
    let username = fields.get(2).map(|s| s.trim()).filter(|s| !s.is_empty()).map(str::to_string);

    let mut unsupported = Vec::new();
    if protocol.is_none() {
        unsupported.push(format!("{} is not supported by NexTerm", type_label(type_raw)));
    }
    if type_raw == 12 {
        unsupported.push("Mosh option".into());
    }

    Some(MobaSession {
        folder: folder.to_string(),
        name: name.trim().to_string(),
        protocol,
        type_raw,
        host,
        port,
        username,
        unsupported,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // Synthetic sample (not a real export): dummy hosts and an opaque password
    // placeholder, so no captured configuration or value lives in the source.
    const SAMPLE: &str = "\u{feff}[Misc]\r\nSessionP=0000000000\r\n[Bookmarks]\r\nSubRep=\r\nImgNum=42\r\nWeb server= #91#0%192.0.2.10%22%deploy%%-1%-1%%%%%0#\r\n[Bookmarks_1]\r\nSubRep=Pro\\Infra\r\nImgNum=41\r\nGateway= #91#4%192.0.2.1%3389%administrator%\r\nLegacy= #91#6%ftp.example.com%21%anon%\r\n[Passwords]\r\ndeploy@192.0.2.10=PLACEHOLDER\r\n";

    #[test]
    fn protocol_for_known_types() {
        assert_eq!(protocol_for(0), Some(Protocol::Ssh));
        assert_eq!(protocol_for(6), Some(Protocol::Ftp));
        assert_eq!(protocol_for(7), Some(Protocol::Sftp));
        assert_eq!(protocol_for(13), Some(Protocol::S3)); // AWS S3
        assert_eq!(protocol_for(3), None); // Xdmcp still unsupported
    }

    #[test]
    fn parses_sessions_and_folders() {
        let cfg = parse(SAMPLE);
        assert_eq!(cfg.session_p.as_deref(), Some("0000000000"));
        assert_eq!(cfg.sessions.len(), 3);

        let ssh = &cfg.sessions[0];
        assert_eq!(ssh.name, "Web server");
        assert_eq!(ssh.folder, "");
        assert_eq!(ssh.protocol, Some(Protocol::Ssh));
        assert_eq!(ssh.host, "192.0.2.10");
        assert_eq!(ssh.port, Some(22));
        assert_eq!(ssh.username.as_deref(), Some("deploy"));

        let rdp = &cfg.sessions[1];
        assert_eq!(rdp.folder, "Pro/Infra");
        assert_eq!(rdp.protocol, Some(Protocol::Rdp));
        assert_eq!(rdp.port, Some(3389));

        let ftp = &cfg.sessions[2];
        assert_eq!(ftp.protocol, Some(Protocol::Ftp));
        assert_eq!(ftp.host, "ftp.example.com");
        assert_eq!(ftp.port, Some(21));
        assert_eq!(ftp.username.as_deref(), Some("anon"));
        assert!(ftp.unsupported.is_empty());
    }

    #[test]
    fn password_entry_is_captured_and_matchable() {
        let cfg = parse(SAMPLE);
        assert_eq!(cfg.passwords.len(), 1);
        let (entry, _) = cfg.passwords.iter().next().unwrap();
        assert_eq!(entry_user_host(entry), Some(("deploy".into(), "192.0.2.10".into())));
    }

    #[test]
    fn entry_user_host_shapes() {
        assert_eq!(entry_user_host("root@host"), Some(("root".into(), "host".into())));
        assert_eq!(entry_user_host("ssh22:root@10.0.0.1"), Some(("root".into(), "10.0.0.1".into())));
        assert_eq!(entry_user_host("nope"), None);
    }
}
