use serde::Serialize;
use tauri::State;

use crate::state::AppState;
use crate::terminal::shells::{detect_shells, ShellInfo};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub os: String,
    pub arch: String,
    pub data_dir: String,
    pub database_path: String,
    pub log_dir: String,
    pub vault_backend: String,
}

#[tauri::command]
pub fn app_info(state: State<'_, AppState>, app: tauri::AppHandle) -> AppInfo {
    AppInfo {
        name: "NexTerm".into(),
        version: app.package_info().version.to_string(),
        os: std::env::consts::OS.into(),
        arch: std::env::consts::ARCH.into(),
        data_dir: state.paths.data_dir.to_string_lossy().into(),
        database_path: state.paths.database.to_string_lossy().into(),
        log_dir: state.paths.log_dir.to_string_lossy().into(),
        vault_backend: state.vault.backend_name().into(),
    }
}

#[tauri::command]
pub async fn list_shells() -> Vec<ShellInfo> {
    tauri::async_runtime::spawn_blocking(detect_shells).await.unwrap_or_default()
}
