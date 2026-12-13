//! Import of a MobaXterm `.mobaconf` export: sessions, folders and, when the
//! master password is given, the saved passwords (into the OS vault).

use std::collections::HashMap;
use std::path::PathBuf;

use serde::Serialize;
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::mobaxterm::{self, MobaConfig, MobaSession};
use crate::models::{
    AuthMethod, CredentialInput, CredentialKind, Environment, Folder, FolderInput, Protocol, Session, SessionInput,
    SessionOptions,
};
use crate::state::AppState;

const MAX_FILE: u64 = 8 * 1024 * 1024;

/// One session as shown in the import preview.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MobaPreviewHost {
    /// Stable selector (folder + name), used by the import call.
    pub key: String,
    pub name: String,
    pub folder: String,
    /// NexTerm protocol, or `"unsupported"`.
    pub protocol: String,
    pub host: String,
    pub port: Option<u16>,
    pub username: Option<String>,
    /// An encrypted password entry exists for this session.
    pub has_password: bool,
    /// Already present in NexTerm (skipped on import).
    pub existing: bool,
    pub supported: bool,
    pub unsupported: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MobaPreview {
    pub path: String,
    pub hosts: Vec<MobaPreviewHost>,
    /// Number of `[Passwords]` entries in the file.
    pub password_entries: usize,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MobaImportReport {
    pub folders: usize,
    pub sessions: usize,
    /// Passwords decrypted and stored in the vault.
    pub passwords: usize,
    /// Password entries that matched a session but could not be decrypted
    /// (usually a wrong or missing master password).
    pub passwords_failed: usize,
    pub skipped: Vec<String>,
}

fn read_file(path: &str) -> AppResult<(PathBuf, MobaConfig)> {
    let p = PathBuf::from(path.trim());
    if !p.is_absolute() {
        return Err(AppError::Validation("the MobaXterm file path must be absolute".into()));
    }
    let meta = std::fs::metadata(&p)?;
    if meta.len() > MAX_FILE {
        return Err(AppError::Validation("this MobaXterm file is too large".into()));
    }
    let bytes = std::fs::read(&p)?;
    // MobaXterm writes Windows-1252/ANSI; decode leniently so accented names survive.
    let text = match String::from_utf8(bytes.clone()) {
        Ok(s) => s,
        Err(_) => bytes.iter().map(|&b| b as char).collect(),
    };
    Ok((p, mobaxterm::parse(&text)))
}

fn session_key(s: &MobaSession) -> String {
    format!("{}\n{}", s.folder, s.name)
}

/// A session already exists if the name matches, or host+port+user all match.
fn already_exists(s: &MobaSession, sessions: &[Session]) -> bool {
    sessions.iter().any(|e| {
        e.name.eq_ignore_ascii_case(&s.name)
            || (!s.host.is_empty()
                && e.host.eq_ignore_ascii_case(&s.host)
                && e.port.unwrap_or(0) == s.port.unwrap_or(0)
                && e.username.as_deref().map(str::to_ascii_lowercase)
                    == s.username.as_deref().map(str::to_ascii_lowercase))
    })
}

/// Finds the encrypted password entry for a session, if any.
fn password_for<'a>(s: &MobaSession, cfg: &'a MobaConfig) -> Option<&'a str> {
    let user = s.username.as_deref()?;
    if s.host.is_empty() {
        return None;
    }
    cfg.passwords.iter().find_map(|(entry, value)| {
        let (eu, eh) = mobaxterm::entry_user_host(entry)?;
        (eu.eq_ignore_ascii_case(user) && eh.eq_ignore_ascii_case(&s.host)).then_some(value.as_str())
    })
}

#[tauri::command]
pub async fn mobaxterm_preview(state: State<'_, AppState>, path: String) -> AppResult<MobaPreview> {
    let (p, cfg) = read_file(&path)?;
    let sessions = state.db.list_sessions().await?;
    let hosts = cfg
        .sessions
        .iter()
        .map(|s| MobaPreviewHost {
            key: session_key(s),
            name: s.name.clone(),
            folder: s.folder.clone(),
            protocol: s.protocol.map(|p| p.as_str().to_string()).unwrap_or_else(|| "unsupported".into()),
            host: s.host.clone(),
            port: s.port,
            username: s.username.clone(),
            has_password: password_for(s, &cfg).is_some(),
            existing: already_exists(s, &sessions),
            supported: s.protocol.is_some(),
            unsupported: s.unsupported.clone(),
        })
        .collect();
    Ok(MobaPreview { path: p.to_string_lossy().into_owned(), hosts, password_entries: cfg.passwords.len() })
}

/// Creates (or reuses) the nested folders for `path` under `root`, returning the
/// id of the deepest one. Results are cached in `made`.
async fn ensure_folder(
    db: &crate::database::Db,
    existing: &mut Vec<Folder>,
    made: &mut HashMap<String, Option<String>>,
    created: &mut usize,
    root: Option<String>,
    path: &str,
) -> AppResult<Option<String>> {
    if path.is_empty() {
        return Ok(root);
    }
    if let Some(id) = made.get(path) {
        return Ok(id.clone());
    }
    let mut parent = root.clone();
    let mut acc = String::new();
    for part in path.split('/').filter(|p| !p.trim().is_empty()) {
        acc = if acc.is_empty() { part.to_string() } else { format!("{acc}/{part}") };
        if let Some(id) = made.get(&acc) {
            parent = id.clone();
            continue;
        }
        let found = existing
            .iter()
            .find(|f| f.name.eq_ignore_ascii_case(part.trim()) && f.parent_id == parent)
            .map(|f| f.id.clone());
        let id = match found {
            Some(id) => id,
            None => {
                let f = db
                    .create_folder(FolderInput {
                        name: part.trim().to_string(),
                        parent_id: parent.clone(),
                        color: None,
                    })
                    .await?;
                *created += 1;
                existing.push(f.clone());
                f.id
            }
        };
        made.insert(acc.clone(), Some(id.clone()));
        parent = Some(id);
    }
    Ok(parent)
}

fn to_input(s: &MobaSession, folder_id: Option<String>) -> SessionInput {
    SessionInput {
        name: s.name.clone(),
        protocol: s.protocol.unwrap_or(Protocol::Ssh),
        host: s.host.clone(),
        port: s.port,
        username: s.username.clone(),
        auth_method: AuthMethod::Password,
        credential_id: None,
        ssh_key_id: None,
        private_key_path: None,
        folder_id,
        environment: Environment::Other,
        favorite: false,
        color: None,
        icon: None,
        description: Some("Imported from MobaXterm".into()),
        options: SessionOptions { mosh: s.type_raw == 12, ..Default::default() },
        tags: vec!["mobaxterm".into()],
    }
}

#[tauri::command]
pub async fn mobaxterm_import(
    state: State<'_, AppState>,
    path: String,
    keys: Vec<String>,
    folder_id: Option<String>,
    master_password: Option<String>,
) -> AppResult<MobaImportReport> {
    let (_, cfg) = read_file(&path)?;
    let want: std::collections::HashSet<&String> = keys.iter().collect();
    let mut sessions = state.db.list_sessions().await?;
    let mut folders = state.db.list_folders().await?;
    let mut made: HashMap<String, Option<String>> = HashMap::new();
    let mut report = MobaImportReport::default();
    let master = master_password.as_deref().map(str::trim).filter(|s| !s.is_empty());

    for s in cfg.sessions.iter().filter(|s| want.contains(&session_key(s))) {
        if s.protocol.is_none() {
            report.skipped.push(format!("{}: unsupported session type", s.name));
            continue;
        }
        if already_exists(s, &sessions) {
            report.skipped.push(format!("{}: already in NexTerm", s.name));
            continue;
        }
        let parent =
            ensure_folder(&state.db, &mut folders, &mut made, &mut report.folders, folder_id.clone(), &s.folder)
                .await?;

        // Decrypt the password first (only with a master password): if the vault
        // write later fails, we have created nothing yet.
        let mut input = to_input(s, parent);
        let mut secret: Option<String> = None;
        if let (Some(enc), Some(mp)) = (password_for(s, &cfg), master) {
            match mobaxterm::crypt::decrypt_master(mp, enc) {
                Some(pw) => secret = Some(pw),
                None => report.passwords_failed += 1,
            }
        } else if password_for(s, &cfg).is_some() && master.is_none() {
            report.passwords_failed += 1;
        }

        if let Some(pw) = secret {
            let cred = state
                .db
                .create_credential(
                    CredentialInput {
                        name: format!("{} password", s.name),
                        kind: CredentialKind::Password,
                        username: s.username.clone(),
                        description: Some("Imported from MobaXterm".into()),
                        secret: Some(pw),
                    },
                    state.vault.as_ref(),
                )
                .await;
            match cred {
                Ok(c) => {
                    input.credential_id = Some(c.id);
                    report.passwords += 1;
                }
                Err(e) => report.skipped.push(format!("{}: password not stored ({e})", s.name)),
            }
        }

        match state.db.create_session(input).await {
            Ok(created) => {
                report.sessions += 1;
                sessions.push(created);
            }
            Err(e) => report.skipped.push(format!("{}: {e}", s.name)),
        }
    }
    Ok(report)
}
