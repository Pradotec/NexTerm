//! Encrypted file vault, used when the OS credential store is not available
//! (e.g. Linux without a Secret Service). Secrets are kept in one file
//! encrypted with XChaCha20-Poly1305 under a key derived from a master
//! password with Argon2id. The master password and the key are never
//! stored or logged; the vault stays locked until the user unlocks it.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chacha20poly1305::aead::{Aead, AeadCore, KeyInit, OsRng};
use chacha20poly1305::{Key, XChaCha20Poly1305, XNonce};
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, Zeroizing};

use super::secrets::SecretStore;
use crate::error::{AppError, AppResult};

const MIN_PASSWORD_LEN: usize = 8;
/// Argon2id parameters (OWASP-recommended range): 64 MiB, 3 passes.
const M_COST_KIB: u32 = 64 * 1024;
const T_COST: u32 = 3;

#[derive(Serialize, Deserialize)]
struct Envelope {
    version: u32,
    kdf: Kdf,
    nonce: String,
    ciphertext: String,
}

#[derive(Serialize, Deserialize, Clone)]
struct Kdf {
    algorithm: String,
    salt: String,
    m_cost: u32,
    t_cost: u32,
    p_cost: u32,
}

struct Unlocked {
    key: Zeroizing<[u8; 32]>,
    kdf: Kdf,
    secrets: BTreeMap<String, String>,
}

impl Drop for Unlocked {
    fn drop(&mut self) {
        for v in self.secrets.values_mut() {
            v.zeroize();
        }
    }
}

pub struct FileSecretStore {
    path: PathBuf,
    state: Mutex<Option<Unlocked>>,
}

fn derive(password: &str, kdf: &Kdf) -> AppResult<Zeroizing<[u8; 32]>> {
    let salt = B64.decode(&kdf.salt).map_err(|_| AppError::Vault("the vault file is damaged".into()))?;
    let params = Params::new(kdf.m_cost, kdf.t_cost, kdf.p_cost, Some(32))
        .map_err(|_| AppError::Vault("the vault file is damaged".into()))?;
    let mut key = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(password.as_bytes(), &salt, key.as_mut())
        .map_err(|_| AppError::Vault("could not derive the vault key".into()))?;
    Ok(key)
}

impl FileSecretStore {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into(), state: Mutex::new(None) }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn exists(&self) -> bool {
        self.path.is_file()
    }

    pub fn is_locked(&self) -> bool {
        self.state.lock().unwrap().is_none()
    }

    pub fn lock(&self) {
        *self.state.lock().unwrap() = None;
    }

    /// Opens the vault with its master password, or creates it on first use.
    pub fn unlock(&self, password: &str) -> AppResult<()> {
        if !self.exists() {
            if password.chars().count() < MIN_PASSWORD_LEN {
                return Err(AppError::Validation(format!(
                    "the master password needs at least {MIN_PASSWORD_LEN} characters"
                )));
            }
            let mut salt = [0u8; 16];
            use chacha20poly1305::aead::rand_core::RngCore;
            OsRng.fill_bytes(&mut salt);
            let kdf = Kdf {
                algorithm: "argon2id".into(),
                salt: B64.encode(salt),
                m_cost: M_COST_KIB,
                t_cost: T_COST,
                p_cost: 1,
            };
            let key = derive(password, &kdf)?;
            let unlocked = Unlocked { key, kdf, secrets: BTreeMap::new() };
            self.write(&unlocked)?;
            *self.state.lock().unwrap() = Some(unlocked);
            return Ok(());
        }
        let raw = std::fs::read(&self.path).map_err(|e| AppError::Vault(format!("cannot read the vault file: {e}")))?;
        let env: Envelope =
            serde_json::from_slice(&raw).map_err(|_| AppError::Vault("the vault file is damaged".into()))?;
        if env.version != 1 || env.kdf.algorithm != "argon2id" {
            return Err(AppError::Vault("unsupported vault file version".into()));
        }
        let key = derive(password, &env.kdf)?;
        let nonce = B64.decode(&env.nonce).map_err(|_| AppError::Vault("the vault file is damaged".into()))?;
        let ct = B64.decode(&env.ciphertext).map_err(|_| AppError::Vault("the vault file is damaged".into()))?;
        if nonce.len() != 24 {
            return Err(AppError::Vault("the vault file is damaged".into()));
        }
        let cipher = XChaCha20Poly1305::new(Key::from_slice(key.as_ref()));
        let plain = Zeroizing::new(
            cipher
                .decrypt(XNonce::from_slice(&nonce), ct.as_ref())
                .map_err(|_| AppError::Vault("wrong master password".into()))?,
        );
        let secrets: BTreeMap<String, String> =
            serde_json::from_slice(&plain).map_err(|_| AppError::Vault("the vault file is damaged".into()))?;
        *self.state.lock().unwrap() = Some(Unlocked { key, kdf: env.kdf, secrets });
        Ok(())
    }

    fn write(&self, u: &Unlocked) -> AppResult<()> {
        let plain = Zeroizing::new(serde_json::to_vec(&u.secrets).map_err(|e| AppError::Vault(e.to_string()))?);
        let cipher = XChaCha20Poly1305::new(Key::from_slice(u.key.as_ref()));
        let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
        let ct = cipher
            .encrypt(&nonce, plain.as_ref())
            .map_err(|_| AppError::Vault("could not encrypt the vault".into()))?;
        let env = Envelope { version: 1, kdf: u.kdf.clone(), nonce: B64.encode(nonce), ciphertext: B64.encode(ct) };
        let data = serde_json::to_vec_pretty(&env).map_err(|e| AppError::Vault(e.to_string()))?;
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)
                .map_err(|e| AppError::Vault(format!("cannot create the vault folder: {e}")))?;
        }
        // Atomic replace: write a private temp file next to the vault, then rename.
        let tmp = self.path.with_extension("tmp");
        {
            use std::io::Write;
            let mut opts = std::fs::OpenOptions::new();
            opts.write(true).create(true).truncate(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            let mut f = opts.open(&tmp).map_err(|e| AppError::Vault(format!("cannot write the vault: {e}")))?;
            f.write_all(&data)
                .and_then(|_| f.sync_all())
                .map_err(|e| AppError::Vault(format!("cannot write the vault: {e}")))?;
        }
        std::fs::rename(&tmp, &self.path).map_err(|e| AppError::Vault(format!("cannot write the vault: {e}")))?;
        Ok(())
    }

    fn with_unlocked<T>(&self, f: impl FnOnce(&mut Unlocked) -> AppResult<T>) -> AppResult<T> {
        let mut guard = self.state.lock().unwrap();
        let u = guard
            .as_mut()
            .ok_or_else(|| AppError::Vault("the vault is locked: unlock it with its master password".into()))?;
        f(u)
    }
}

impl SecretStore for FileSecretStore {
    fn set(&self, key: &str, secret: &str) -> AppResult<()> {
        self.with_unlocked(|u| {
            let previous = u.secrets.insert(key.into(), secret.into());
            if let Err(e) = self.write(u) {
                match previous {
                    Some(p) => u.secrets.insert(key.into(), p),
                    None => u.secrets.remove(key),
                };
                return Err(e);
            }
            Ok(())
        })
    }
    fn get(&self, key: &str) -> AppResult<Option<String>> {
        self.with_unlocked(|u| Ok(u.secrets.get(key).cloned()))
    }
    fn delete(&self, key: &str) -> AppResult<()> {
        self.with_unlocked(|u| {
            if u.secrets.remove(key).is_some() {
                self.write(u)?;
            }
            Ok(())
        })
    }
    fn backend_name(&self) -> &'static str {
        "Encrypted file vault"
    }
    fn file_vault(&self) -> Option<&FileSecretStore> {
        Some(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fast(path: &Path) -> FileSecretStore {
        FileSecretStore::new(path)
    }

    #[test]
    fn create_store_reopen_and_reject_wrong_password() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("vault.json");
        let v = fast(&path);
        assert!(v.is_locked());
        assert!(v.set("k", "x").is_err(), "locked vault refuses writes");
        assert!(v.unlock("short").is_err(), "short master password refused");
        v.unlock("correct horse").unwrap();
        v.set("credential:1", "hunter2").unwrap();
        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(!raw.contains("hunter2") && !raw.contains("credential:1"), "nothing in clear on disk");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }

        let again = fast(&path);
        assert!(matches!(again.unlock("wrong password"), Err(AppError::Vault(m)) if m.contains("wrong")));
        assert!(again.is_locked());
        again.unlock("correct horse").unwrap();
        assert_eq!(again.get("credential:1").unwrap().as_deref(), Some("hunter2"));
        again.delete("credential:1").unwrap();
        again.lock();
        assert!(again.get("credential:1").is_err());
        let third = fast(&path);
        third.unlock("correct horse").unwrap();
        assert_eq!(third.get("credential:1").unwrap(), None);
    }

    #[test]
    fn tampered_file_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("vault.json");
        let v = fast(&path);
        v.unlock("correct horse").unwrap();
        v.set("a", "b").unwrap();
        let mut env: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let ct = env["ciphertext"].as_str().unwrap().to_string();
        let mut bytes = B64.decode(ct).unwrap();
        bytes[0] ^= 1;
        env["ciphertext"] = B64.encode(bytes).into();
        std::fs::write(&path, serde_json::to_vec(&env).unwrap()).unwrap();
        assert!(fast(&path).unlock("correct horse").is_err());
    }
}
