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
