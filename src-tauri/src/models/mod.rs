//! Domain models shared between the database layer and IPC commands.

mod credential;
mod folder;
mod history;
mod network_mount;
mod session;
mod snippet;
mod tools;

pub use credential::*;
pub use folder::*;
pub use history::*;
pub use network_mount::*;
pub use session::*;
pub use snippet::*;
pub use tools::*;

use serde::{Deserialize, Serialize};

/// Presented to the user when a server presents a host key that is not yet trusted.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostKeyPrompt {
    pub host: String,
    pub port: u16,
    pub key_type: String,
    pub fingerprint: String,
    pub public_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownHost {
    pub id: String,
    pub host: String,
    pub port: u16,
    pub key_type: String,
    pub fingerprint: String,
    pub created_at: String,
}

pub fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}
