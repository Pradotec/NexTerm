//! Reads a PuTTY registry export (`.reg`) so a user can import their saved
//! PuTTY sessions into NexTerm.
//!
//! PuTTY stores each saved session in the Windows registry under
//! `HKCU\Software\SimonTatham\PuTTY\Sessions\<name>`. Exported with
//! `regedit /e` (or "Export" from the registry editor) this becomes a `.reg`
//! text file: a header line, then one block per session:
//!
//! ```text
//! Windows Registry Editor Version 5.00
//!
//! [HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\My%20Server]
//! "HostName"="192.0.2.10"
//! "PortNumber"=dword:00000016
//! "UserName"="deploy"
//! "Protocol"="ssh"
//! "PublicKeyFile"="C:\\keys\\id.ppk"
//! "Compression"=dword:00000001
//! ```
//!
//! The session name after the last backslash is PuTTY-escaped (`mungestr`):
//! unsafe bytes are written as `%XX`, so `My Server` is `My%20Server`. Values
//! are either quoted strings (with `\\`, `\"` escapes) or `dword:` hex numbers.
//!
//! Only `.reg` exports are supported — a live registry is not read, and `.ppk`
//! private keys are never parsed or decrypted (a referenced key file is kept as
//! a path and the user is told to add it separately). Nothing is executed;
//! every value is treated as data.

use crate::models::Protocol;

/// A PuTTY saved session, mapped to NexTerm terms. Pure data — no I/O.
#[derive(Debug, Clone, PartialEq)]
pub struct PuttySession {
    /// Display name, PuTTY-unescaped (e.g. `My Server`).
    pub name: String,
    /// NexTerm protocol. `None` means the PuTTY protocol has no NexTerm
    /// equivalent (listed with a note, not importable).
    pub protocol: Option<Protocol>,
    /// The raw PuTTY `Protocol` value, for diagnostics (e.g. `raw`, `ssh`).
    pub protocol_raw: String,
    pub host: String,
    pub port: Option<u16>,
    pub username: Option<String>,
    /// `PublicKeyFile` (a `.ppk` path), kept verbatim. The key itself is never
    /// imported — the user must add it in the key manager.
    pub private_key_path: Option<String>,
    /// `Compression` was enabled for this session.
    pub compression: bool,
    /// `SerialLine` (e.g. `COM3` / `/dev/ttyUSB0`) for serial sessions.
    pub serial_line: Option<String>,
    /// Settings present but not imported (shown to the user).
    pub unsupported: Vec<String>,
}

/// Maps a PuTTY `Protocol` value to a NexTerm protocol. `None` for protocols
/// NexTerm cannot represent (the caller lists them with a note).
fn protocol_for(raw: &str) -> Option<Protocol> {
    match raw.to_ascii_lowercase().as_str() {
        "ssh" => Some(Protocol::Ssh),
        "telnet" => Some(Protocol::Telnet),
        "rlogin" => Some(Protocol::Rlogin),
        "serial" => Some(Protocol::Serial),
        // "raw" (bare TCP) has no NexTerm equivalent; others are unknown.
        _ => None,
    }
}

/// Un-escapes a PuTTY `mungestr`-escaped session name: `%XX` → byte. Invalid
/// escapes are kept literally. PuTTY escapes as UTF-8 bytes, so decode as such.
fn unmunge(name: &str) -> String {
    let bytes = name.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Un-escapes a registry quoted-string value body (`\\` → `\`, `\"` → `"`).
fn unquote(body: &str) -> String {
    let mut out = String::with_capacity(body.len());
    let mut chars = body.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some(n) => out.push(n),
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Parses a `"Key"=value` registry line into `(key, RegValue)`.
enum RegValue {
    Str(String),
    Dword(u32),
}

fn parse_line(line: &str) -> Option<(String, RegValue)> {
    let line = line.trim();
    let rest = line.strip_prefix('"')?;
    let (key, rest) = rest.split_once('"')?;
    let rest = rest.trim_start();
    let rest = rest.strip_prefix('=')?.trim_start();
    if let Some(hex) = rest.strip_prefix("dword:") {
        let n = u32::from_str_radix(hex.trim(), 16).ok()?;
        return Some((key.to_string(), RegValue::Dword(n)));
    }
    // Quoted string. Take everything up to the final unescaped closing quote.
    let body = rest.strip_prefix('"')?;
    let body = body.strip_suffix('"').unwrap_or(body);
    Some((key.to_string(), RegValue::Str(unquote(body))))
}

/// The registry prefix that marks a PuTTY saved session block. Matched
/// case-insensitively; both `HKEY_CURRENT_USER` and `HKCU` are accepted.
fn session_name_from_header(header: &str) -> Option<String> {
    // header is the text inside `[...]`.
    let lower = header.to_ascii_lowercase();
    let marker = "software\\simontatham\\putty\\sessions\\";
    let idx = lower.find(marker)?;
    let name = &header[idx + marker.len()..];
    if name.is_empty() {
        return None;
    }
    Some(unmunge(name))
}

/// Parses a whole `.reg` export. Never fails: unknown keys and malformed lines
/// are skipped, so a slightly different export still imports what it can.
pub fn parse(text: &str) -> Vec<PuttySession> {
    let mut sessions = Vec::new();
    let mut current: Option<Builder> = None;

    for raw in text.lines() {
        let line = raw.trim_end_matches('\r');
        let trimmed = line.trim();
        if let Some(inner) = trimmed.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            if let Some(b) = current.take() {
                sessions.push(b.finish());
            }
            // A `[-HKEY...]` prefix marks a deletion; ignore it and any
            // non-session block (e.g. the top-level PuTTY key, SshHostKeys).
            let inner = inner.strip_prefix('-').unwrap_or(inner);
            current = session_name_from_header(inner).map(Builder::new);
            continue;
        }
        if let (Some(b), Some((key, value))) = (current.as_mut(), parse_line(line)) {
            b.apply(&key, value);
        }
    }
    if let Some(b) = current.take() {
        sessions.push(b.finish());
    }
    sessions
}

/// Accumulates the values of one session block before mapping.
struct Builder {
    name: String,
    protocol_raw: String,
    host: String,
    port: Option<u16>,
    username: Option<String>,
    private_key_path: Option<String>,
    compression: bool,
    proxy_method: Option<u32>,
    serial_line: Option<String>,
}

impl Builder {
    fn new(name: String) -> Self {
        Builder {
            name,
            protocol_raw: String::new(),
            host: String::new(),
            port: None,
            username: None,
            private_key_path: None,
            compression: false,
            proxy_method: None,
            serial_line: None,
        }
    }

    fn apply(&mut self, key: &str, value: RegValue) {
        match (key, value) {
            ("HostName", RegValue::Str(s)) => self.host = s.trim().to_string(),
            ("PortNumber", RegValue::Dword(n)) => self.port = u16::try_from(n).ok().filter(|p| *p != 0),
            ("UserName", RegValue::Str(s)) => {
                let s = s.trim();
                if !s.is_empty() {
                    self.username = Some(s.to_string());
                }
            }
            ("Protocol", RegValue::Str(s)) => self.protocol_raw = s.trim().to_string(),
            ("PublicKeyFile", RegValue::Str(s)) => {
                let s = s.trim();
                if !s.is_empty() {
                    self.private_key_path = Some(s.to_string());
                }
            }
            ("Compression", RegValue::Dword(n)) => self.compression = n != 0,
            ("ProxyMethod", RegValue::Dword(n)) => self.proxy_method = Some(n),
            ("SerialLine", RegValue::Str(s)) => {
                let s = s.trim();
                if !s.is_empty() {
                    self.serial_line = Some(s.to_string());
                }
            }
            _ => {}
        }
    }

    fn finish(self) -> PuttySession {
        let protocol_raw = if self.protocol_raw.is_empty() { "ssh".to_string() } else { self.protocol_raw };
        let protocol = protocol_for(&protocol_raw);
        let mut unsupported = Vec::new();
        if protocol.is_none() {
            unsupported.push(format!("protocol '{protocol_raw}' is not supported by NexTerm"));
        }
        // ProxyMethod 0 = none; anything else is a proxy we do not import.
        if matches!(self.proxy_method, Some(n) if n != 0) {
            unsupported.push("proxy settings".into());
        }
        if let Some(path) = &self.private_key_path {
            if path.to_ascii_lowercase().ends_with(".ppk") {
                unsupported.push("PuTTY .ppk key (add it in the key manager after import)".into());
            }
        }
        PuttySession {
            name: self.name,
            protocol,
            protocol_raw,
            host: self.host,
            port: self.port,
            username: self.username,
            private_key_path: self.private_key_path,
            compression: self.compression,
            serial_line: self.serial_line,
            unsupported,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Synthetic sample (not a real export): dummy hosts only.
    const SAMPLE: &str = "Windows Registry Editor Version 5.00\r\n\r\n\
[HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY]\r\n\
\"RandomSeedFile\"=\"C:\\\\putty.rnd\"\r\n\r\n\
[HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\Sessions\\Web%20Server]\r\n\
\"HostName\"=\"192.0.2.10\"\r\n\
\"PortNumber\"=dword:00000016\r\n\
\"UserName\"=\"deploy\"\r\n\
\"Protocol\"=\"ssh\"\r\n\
\"PublicKeyFile\"=\"C:\\\\keys\\\\id.ppk\"\r\n\
\"Compression\"=dword:00000001\r\n\r\n\
[HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\Sessions\\Old%20Box]\r\n\
\"HostName\"=\"10.0.0.9\"\r\n\
\"PortNumber\"=dword:00000017\r\n\
\"Protocol\"=\"telnet\"\r\n\
\"ProxyMethod\"=dword:00000001\r\n\r\n\
[HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\Sessions\\Bare]\r\n\
\"HostName\"=\"example.test\"\r\n\
\"Protocol\"=\"raw\"\r\n";

    #[test]
    fn protocol_mapping() {
        assert_eq!(protocol_for("ssh"), Some(Protocol::Ssh));
        assert_eq!(protocol_for("SSH"), Some(Protocol::Ssh));
        assert_eq!(protocol_for("telnet"), Some(Protocol::Telnet));
        assert_eq!(protocol_for("rlogin"), Some(Protocol::Rlogin));
        assert_eq!(protocol_for("serial"), Some(Protocol::Serial));
        assert_eq!(protocol_for("raw"), None);
        assert_eq!(protocol_for("adb"), None);
    }

    #[test]
    fn unmunge_decodes_percent_escapes() {
        assert_eq!(unmunge("My%20Server"), "My Server");
        assert_eq!(unmunge("plain"), "plain");
        assert_eq!(unmunge("a%2Fb"), "a/b");
        // Invalid escape kept literally.
        assert_eq!(unmunge("100%done"), "100%done");
    }

    #[test]
    fn parses_multiple_sessions_with_mapping() {
        let s = parse(SAMPLE);
        assert_eq!(s.len(), 3, "the top-level PuTTY key is not a session");

        let ssh = &s[0];
        assert_eq!(ssh.name, "Web Server");
        assert_eq!(ssh.protocol, Some(Protocol::Ssh));
        assert_eq!(ssh.host, "192.0.2.10");
        assert_eq!(ssh.port, Some(22), "hex dword 16 -> 22");
        assert_eq!(ssh.username.as_deref(), Some("deploy"));
        assert_eq!(ssh.private_key_path.as_deref(), Some("C:\\keys\\id.ppk"));
        assert!(ssh.compression);
        assert_eq!(ssh.unsupported, vec!["PuTTY .ppk key (add it in the key manager after import)".to_string()]);

        let telnet = &s[1];
        assert_eq!(telnet.name, "Old Box");
        assert_eq!(telnet.protocol, Some(Protocol::Telnet));
        assert_eq!(telnet.port, Some(23));
        assert!(!telnet.compression);
        assert_eq!(telnet.unsupported, vec!["proxy settings".to_string()]);

        let raw = &s[2];
        assert_eq!(raw.name, "Bare");
        assert_eq!(raw.protocol, None);
        assert_eq!(raw.protocol_raw, "raw");
        assert!(raw.unsupported.iter().any(|u| u.contains("raw")));
    }

    #[test]
    fn missing_protocol_defaults_to_ssh() {
        let reg = "[HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\Sessions\\NoProto]\r\n\"HostName\"=\"h\"\r\n";
        let s = parse(reg);
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].protocol, Some(Protocol::Ssh));
    }

    #[test]
    fn hkcu_short_form_and_deletion_marker() {
        let reg = "[-HKCU\\Software\\SimonTatham\\PuTTY\\Sessions\\Gone]\r\n\
[HKCU\\Software\\SimonTatham\\PuTTY\\Sessions\\Keep]\r\n\"HostName\"=\"k\"\r\n\"Protocol\"=\"ssh\"\r\n";
        let s = parse(reg);
        assert_eq!(s.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(), ["Gone", "Keep"]);
    }

    #[test]
    fn serial_line_is_captured() {
        let reg = "[HKCU\\Software\\SimonTatham\\PuTTY\\Sessions\\COM]\r\n\"Protocol\"=\"serial\"\r\n\"SerialLine\"=\"COM3\"\r\n";
        let s = parse(reg);
        assert_eq!(s[0].protocol, Some(Protocol::Serial));
        assert_eq!(s[0].serial_line.as_deref(), Some("COM3"));
    }
}
