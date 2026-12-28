//! Command snippets library CRUD. Placeholder expansion happens on the
//! frontend (it needs the active session), so these commands only store and
//! return the raw command text.

use tauri::State;

use crate::error::AppResult;
use crate::models::{Snippet, SnippetInput};
use crate::state::AppState;

#[tauri::command]
pub async fn list_snippets(state: State<'_, AppState>) -> AppResult<Vec<Snippet>> {
    state.db.list_snippets().await
}

#[tauri::command]
pub async fn create_snippet(state: State<'_, AppState>, input: SnippetInput) -> AppResult<Snippet> {
    state.db.create_snippet(input).await
}

#[tauri::command]
pub async fn update_snippet(state: State<'_, AppState>, id: String, input: SnippetInput) -> AppResult<Snippet> {
    state.db.update_snippet(&id, input).await
}

#[tauri::command]
pub async fn delete_snippet(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.db.delete_snippet(&id).await
}
