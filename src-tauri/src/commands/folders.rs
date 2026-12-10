use tauri::State;

use crate::error::AppResult;
use crate::models::{Folder, FolderInput};
use crate::state::AppState;

#[tauri::command]
pub async fn list_folders(state: State<'_, AppState>) -> AppResult<Vec<Folder>> {
    state.db.list_folders().await
}

#[tauri::command]
pub async fn create_folder(state: State<'_, AppState>, input: FolderInput) -> AppResult<Folder> {
    state.db.create_folder(input).await
}

#[tauri::command]
pub async fn rename_folder(state: State<'_, AppState>, id: String, name: String) -> AppResult<Folder> {
    state.db.rename_folder(&id, &name).await
}

#[tauri::command]
pub async fn move_folder(state: State<'_, AppState>, id: String, parent_id: Option<String>) -> AppResult<Folder> {
    state.db.move_folder(&id, parent_id.as_deref()).await
}

#[tauri::command]
pub async fn set_folder_expanded(state: State<'_, AppState>, id: String, expanded: bool) -> AppResult<()> {
    state.db.set_folder_expanded(&id, expanded).await
}

#[tauri::command]
pub async fn delete_folder(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.db.delete_folder(&id).await
}
