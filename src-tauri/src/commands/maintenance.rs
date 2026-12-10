//! Backup / restore, crash reports and frontend error logging.

use std::path::PathBuf;

use serde::Serialize;
use tauri::State;

use crate::database::backup::{self, BackupInfo};
use crate::error::{AppError, AppResult};
use crate::logging::{self, CrashReport};
use crate::state::AppState;

/// A user-chosen backup path: absolute, a regular file name, never the live
/// database or one of its side files.
fn backup_path(state: &AppState, path: &str) -> AppResult<PathBuf> {
    let p = PathBuf::from(path);
    if !p.is_absolute() || p.file_name().is_none() || path.contains('\0') {
        return Err(AppError::Validation("choose a backup file with the file dialog".into()));
    }
    let live = state.paths.database.to_string_lossy().to_string();
    let lower = path.to_lowercase();
    if lower == live.to_lowercase() || lower.starts_with(&format!("{}-", live.to_lowercase())) {
        return Err(AppError::Validation("the live database cannot be used as a backup file".into()));
    }
    Ok(p)
}

#[tauri::command]
pub async fn backup_create(state: State<'_, AppState>, path: String) -> AppResult<BackupInfo> {
    let dest = backup_path(&state, &path)?;
    if let Some(parent) = dest.parent() {
        if !parent.is_dir() {
            return Err(AppError::Validation("the destination folder does not exist".into()));
        }
    }
    let info = state.db.backup_to(&dest).await?;
    let _ = state.db.log_activity("system", None, "Backup created", Some(&info.path), "ok").await;
    Ok(info)
}

#[tauri::command]
pub async fn backup_inspect(state: State<'_, AppState>, path: String) -> AppResult<BackupInfo> {
    backup::inspect_backup(&backup_path(&state, &path)?).await
}

#[tauri::command]
pub async fn backup_list_auto(state: State<'_, AppState>) -> AppResult<Vec<BackupInfo>> {
    let mut out = Vec::new();
    for p in backup::list_auto_backups(&state.paths.data_dir) {
        if let Ok(info) = backup::inspect_backup(&p).await {
            out.push(info);
        }
    }
    out.sort_by(|a, b| b.path.cmp(&a.path));
    Ok(out)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreStaged {
    pub info: BackupInfo,
    pub restart_required: bool,
}

/// Checks and stages a backup. It replaces the database at the next start;
/// the UI then restarts the app (the current database is kept aside).
#[tauri::command]
pub async fn backup_restore(state: State<'_, AppState>, path: String) -> AppResult<RestoreStaged> {
    let src = backup_path(&state, &path)?;
    let info = backup::stage_restore(&src, &state.paths.database).await?;
    let _ = state.db.log_activity("system", None, "Restore scheduled", Some(&info.path), "info").await;
    Ok(RestoreStaged { info, restart_required: true })
}

#[tauri::command]
pub fn backup_cancel_restore(state: State<'_, AppState>) -> bool {
    backup::cancel_restore(&state.paths.database)
}

#[tauri::command]
pub fn crash_reports_pending(state: State<'_, AppState>) -> Vec<CrashReport> {
    logging::pending_reports(&state.paths.log_dir)
}

#[tauri::command]
pub fn crash_reports_dismiss(state: State<'_, AppState>) -> usize {
    logging::dismiss_reports(&state.paths.log_dir)
}

/// Uncaught frontend errors go to the native log (stderr / log file), so a
/// blank window can still be diagnosed. Truncated; the UI never passes
/// secrets in error messages.
#[tauri::command]
pub fn log_frontend_error(message: String, stack: Option<String>) {
    let cut = |s: &str, n: usize| s.chars().take(n).collect::<String>();
    tracing::error!(message = %cut(&message, 1000), stack = %cut(stack.as_deref().unwrap_or(""), 4000), "frontend error");
}
