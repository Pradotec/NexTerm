use std::collections::HashMap;

use tauri::State;

use crate::error::AppResult;
use crate::state::AppState;

#[tauri::command]
pub async fn get_settings(state: State<'_, AppState>) -> AppResult<HashMap<String, serde_json::Value>> {
    state.db.get_settings().await
}

#[tauri::command]
pub async fn set_settings(state: State<'_, AppState>, values: HashMap<String, serde_json::Value>) -> AppResult<()> {
    state.db.set_settings(values).await
}

#[tauri::command]
pub async fn reset_settings(state: State<'_, AppState>) -> AppResult<()> {
    state.db.reset_settings().await
}

#[tauri::command]
pub async fn get_layout(state: State<'_, AppState>, name: String) -> AppResult<Option<serde_json::Value>> {
    state.db.get_layout(&name).await
}

#[tauri::command]
pub async fn save_layout(state: State<'_, AppState>, name: String, layout: serde_json::Value) -> AppResult<()> {
    state.db.save_layout(&name, &layout).await
}
