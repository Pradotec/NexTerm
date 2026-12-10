use serde::Serialize;
use tauri::State;

use crate::error::AppResult;
use crate::models::{Credential, CredentialInput, HostKeyPrompt, KnownHost};
use crate::state::AppState;

#[tauri::command]
pub async fn list_credentials(state: State<'_, AppState>) -> AppResult<Vec<Credential>> {
    state.db.list_credentials(state.vault.as_ref()).await
}

#[tauri::command]
pub async fn create_credential(state: State<'_, AppState>, input: CredentialInput) -> AppResult<Credential> {
    tracing::info!(input = ?input, "creating credential");
    state.db.create_credential(input, state.vault.as_ref()).await
}

#[tauri::command]
pub async fn update_credential(
    state: State<'_, AppState>,
    id: String,
    input: CredentialInput,
) -> AppResult<Credential> {
    state.db.update_credential(&id, input, state.vault.as_ref()).await
}

#[tauri::command]
pub async fn delete_credential(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.db.delete_credential(&id, state.vault.as_ref()).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultInfo {
    pub backend: String,
    pub persistent: bool,
}

#[tauri::command]
pub fn vault_info(state: State<'_, AppState>) -> VaultInfo {
    let backend = state.vault.backend_name().to_string();
    let persistent = !backend.starts_with("In-memory");
    VaultInfo { backend, persistent }
}

#[tauri::command]
pub async fn trust_host_key(state: State<'_, AppState>, prompt: HostKeyPrompt) -> AppResult<()> {
    crate::security::validation::validate_host(&prompt.host)?;
    tracing::info!(host = %prompt.host, port = prompt.port, fingerprint = %prompt.fingerprint, "host key trusted by user");
    state.db.trust_host_key(&prompt).await
}

#[tauri::command]
pub async fn list_known_hosts(state: State<'_, AppState>) -> AppResult<Vec<KnownHost>> {
    state.db.list_known_hosts().await
}

#[tauri::command]
pub async fn remove_known_host(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.db.remove_known_host(&id).await
}
