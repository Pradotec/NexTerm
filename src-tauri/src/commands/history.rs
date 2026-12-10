use tauri::State;

use crate::error::AppResult;
use crate::models::{ConnectionEvent, DashboardStats, HistoryQuery, Session};
use crate::state::AppState;

#[tauri::command]
pub async fn list_connection_history(
    state: State<'_, AppState>,
    query: HistoryQuery,
) -> AppResult<Vec<ConnectionEvent>> {
    state.db.list_connection_history(query).await
}

#[tauri::command]
pub async fn clear_connection_history(state: State<'_, AppState>) -> AppResult<u64> {
    state.db.clear_connection_history().await
}

#[tauri::command]
pub async fn dashboard_stats(state: State<'_, AppState>) -> AppResult<DashboardStats> {
    state.db.dashboard_stats().await
}

#[tauri::command]
pub async fn recent_sessions(state: State<'_, AppState>, limit: Option<i64>) -> AppResult<Vec<Session>> {
    let ids = state.db.recent_session_ids(limit.unwrap_or(10).clamp(1, 100)).await?;
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        if let Ok(s) = state.db.get_session(&id).await {
            out.push(s);
        }
    }
    Ok(out)
}
