use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionEvent {
    pub id: String,
    pub session_id: Option<String>,
    pub session_name: String,
    pub protocol: String,
    pub host: String,
    pub event: String,
    pub message: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HistoryQuery {
    pub search: Option<String>,
    pub event: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardStats {
    pub total_sessions: i64,
    pub favorite_sessions: i64,
    pub total_folders: i64,
    pub by_protocol: Vec<(String, i64)>,
    pub by_environment: Vec<(String, i64)>,
    pub failures_24h: i64,
    pub connections_24h: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferRecord {
    pub id: String,
    pub session_id: Option<String>,
    pub direction: String,
    pub source: String,
    pub destination: String,
    pub bytes: i64,
    pub status: String,
    pub message: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityEntry {
    pub id: String,
    pub category: String,
    pub session_id: Option<String>,
    pub title: String,
    pub detail: Option<String>,
    pub status: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ActivityQuery {
    /// Single-category filter (kept for the History view's activity tab).
    pub category: Option<String>,
    /// Multi-category filter (audit view): matches any of the given categories.
    pub categories: Option<Vec<String>>,
    /// Restrict to a single session.
    pub session_id: Option<String>,
    pub search: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandRecord {
    pub id: String,
    pub session_id: Option<String>,
    pub session_name: Option<String>,
    pub command: String,
    pub source: String,
    pub exit_status: Option<i64>,
    pub created_at: String,
}
