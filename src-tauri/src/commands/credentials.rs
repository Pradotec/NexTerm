use serde::Serialize;
use tauri::State;

use crate::error::{AppError, AppResult};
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
    /// "os", "file" (encrypted, master password) or "memory".
    pub kind: &'static str,
    /// File vault only: true until the master password is entered.
    pub locked: bool,
    /// File vault only: false before the master password has been chosen.
    pub initialized: bool,
}

#[tauri::command]
pub fn vault_info(state: State<'_, AppState>) -> VaultInfo {
    let backend = state.vault.backend_name().to_string();
    if let Some(f) = state.vault.file_vault() {
        return VaultInfo { backend, persistent: true, kind: "file", locked: f.is_locked(), initialized: f.exists() };
    }
    let memory = backend.starts_with("In-memory");
    VaultInfo {
        backend,
        persistent: !memory,
        kind: if memory { "memory" } else { "os" },
        locked: false,
        initialized: true,
    }
}

/// Unlocks the encrypted file vault, or creates it with this master password on first use.
/// The password only lives in memory during key derivation; it is never stored or logged.
#[tauri::command]
pub async fn vault_unlock(state: State<'_, AppState>, password: String) -> AppResult<()> {
    let vault = state.vault.clone();
    let password = zeroize::Zeroizing::new(password);
    tokio::task::spawn_blocking(move || match vault.file_vault() {
        Some(f) => f.unlock(&password),
        None => Err(AppError::Validation("the OS credential store does not need unlocking".into())),
    })
    .await
    .map_err(|e| AppError::Vault(e.to_string()))?
}

#[tauri::command]
pub fn vault_lock(state: State<'_, AppState>) {
    if let Some(f) = state.vault.file_vault() {
        f.lock();
    }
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

/// Returns every trusted host key as OpenSSH `known_hosts` file content, for
/// copying or saving. Host keys are public; this exposes no private material and
/// does not change the trust store.
#[tauri::command]
pub async fn export_known_hosts(state: State<'_, AppState>) -> AppResult<String> {
    state.db.export_known_hosts().await
}
