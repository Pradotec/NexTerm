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
    /// The build carries an updater public key: "Check for updates" can work.
    pub updates_configured: bool,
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
        updates_configured: updater_pubkey(&app).is_some_and(|k| !k.trim().is_empty()),
    }
}

fn updater_pubkey(app: &tauri::AppHandle) -> Option<String> {
    app.config().plugins.0.get("updater")?.get("pubkey")?.as_str().map(str::to_owned)
}

#[tauri::command]
pub async fn list_shells() -> Vec<ShellInfo> {
    tauri::async_runtime::spawn_blocking(detect_shells).await.unwrap_or_default()
}
