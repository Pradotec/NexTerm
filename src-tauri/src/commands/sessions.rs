use std::path::PathBuf;

use tauri::State;

use crate::database::sessions::{BulkSessionUpdate, ImportReport, SessionExport};
use crate::error::{AppError, AppResult};
use crate::models::{Session, SessionInput};
use crate::state::AppState;

#[tauri::command]
pub async fn list_sessions(state: State<'_, AppState>) -> AppResult<Vec<Session>> {
    state.db.list_sessions().await
}

#[tauri::command]
pub async fn get_session(state: State<'_, AppState>, id: String) -> AppResult<Session> {
    state.db.get_session(&id).await
}

#[tauri::command]
pub async fn create_session(state: State<'_, AppState>, input: SessionInput) -> AppResult<Session> {
    state.db.create_session(input).await
}

#[tauri::command]
pub async fn update_session(state: State<'_, AppState>, id: String, input: SessionInput) -> AppResult<Session> {
    state.db.update_session(&id, input).await
}

#[tauri::command]
pub async fn delete_sessions(state: State<'_, AppState>, ids: Vec<String>) -> AppResult<u64> {
    state.db.delete_sessions(&ids).await
}

#[tauri::command]
pub async fn duplicate_session(state: State<'_, AppState>, id: String) -> AppResult<Session> {
    state.db.duplicate_session(&id).await
}

#[tauri::command]
pub async fn set_session_favorite(state: State<'_, AppState>, id: String, favorite: bool) -> AppResult<Session> {
    state.db.set_session_favorite(&id, favorite).await
}

#[tauri::command]
pub async fn move_sessions(state: State<'_, AppState>, ids: Vec<String>, folder_id: Option<String>) -> AppResult<()> {
    state.db.move_sessions(&ids, folder_id.as_deref()).await
}

#[tauri::command]
pub async fn bulk_update_sessions(
    state: State<'_, AppState>,
    ids: Vec<String>,
    update: BulkSessionUpdate,
) -> AppResult<()> {
    state.db.bulk_update_sessions(&ids, update).await
}

#[tauri::command]
pub async fn list_tags(state: State<'_, AppState>) -> AppResult<Vec<String>> {
    state.db.list_tags().await
}

/// Export target chosen by the user through the native save dialog.
fn validate_json_path(path: &str) -> AppResult<PathBuf> {
    let p = PathBuf::from(path);
    if !p.is_absolute() {
        return Err(AppError::Validation("export path must be absolute".into()));
    }
    match p.extension().and_then(|e| e.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case("json") => Ok(p),
        _ => Err(AppError::Validation("file must have a .json extension".into())),
    }
}

#[tauri::command]
pub async fn export_sessions(state: State<'_, AppState>, path: String, ids: Option<Vec<String>>) -> AppResult<usize> {
    let p = validate_json_path(&path)?;
    let data = state.db.export_sessions(ids.as_deref()).await?;
    let n = data.sessions.len();
    tokio::fs::write(&p, serde_json::to_vec_pretty(&data)?).await?;
    Ok(n)
}

#[tauri::command]
pub async fn import_sessions(state: State<'_, AppState>, path: String) -> AppResult<ImportReport> {
    let p = validate_json_path(&path)?;
    let meta = tokio::fs::metadata(&p).await?;
    if meta.len() > 32 * 1024 * 1024 {
        return Err(AppError::Validation("import file is too large".into()));
    }
    let bytes = tokio::fs::read(&p).await?;
    let data: SessionExport =
        serde_json::from_slice(&bytes).map_err(|e| AppError::Validation(format!("invalid export file: {e}")))?;
    state.db.import_sessions(data).await
}

// ---- OpenSSH config ----

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfigPreview {
    pub path: String,
    pub hosts: Vec<crate::ssh::config::SshConfigHost>,
    /// Aliases that match an existing session (by name, or by host+port+user).
    pub existing: Vec<String>,
}

fn ssh_config_path(path: Option<String>) -> AppResult<PathBuf> {
    match path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty()) {
        Some(p) => {
            let p = PathBuf::from(p);
            if !p.is_absolute() {
                return Err(AppError::Validation("the configuration path must be absolute".into()));
            }
            Ok(p)
        }
        None => Ok(PathBuf::from(crate::filesystem::home_dir()).join(".ssh").join("config")),
    }
}

fn already_exists(h: &crate::ssh::config::SshConfigHost, sessions: &[Session]) -> bool {
    sessions.iter().any(|s| {
        s.name.eq_ignore_ascii_case(&h.alias)
            || (s.host.eq_ignore_ascii_case(&h.host_name)
                && s.port.unwrap_or(22) == h.port.unwrap_or(22)
                && s.username.as_deref() == h.user.as_deref())
    })
}

async fn read_ssh_config(path: Option<String>) -> AppResult<(PathBuf, Vec<crate::ssh::config::SshConfigHost>)> {
    let p = ssh_config_path(path)?;
    let home = PathBuf::from(crate::filesystem::home_dir());
    let p2 = p.clone();
    let hosts = tokio::task::spawn_blocking(move || crate::ssh::config::parse_file(&p2, &home))
        .await
        .map_err(|e| AppError::Other(e.to_string()))??;
    Ok((p, hosts))
}

/// Lists the hosts of an OpenSSH config file (default `~/.ssh/config`).
#[tauri::command]
pub async fn ssh_config_preview(state: State<'_, AppState>, path: Option<String>) -> AppResult<SshConfigPreview> {
    let (p, hosts) = read_ssh_config(path).await?;
    let sessions = state.db.list_sessions().await?;
    let existing = hosts.iter().filter(|h| already_exists(h, &sessions)).map(|h| h.alias.clone()).collect();
    Ok(SshConfigPreview { path: p.to_string_lossy().into_owned(), hosts, existing })
}

/// Creates SSH sessions for the chosen aliases. The file is read again here so
/// only what is really in it gets imported. Existing sessions are skipped.
#[tauri::command]
pub async fn ssh_config_import(
    state: State<'_, AppState>,
    path: Option<String>,
    aliases: Vec<String>,
    folder_id: Option<String>,
) -> AppResult<ImportReport> {
    let (_, hosts) = read_ssh_config(path).await?;
    let home = PathBuf::from(crate::filesystem::home_dir());
    import_ssh_hosts(&state.db, &hosts, &aliases, folder_id, &home).await
}

/// Imports the chosen hosts as sessions (see [`ssh_config_import`]).
pub async fn import_ssh_hosts(
    db: &crate::database::Db,
    hosts: &[crate::ssh::config::SshConfigHost],
    aliases: &[String],
    folder_id: Option<String>,
    home: &std::path::Path,
) -> AppResult<ImportReport> {
    let mut sessions = db.list_sessions().await?;
    let mut report = ImportReport { folders: 0, sessions: 0, skipped: vec![] };
    let mut created: Vec<(Session, Vec<String>)> = Vec::new();
    for h in hosts.iter().filter(|h| aliases.iter().any(|a| a.eq_ignore_ascii_case(&h.alias))) {
        if already_exists(h, &sessions) {
            report.skipped.push(format!("{}: a session for this host already exists", h.alias));
            continue;
        }
        let input = crate::ssh::config::to_session_input(h, folder_id.clone(), home);
        match db.create_session(input).await {
            Ok(s) => {
                report.sessions += 1;
                sessions.push(s.clone());
                created.push((s, h.proxy_jump.clone()));
            }
            Err(e) => report.skipped.push(format!("{}: {e}", h.alias)),
        }
    }
    // Link each ProxyJump hop to the session of that alias (imported now or
    // already present), preserving order. A missing hop leaves the chain unset.
    for (s, hops) in created {
        if hops.is_empty() {
            continue;
        }
        let mut chain: Vec<crate::models::JumpHop> = Vec::new();
        let mut missing: Option<String> = None;
        for hop in &hops {
            match sessions.iter().find(|t| t.name.eq_ignore_ascii_case(hop) && t.id != s.id) {
                Some(t) => chain.push(crate::models::JumpHop { session_id: Some(t.id.clone()), ..Default::default() }),
                None => {
                    missing = Some(hop.clone());
                    break;
                }
            }
        }
        if let Some(m) = missing {
            report.skipped.push(format!("{}: jump host '{m}' is not a known session", s.name));
            continue;
        }
        let mut input = crate::database::sessions::session_to_input(&s);
        if chain.len() == 1 {
            // One hop keeps the legacy single-bastion shape for compatibility.
            input.options.jump_host = Some(crate::models::JumpHost { session_id: chain[0].session_id.clone() });
        } else {
            input.options.jump_chain = Some(chain);
        }
        if let Err(e) = db.update_session(&s.id, input).await {
            report.skipped.push(format!("{}: jump host not set ({e})", s.name));
        }
    }
    Ok(report)
}

/// Writes the given SSH sessions (all when `ids` is empty) as an OpenSSH config.
#[tauri::command]
pub async fn ssh_config_export(state: State<'_, AppState>, path: String, ids: Option<Vec<String>>) -> AppResult<usize> {
    let p = PathBuf::from(&path);
    if !p.is_absolute() {
        return Err(AppError::Validation("export path must be absolute".into()));
    }
    let all = state.db.list_sessions().await?;
    let chosen: Vec<Session> = match &ids {
        Some(ids) if !ids.is_empty() => all.iter().filter(|s| ids.contains(&s.id)).cloned().collect(),
        _ => all.clone(),
    };
    let n = chosen.iter().filter(|s| s.protocol == crate::models::Protocol::Ssh).count();
    tokio::fs::write(&p, crate::ssh::config::export(&chosen, &all)).await?;
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::validate_json_path;

    #[test]
    fn json_path_validation() {
        let abs = if cfg!(windows) { "C:\\x\\a.json" } else { "/tmp/a.json" };
        assert!(validate_json_path(abs).is_ok());
        assert!(validate_json_path("a.json").is_err());
        let bad = if cfg!(windows) { "C:\\x\\a.exe" } else { "/tmp/a.exe" };
        assert!(validate_json_path(bad).is_err());
    }
}
