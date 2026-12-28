//! Import of a PuTTY registry export (`.reg`): saved sessions become NexTerm
//! sessions. PuTTY does not store session passwords in the registry, so nothing
//! secret is read; `.ppk` key files are referenced by path only, never parsed.

use std::path::PathBuf;

use serde::Serialize;
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::models::{AuthMethod, Environment, Protocol, Session, SessionInput, SessionOptions};
use crate::putty::{self, PuttySession};
use crate::state::AppState;

const MAX_FILE: u64 = 8 * 1024 * 1024;

/// One PuTTY session as shown in the import preview.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PuttyPreviewHost {
    /// Stable selector (the session name), used by the import call.
    pub key: String,
    pub name: String,
    /// NexTerm protocol, or `"unsupported"`.
    pub protocol: String,
    pub host: String,
    pub port: Option<u16>,
    pub username: Option<String>,
    /// A `PublicKeyFile` (`.ppk`) is referenced by this session.
    pub has_key: bool,
    /// `Compression` was enabled in PuTTY.
    pub compression: bool,
    /// Already present in NexTerm (skipped on import).
    pub existing: bool,
    pub supported: bool,
    pub unsupported: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PuttyPreview {
    pub path: String,
    pub hosts: Vec<PuttyPreviewHost>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PuttyImportReport {
    pub sessions: usize,
    pub skipped: Vec<String>,
}

/// Decodes `.reg` bytes to text. regedit exports UTF-16LE with a BOM; older or
/// hand-made files may be UTF-8 (with or without BOM). Decode leniently.
fn decode(bytes: &[u8]) -> String {
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
        // UTF-16LE with BOM.
        let units: Vec<u16> = bytes[2..].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        return String::from_utf16_lossy(&units);
    }
    if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
        // UTF-16BE with BOM.
        let units: Vec<u16> = bytes[2..].chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
        return String::from_utf16_lossy(&units);
    }
    let text = String::from_utf8_lossy(bytes).into_owned();
    text.strip_prefix('\u{feff}').map(str::to_string).unwrap_or(text)
}

fn read_file(path: &str) -> AppResult<(PathBuf, Vec<PuttySession>)> {
    let p = PathBuf::from(path.trim());
    if !p.is_absolute() {
        return Err(AppError::Validation("the PuTTY .reg file path must be absolute".into()));
    }
    let meta = std::fs::metadata(&p)?;
    if meta.len() > MAX_FILE {
        return Err(AppError::Validation("this PuTTY .reg file is too large".into()));
    }
    let bytes = std::fs::read(&p)?;
    Ok((p, putty::parse(&decode(&bytes))))
}

/// A PuTTY session already exists if the name matches, or host+port+user match.
fn already_exists(s: &PuttySession, sessions: &[Session]) -> bool {
    sessions.iter().any(|e| {
        e.name.eq_ignore_ascii_case(&s.name)
            || (!s.host.is_empty()
                && e.host.eq_ignore_ascii_case(&s.host)
                && e.port.unwrap_or(0) == s.port.unwrap_or(0)
                && e.username.as_deref().map(str::to_ascii_lowercase)
                    == s.username.as_deref().map(str::to_ascii_lowercase))
    })
}

#[tauri::command]
pub async fn putty_preview(state: State<'_, AppState>, path: String) -> AppResult<PuttyPreview> {
    let (p, parsed) = read_file(&path)?;
    let sessions = state.db.list_sessions().await?;
    let hosts = parsed
        .iter()
        .map(|s| PuttyPreviewHost {
            key: s.name.clone(),
            name: s.name.clone(),
            protocol: s.protocol.map(|p| p.as_str().to_string()).unwrap_or_else(|| "unsupported".into()),
            host: s.host.clone(),
            port: s.port,
            username: s.username.clone(),
            has_key: s.private_key_path.is_some(),
            compression: s.compression,
            existing: already_exists(s, &sessions),
            supported: s.protocol.is_some(),
            unsupported: s.unsupported.clone(),
        })
        .collect();
    Ok(PuttyPreview { path: p.to_string_lossy().into_owned(), hosts })
}

fn to_input(s: &PuttySession, folder_id: Option<String>) -> SessionInput {
    let has_key = s.private_key_path.is_some();
    SessionInput {
        name: s.name.clone(),
        protocol: s.protocol.unwrap_or(Protocol::Ssh),
        host: s.host.clone(),
        port: s.port,
        username: s.username.clone(),
        auth_method: if has_key { AuthMethod::Key } else { AuthMethod::Password },
        credential_id: None,
        ssh_key_id: None,
        private_key_path: s.private_key_path.clone(),
        folder_id,
        environment: Environment::Other,
        favorite: false,
        color: None,
        icon: None,
        description: Some("Imported from PuTTY".into()),
        options: SessionOptions {
            compression: s.compression.then_some(true),
            serial_port: s.serial_line.clone(),
            ..Default::default()
        },
        tags: vec!["putty".into()],
    }
}

#[tauri::command]
pub async fn putty_import(
    state: State<'_, AppState>,
    path: String,
    keys: Vec<String>,
    folder_id: Option<String>,
) -> AppResult<PuttyImportReport> {
    let (_, parsed) = read_file(&path)?;
    let want: std::collections::HashSet<&String> = keys.iter().collect();
    let mut sessions = state.db.list_sessions().await?;
    let mut report = PuttyImportReport::default();

    for s in parsed.iter().filter(|s| want.contains(&s.name)) {
        if s.protocol.is_none() {
            report.skipped.push(format!("{}: unsupported protocol '{}'", s.name, s.protocol_raw));
            continue;
        }
        if already_exists(s, &sessions) {
            report.skipped.push(format!("{}: already in NexTerm", s.name));
            continue;
        }
        match state.db.create_session(to_input(s, folder_id.clone())).await {
            Ok(created) => {
                report.sessions += 1;
                sessions.push(created);
            }
            Err(e) => report.skipped.push(format!("{}: {e}", s.name)),
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decode_utf16le_bom() {
        let mut bytes = vec![0xFF, 0xFE];
        for b in "hi".encode_utf16() {
            bytes.extend_from_slice(&b.to_le_bytes());
        }
        assert_eq!(decode(&bytes), "hi");
    }

    #[test]
    fn decode_utf8_strips_bom() {
        assert_eq!(decode("\u{feff}plain".as_bytes()), "plain");
        assert_eq!(decode("plain".as_bytes()), "plain");
    }

    #[test]
    fn to_input_maps_key_and_compression() {
        let s = PuttySession {
            name: "box".into(),
            protocol: Some(Protocol::Ssh),
            protocol_raw: "ssh".into(),
            host: "h".into(),
            port: Some(22),
            username: Some("u".into()),
            private_key_path: Some("C:\\k.ppk".into()),
            compression: true,
            serial_line: None,
            unsupported: vec![],
        };
        let input = to_input(&s, Some("f1".into()));
        assert_eq!(input.auth_method, AuthMethod::Key);
        assert_eq!(input.private_key_path.as_deref(), Some("C:\\k.ppk"));
        assert_eq!(input.options.compression, Some(true));
        assert_eq!(input.folder_id.as_deref(), Some("f1"));
        assert_eq!(input.tags, vec!["putty".to_string()]);
    }
}
