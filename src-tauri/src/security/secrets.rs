//! Secret storage backed by the operating system vault:
//! Windows Credential Manager, macOS Keychain, Linux Secret Service.
//!
//! The database only stores an opaque `vault_ref`; the secret value never
//! touches SQLite, logs or the frontend (except when the user explicitly
//! submits it).

use std::collections::HashMap;
use std::sync::Mutex;

use crate::error::{AppError, AppResult};

pub const SERVICE: &str = "NexTerm";

pub trait SecretStore: Send + Sync {
    fn set(&self, key: &str, secret: &str) -> AppResult<()>;
    fn get(&self, key: &str) -> AppResult<Option<String>>;
    fn delete(&self, key: &str) -> AppResult<()>;
    fn backend_name(&self) -> &'static str;
    /// The encrypted file vault, when that is the backend (lock / unlock).
    fn file_vault(&self) -> Option<&super::file_vault::FileSecretStore> {
        None
    }
}

/// Production store using the `keyring` crate.
pub struct OsSecretStore;

impl OsSecretStore {
    fn entry(key: &str) -> AppResult<keyring::Entry> {
        keyring::Entry::new(SERVICE, key).map_err(|e| AppError::Vault(sanitize(e)))
    }
}

fn sanitize(e: keyring::Error) -> String {
    // keyring errors never include the secret, but keep messages short.
    match e {
        keyring::Error::NoStorageAccess(_) => "the OS credential store is not accessible".into(),
        keyring::Error::PlatformFailure(_) => "the OS credential store reported a failure".into(),
        keyring::Error::NoEntry => "no secret stored".into(),
        other => other.to_string(),
    }
}

impl SecretStore for OsSecretStore {
    fn set(&self, key: &str, secret: &str) -> AppResult<()> {
        Self::entry(key)?.set_password(secret).map_err(|e| AppError::Vault(sanitize(e)))
    }
    fn get(&self, key: &str) -> AppResult<Option<String>> {
        match Self::entry(key)?.get_password() {
            Ok(s) => Ok(Some(s)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(AppError::Vault(sanitize(e))),
        }
    }
    fn delete(&self, key: &str) -> AppResult<()> {
        match Self::entry(key)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(AppError::Vault(sanitize(e))),
        }
    }
    fn backend_name(&self) -> &'static str {
        if cfg!(windows) {
            "Windows Credential Manager"
        } else if cfg!(target_os = "macos") {
            "macOS Keychain"
        } else {
            "Secret Service"
        }
    }
}

/// In-memory store, used for tests and as a fallback when no OS vault is
/// available (secrets are then lost at exit — the UI warns about it).
#[derive(Default)]
pub struct MemorySecretStore {
    inner: Mutex<HashMap<String, String>>,
}

impl SecretStore for MemorySecretStore {
    fn set(&self, key: &str, secret: &str) -> AppResult<()> {
        self.inner.lock().unwrap().insert(key.into(), secret.into());
        Ok(())
    }
    fn get(&self, key: &str) -> AppResult<Option<String>> {
        Ok(self.inner.lock().unwrap().get(key).cloned())
    }
    fn delete(&self, key: &str) -> AppResult<()> {
        self.inner.lock().unwrap().remove(key);
        Ok(())
    }
    fn backend_name(&self) -> &'static str {
        "In-memory (not persisted)"
    }
}

/// Builds the vault reference for a credential id.
pub fn vault_ref(credential_id: &str) -> String {
    format!("credential:{credential_id}")
}

/// Builds the vault reference for a standalone network drive's password. The
/// password is keyed by the network-mount id and never stored in the database.
pub fn network_mount_vault_ref(id: &str) -> String {
    format!("network-mount:{id}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_store_roundtrip() {
        let s = MemorySecretStore::default();
        assert_eq!(s.get("k").unwrap(), None);
        s.set("k", "hunter2").unwrap();
        assert_eq!(s.get("k").unwrap().as_deref(), Some("hunter2"));
        s.delete("k").unwrap();
        assert_eq!(s.get("k").unwrap(), None);
        s.delete("k").unwrap();
    }

    #[test]
    fn vault_ref_format() {
        assert_eq!(vault_ref("abc"), "credential:abc");
        assert_eq!(network_mount_vault_ref("abc"), "network-mount:abc");
    }
}
