use tauri::State;

use crate::error::AppResult;
use crate::models::{ConnectionEvent, DashboardStats, HistoryQuery, PruneSummary, Session};
use crate::state::AppState;

/// Default retention window (days) when the setting is unset. Mirrors the
/// frontend default in `src/stores/settings.ts`.
pub const DEFAULT_RETENTION_DAYS: i64 = 90;
/// Default per-table row cap when the setting is unset.
pub const DEFAULT_MAX_ROWS: i64 = 50_000;

/// Reads the retention settings, falling back to the defaults when unset or of
/// the wrong type. `0` (or negative) disables the respective limit.
pub async fn retention_settings(db: &crate::database::Db) -> (i64, i64) {
    let settings = db.get_settings().await.unwrap_or_default();
    let days = settings.get("history.retentionDays").and_then(|v| v.as_i64()).unwrap_or(DEFAULT_RETENTION_DAYS);
    let max_rows = settings.get("history.maxRows").and_then(|v| v.as_i64()).unwrap_or(DEFAULT_MAX_ROWS);
    (days, max_rows)
}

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

/// Runs the history retention policy on demand (UI "Prune now"), using the
/// current retention settings. Returns the rows removed per table.
#[tauri::command]
pub async fn prune_history_now(state: State<'_, AppState>) -> AppResult<PruneSummary> {
    let (days, max_rows) = retention_settings(&state.db).await;
    state.db.prune_history(days, max_rows).await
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
