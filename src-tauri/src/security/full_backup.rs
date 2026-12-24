//! Full encrypted backup: ONE portable, self-contained archive that carries
//! everything needed to move NexTerm to another machine, including the parts a
//! normal (metadata-only) backup deliberately leaves out — the SSH private key
//! files NexTerm manages and the secret VALUES (passwords, passphrases, keys)
//! that otherwise live only in the OS keychain / encrypted file vault.
//!
//! The whole archive is encrypted under a user-supplied **backup password**
//! (distinct from the vault master password) with the same scheme as
//! [`crate::security::file_vault`]: Argon2id (64 MiB, 3 passes) derives a
//! 32-byte key, XChaCha20-Poly1305 encrypts the plaintext, and the result is a
//! versioned JSON envelope. Nothing secret is ever written in clear outside the
//! ciphertext; plaintext buffers are zeroized and secret values are never
//! logged.
//!
//! Restore ordering is deliberate (see [`restore`]): the database is staged for
//! the next start *before* any key file or secret is written, so a mid-way
//! failure can never leave the live vault holding secrets for a database that
//! was not restored.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::str::FromStr;

use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chacha20poly1305::aead::{Aead, AeadCore, KeyInit, OsRng};
use chacha20poly1305::{Key, XChaCha20Poly1305, XNonce};
use serde::{Deserialize, Serialize};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use zeroize::{Zeroize, Zeroizing};

use crate::database::backup::{self, pending_path, stage_restore};
use crate::database::Db;
use crate::error::{AppError, AppResult};
use crate::models::new_id;
use crate::security::secrets::SecretStore;

const MIN_PASSWORD_LEN: usize = 8;
/// Argon2id parameters, identical to the file vault (OWASP range): 64 MiB, 3 passes.
const M_COST_KIB: u32 = 64 * 1024;
const T_COST: u32 = 3;
/// Marks the file as a NexTerm full backup so other files (a plain vault file,
/// a metadata backup, random data) are rejected before any password is tried.
const FORMAT: &str = "nexterm-full-backup";
const ENVELOPE_VERSION: u32 = 1;

/// Encrypted archive on disk. Same shape as the file-vault envelope, plus a
/// `format` marker. All binary fields are base64.
#[derive(Serialize, Deserialize)]
struct Envelope {
    format: String,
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

/// One managed SSH key file carried inside the archive.
#[derive(Serialize, Deserialize)]
struct ManagedKey {
    file_name: String,
    data_b64: String,
}

/// The decrypted archive contents. Secret material (key bytes, secret values)
/// is zeroized on drop.
#[derive(Serialize, Deserialize)]
struct Payload {
    app_version: String,
    created_at: String,
    /// base64 of a consistent copy of `nexterm.db` (WAL flushed via VACUUM INTO).
    db: String,
    managed_keys: Vec<ManagedKey>,
    /// `"credential:<id>"` -> secret value, read from the live secret store.
    secrets: BTreeMap<String, String>,
}

impl Drop for Payload {
    fn drop(&mut self) {
        for k in &mut self.managed_keys {
            k.data_b64.zeroize();
        }
        for v in self.secrets.values_mut() {
            v.zeroize();
        }
    }
}

/// Summary returned to the UI after creating or inspecting an archive. Carries
/// no secret values — only counts and metadata.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FullBackupInfo {
    pub app_version: String,
    pub created_at: String,
    pub schema_version: i64,
    pub sessions: i64,
    /// Credentials whose secret value is included in the archive.
    pub credentials: i64,
    pub ssh_keys: i64,
    /// Managed private-key files included in the archive.
    pub managed_key_files: i64,
    pub path: String,
}

fn derive(password: &str, kdf: &Kdf) -> AppResult<Zeroizing<[u8; 32]>> {
    let salt = B64.decode(&kdf.salt).map_err(|_| AppError::Vault("the backup file is damaged".into()))?;
    let params = Params::new(kdf.m_cost, kdf.t_cost, kdf.p_cost, Some(32))
        .map_err(|_| AppError::Vault("the backup file is damaged".into()))?;
    let mut key = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(password.as_bytes(), &salt, key.as_mut())
        .map_err(|_| AppError::Vault("could not derive the backup key".into()))?;
    Ok(key)
}

/// A unique scratch path in `dir` (same filesystem as the real target, so the
/// final rename is atomic). Caller removes it.
fn scratch(dir: &Path, suffix: &str) -> PathBuf {
    dir.join(format!(".nxbackup-{}.{suffix}", &new_id()[..8]))
}

/// The basename of a stored key path, tolerating both `/` and `\\` separators
/// (a backup may have been made on another operating system).
fn base_name(path: &str) -> Option<String> {
    path.rsplit(['/', '\\']).find(|s| !s.is_empty()).map(str::to_string)
}

fn check_password(password: &str) -> AppResult<()> {
    if password.chars().count() < MIN_PASSWORD_LEN {
        return Err(AppError::Validation(format!("the backup password needs at least {MIN_PASSWORD_LEN} characters")));
    }
    Ok(())
}

/// `true` when semver `candidate` is strictly newer than `current`. Pre-release
/// and build suffixes are ignored; an unparseable version is treated as "not
/// newer" so the (reliable) schema-version guard decides instead.
fn is_newer(candidate: &str, current: &str) -> bool {
    fn parse(v: &str) -> Option<(u64, u64, u64)> {
        let core = v.split(['-', '+']).next().unwrap_or(v);
        let mut it = core.split('.').map(|p| p.parse::<u64>());
        let a = it.next()?.ok()?;
        let b = it.next().transpose().ok()?.unwrap_or(0);
        let c = it.next().transpose().ok()?.unwrap_or(0);
        Some((a, b, c))
    }
    match (parse(candidate), parse(current)) {
        (Some(c), Some(cur)) => c > cur,
        _ => false,
    }
}

/// Reads, verifies and decrypts an archive. Maps the AEAD failure to a clear
/// "wrong backup password" error, exactly like the file vault does.
fn open_archive(password: &str, src: &Path) -> AppResult<Payload> {
    let raw =
        std::fs::read(src).map_err(|_| AppError::NotFound(format!("backup file not found: {}", src.display())))?;
    let env: Envelope = serde_json::from_slice(&raw)
        .map_err(|_| AppError::Validation("this file is not a NexTerm full backup".into()))?;
    if env.format != FORMAT {
        return Err(AppError::Validation("this file is not a NexTerm full backup".into()));
    }
    if env.version != ENVELOPE_VERSION || env.kdf.algorithm != "argon2id" {
        return Err(AppError::Validation(
            "this backup was made by a newer NexTerm version; update NexTerm first".into(),
        ));
    }
    let nonce = B64.decode(&env.nonce).map_err(|_| AppError::Vault("the backup file is damaged".into()))?;
    let ct = B64.decode(&env.ciphertext).map_err(|_| AppError::Vault("the backup file is damaged".into()))?;
    if nonce.len() != 24 {
        return Err(AppError::Vault("the backup file is damaged".into()));
    }
    let key = derive(password, &env.kdf)?;
    let cipher = XChaCha20Poly1305::new(Key::from_slice(key.as_ref()));
    let plain = Zeroizing::new(
        cipher
            .decrypt(XNonce::from_slice(&nonce), ct.as_ref())
            .map_err(|_| AppError::Vault("wrong backup password".into()))?,
    );
    serde_json::from_slice(&plain).map_err(|_| AppError::Vault("the backup file is damaged".into()))
}

/// Writes the embedded database bytes to a scratch file and inspects it with the
/// normal backup validator (SQLite integrity, NexTerm schema, not-from-newer).
/// Returns the staged DB scratch path (caller renames/removes it) and its info.
async fn stage_embedded_db(payload: &Payload, work_dir: &Path) -> AppResult<(PathBuf, backup::BackupInfo)> {
    let bytes = B64.decode(&payload.db).map_err(|_| AppError::Vault("the backup file is damaged".into()))?;
    std::fs::create_dir_all(work_dir)?;
    let tmp = scratch(work_dir, "db");
    std::fs::write(&tmp, &bytes)?;
    match backup::inspect_backup(&tmp).await {
        Ok(info) => Ok((tmp, info)),
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            Err(e)
        }
    }
}

/// Builds the summary from a decrypted payload and its validated embedded DB.
fn summarize(payload: &Payload, db_info: &backup::BackupInfo, path: &Path) -> FullBackupInfo {
    FullBackupInfo {
        app_version: payload.app_version.clone(),
        created_at: payload.created_at.clone(),
        schema_version: db_info.schema_version,
        sessions: db_info.sessions,
        credentials: payload.secrets.len() as i64,
        ssh_keys: db_info.ssh_keys,
        managed_key_files: payload.managed_keys.len() as i64,
        path: path.to_string_lossy().into(),
    }
}

/// Writes `data` to `dest` privately (0600 on unix) and atomically (temp + rename).
fn write_private(dest: &Path, data: &[u8]) -> AppResult<()> {
    if let Some(dir) = dest.parent() {
        std::fs::create_dir_all(dir)
            .map_err(|e| AppError::Other(format!("cannot create the destination folder: {e}")))?;
    }
    let tmp = scratch(dest.parent().unwrap_or(Path::new(".")), "tmp");
    {
        use std::io::Write;
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp).map_err(|e| AppError::Other(format!("cannot write the backup: {e}")))?;
        let r = f.write_all(data).and_then(|_| f.sync_all());
        if let Err(e) = r {
            let _ = std::fs::remove_file(&tmp);
            return Err(AppError::Other(format!("cannot write the backup: {e}")));
        }
    }
    std::fs::rename(&tmp, dest).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        AppError::Other(format!("cannot write the backup: {e}"))
    })
}

/// Builds and writes a full encrypted backup to `dest`.
///
/// `data_dir` is the live data directory (its `keys/` subfolder holds managed
/// key files; a scratch file for the DB snapshot is written there too).
pub async fn create(
    db: &Db,
    vault: &dyn SecretStore,
    data_dir: &Path,
    app_version: &str,
    password: &str,
    dest: &Path,
) -> AppResult<FullBackupInfo> {
    check_password(password)?;

    // 1. A consistent copy of the database (VACUUM INTO flushes the WAL).
    std::fs::create_dir_all(data_dir)?;
    let db_tmp = scratch(data_dir, "snap.db");
    let _ = std::fs::remove_file(&db_tmp);
    let snap = async {
        sqlx::query("VACUUM INTO ?").bind(db_tmp.to_string_lossy().to_string()).execute(&db.pool).await?;
        std::fs::read(&db_tmp).map_err(AppError::from)
    }
    .await;
    let _ = std::fs::remove_file(&db_tmp);
    let db_bytes = snap?;

    // 2. Managed key files (only rows that are managed and still present on disk).
    let mut managed_keys = Vec::new();
    let mut missing = 0usize;
    let rows: Vec<(Option<String>,)> =
        sqlx::query_as("SELECT private_key_path FROM ssh_keys WHERE managed = 1 AND private_key_path IS NOT NULL")
            .fetch_all(&db.pool)
            .await?;
    let mut seen = std::collections::HashSet::new();
    for (path,) in rows.into_iter().flat_map(|r| r.0.map(|p| (p,))) {
        for candidate in [path.clone(), format!("{path}.pub")] {
            let Some(name) = base_name(&candidate) else { continue };
            if !seen.insert(name.clone()) {
                continue;
            }
            match std::fs::read(&candidate) {
                Ok(bytes) => managed_keys.push(ManagedKey { file_name: name, data_b64: B64.encode(bytes) }),
                Err(_) if candidate.ends_with(".pub") => {} // a missing .pub is not an error
                Err(_) => missing += 1,
            }
        }
    }
    if missing > 0 {
        tracing::warn!(missing, "some managed key files were not found on disk and were skipped");
    }

    // 3. Secret VALUES from the live store, keyed by vault_ref ("credential:<id>").
    let refs: Vec<(String,)> = sqlx::query_as("SELECT vault_ref FROM credentials").fetch_all(&db.pool).await?;
    let mut secrets = BTreeMap::new();
    for (vref,) in refs {
        if let Some(value) = vault.get(&vref)? {
            secrets.insert(vref, value);
        }
    }

    // 4. Assemble, encrypt, write.
    let payload = Payload {
        app_version: app_version.to_string(),
        created_at: chrono::Utc::now().to_rfc3339(),
        db: B64.encode(&db_bytes),
        managed_keys,
        secrets,
    };
    let plain = Zeroizing::new(serde_json::to_vec(&payload).map_err(AppError::from)?);

    use chacha20poly1305::aead::rand_core::RngCore;
    let mut salt = [0u8; 16];
    OsRng.fill_bytes(&mut salt);
    let kdf =
        Kdf { algorithm: "argon2id".into(), salt: B64.encode(salt), m_cost: M_COST_KIB, t_cost: T_COST, p_cost: 1 };
    let key = derive(password, &kdf)?;
    let cipher = XChaCha20Poly1305::new(Key::from_slice(key.as_ref()));
    let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
    let ct =
        cipher.encrypt(&nonce, plain.as_ref()).map_err(|_| AppError::Vault("could not encrypt the backup".into()))?;
    let env = Envelope {
        format: FORMAT.into(),
        version: ENVELOPE_VERSION,
        kdf,
        nonce: B64.encode(nonce),
        ciphertext: B64.encode(ct),
    };
    let data = serde_json::to_vec(&env).map_err(AppError::from)?;
    write_private(dest, &data)?;

    // Summarize from the snapshot we just took (no need to decrypt what we wrote).
    let db_scratch = scratch(data_dir, "verify.db");
    std::fs::write(&db_scratch, &db_bytes)?;
    let info = backup::inspect_backup(&db_scratch).await;
    let _ = std::fs::remove_file(&db_scratch);
    let db_info = info?;
    Ok(summarize(&payload, &db_info, dest))
}

/// Decrypts and validates an archive without applying it. Confirms the password
/// (wrong one => clear error) and refuses an archive from a newer NexTerm.
pub async fn inspect(data_dir: &Path, app_version: &str, password: &str, src: &Path) -> AppResult<FullBackupInfo> {
    check_password(password)?;
    let payload = open_archive(password, src)?;
    if is_newer(&payload.app_version, app_version) {
        return Err(AppError::Validation(
            "this backup was made by a newer NexTerm version; update NexTerm first".into(),
        ));
    }
    let (db_scratch, db_info) = stage_embedded_db(&payload, data_dir).await?;
    let _ = std::fs::remove_file(&db_scratch);
    Ok(summarize(&payload, &db_info, src))
}

/// Restores an archive.
///
/// Ordering guarantee: the database is validated and staged for the next start
/// FIRST (as a pending-restore file, exactly like the normal restore — the live
/// database is left untouched and kept aside at the next launch). Only then are
/// the managed key files written and the secrets re-inserted into the live
/// store. Consequently a failure can never leave secrets written for a database
/// that was not staged; at worst the DB is staged and some keys/secrets are
/// written, which the next start reconciles. The password is verified (by
/// decrypting) before anything is touched.
pub async fn restore(
    db: &Db,
    vault: &dyn SecretStore,
    data_dir: &Path,
    database: &Path,
    app_version: &str,
    password: &str,
    src: &Path,
) -> AppResult<FullBackupInfo> {
    let _ = db; // kept for signature symmetry / future use; the staged file is edited directly.
    check_password(password)?;
    let payload = open_archive(password, src)?;
    if is_newer(&payload.app_version, app_version) {
        return Err(AppError::Validation(
            "this backup was made by a newer NexTerm version; update NexTerm first".into(),
        ));
    }

    // --- 1. Stage the database (validated) as the pending restore. ---
    let (db_scratch, db_info) = stage_embedded_db(&payload, data_dir).await?;
    let stage = stage_restore(&db_scratch, database).await;
    let _ = std::fs::remove_file(&db_scratch);
    stage?;
    let pending = pending_path(database);

    // --- 2. Rewrite managed key paths in the STAGED db to this machine's keys dir. ---
    // Absolute paths differ across machines; match managed rows by file name.
    let keys_dir = data_dir.join("keys");
    if let Err(e) = rewrite_key_paths(&pending, &keys_dir).await {
        let _ = backup::cancel_restore(database);
        return Err(e);
    }

    // --- 3. Write the managed key files into the current keys dir. ---
    std::fs::create_dir_all(&keys_dir).map_err(|e| AppError::Other(format!("cannot create the keys folder: {e}")))?;
    for k in &payload.managed_keys {
        // Guard against path traversal from a crafted archive.
        let Some(name) = base_name(&k.file_name) else { continue };
        let bytes = B64.decode(&k.data_b64).map_err(|_| AppError::Vault("the backup file is damaged".into()))?;
        let mut bytes = Zeroizing::new(bytes);
        let is_private = !name.ends_with(".pub");
        let dest = keys_dir.join(&name);
        let r = write_key_file(&dest, &bytes, is_private);
        bytes.zeroize();
        r?;
    }

    // --- 4. Re-insert the secret values into the live store. ---
    for (vref, value) in &payload.secrets {
        vault.set(vref, value).map_err(|e| match e {
            AppError::Vault(m) if m.contains("locked") => {
                AppError::Vault("unlock the vault with its master password before restoring".into())
            }
            other => other,
        })?;
    }
    Ok(summarize(&payload, &db_info, src))
}

/// Opens the staged (pending) database and points every managed key row at the
/// current machine's keys directory, matched by file name.
async fn rewrite_key_paths(pending: &Path, keys_dir: &Path) -> AppResult<()> {
    let opts = SqliteConnectOptions::from_str("sqlite://")?.filename(pending);
    let pool = SqlitePoolOptions::new().max_connections(1).connect_with(opts).await?;
    let result = async {
        let rows: Vec<(String, Option<String>)> =
            sqlx::query_as("SELECT id, private_key_path FROM ssh_keys WHERE managed = 1").fetch_all(&pool).await?;
        for (id, path) in rows {
            let Some(name) = path.as_deref().and_then(base_name) else { continue };
            let new_path = keys_dir.join(&name);
            sqlx::query("UPDATE ssh_keys SET private_key_path = ? WHERE id = ?")
                .bind(new_path.to_string_lossy().to_string())
                .bind(id)
                .execute(&pool)
                .await?;
        }
        Ok::<(), AppError>(())
    }
    .await;
    pool.close().await;
    result
}

fn write_key_file(dest: &Path, data: &[u8], private: bool) -> AppResult<()> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(if private { 0o600 } else { 0o644 });
    }
    #[cfg(not(unix))]
    let _ = private;
    let mut f = opts.open(dest).map_err(|e| AppError::Other(format!("cannot write the key file: {e}")))?;
    f.write_all(data).and_then(|_| f.sync_all()).map_err(|e| AppError::Other(format!("cannot write the key file: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::tools::NewKey;
    use crate::models::{CredentialInput, CredentialKind};
    use crate::security::secrets::{vault_ref, MemorySecretStore};

    const APP: &str = "0.4.0";

    async fn seed(dir: &Path) -> (Db, MemorySecretStore, String) {
        let db = Db::open(&dir.join("nexterm.db")).await.unwrap();
        // A session.
        let input: crate::models::SessionInput =
            serde_json::from_value(serde_json::json!({ "name": "web-01", "protocol": "ssh", "host": "web.lan" }))
                .unwrap();
        db.create_session(input).await.unwrap();
        // A credential with a secret stored in the live store.
        let store = MemorySecretStore::default();
        let cred = db
            .create_credential(
                CredentialInput {
                    name: "prod".into(),
                    kind: CredentialKind::Password,
                    username: Some("deploy".into()),
                    description: None,
                    secret: Some("hunter2".into()),
                },
                &store,
            )
            .await
            .unwrap();
        // A managed key file on disk, registered in the DB.
        let keys_dir = dir.join("keys");
        std::fs::create_dir_all(&keys_dir).unwrap();
        let key_path = keys_dir.join("web_01_abcd1234");
        std::fs::write(&key_path, b"-----BEGIN PRIVATE KEY-----\nsecretkeybytes\n").unwrap();
        std::fs::write(key_path.with_extension("pub"), b"ssh-ed25519 AAAA test\n").unwrap();
        db.insert_ssh_key(NewKey {
            name: "web key",
            key_type: "ed25519",
            fingerprint: "SHA256:xxx",
            public_key: "ssh-ed25519 AAAA test",
            private_key_path: &key_path.to_string_lossy(),
            managed: true,
            encrypted: false,
        })
        .await
        .unwrap();
        (db, store, cred.id)
    }

    #[tokio::test]
    async fn roundtrip_restores_db_secret_and_key_bytes() {
        let src_dir = tempfile::tempdir().unwrap();
        let (db, store, cred_id) = seed(src_dir.path()).await;

        let archive = src_dir.path().join("out.nxbackup");
        let info = create(&db, &store, src_dir.path(), APP, "correct horse", &archive).await.unwrap();
        assert_eq!(info.sessions, 1);
        assert_eq!(info.credentials, 1);
        assert_eq!(info.ssh_keys, 1);
        assert!(info.managed_key_files >= 1);
        db.pool.close().await;

        // The archive holds nothing in clear.
        let raw = std::fs::read_to_string(&archive).unwrap();
        assert!(!raw.contains("hunter2"));
        assert!(!raw.contains("secretkeybytes"));
        assert!(raw.contains(FORMAT));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&archive).unwrap().permissions().mode() & 0o777, 0o600);
        }

        // Inspect confirms the password and counts.
        let ins = inspect(src_dir.path(), APP, "correct horse", &archive).await.unwrap();
        assert_eq!(ins.sessions, 1);
        assert_eq!(ins.credentials, 1);

        // Restore into a fresh data dir + fresh store.
        let dst_dir = tempfile::tempdir().unwrap();
        let database = dst_dir.path().join("nexterm.db");
        let dst_store = MemorySecretStore::default();
        let fresh = Db::open(&database).await.unwrap();
        fresh.pool.close().await;
        let rinfo =
            restore(&fresh, &dst_store, dst_dir.path(), &database, APP, "correct horse", &archive).await.unwrap();
        assert_eq!(rinfo.sessions, 1);
        assert_eq!(rinfo.credentials, 1);

        // The secret is back in the destination store, under the same ref.
        assert_eq!(dst_store.get(&vault_ref(&cred_id)).unwrap().as_deref(), Some("hunter2"));
        // Apply the staged DB and reopen it.
        backup::apply_pending_restore(&database).unwrap().expect("restore applied");
        let restored = Db::open(&database).await.unwrap();
        let sessions = restored.list_sessions().await.unwrap();
        assert_eq!(sessions.len(), 1);
        let keys = restored.list_ssh_keys().await.unwrap();
        assert_eq!(keys.len(), 1);
        // The key path was rewritten to the new keys dir and the bytes are back.
        let new_path = keys[0].private_key_path.clone().unwrap();
        assert!(new_path.starts_with(&dst_dir.path().join("keys").to_string_lossy().to_string()));
        assert_eq!(std::fs::read(&new_path).unwrap(), b"-----BEGIN PRIVATE KEY-----\nsecretkeybytes\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&new_path).unwrap().permissions().mode() & 0o777, 0o600);
        }
    }

    #[tokio::test]
    async fn wrong_password_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let (db, store, _) = seed(dir.path()).await;
        let archive = dir.path().join("out.nxbackup");
        create(&db, &store, dir.path(), APP, "correct horse", &archive).await.unwrap();
        db.pool.close().await;
        let err = inspect(dir.path(), APP, "wrong password", &archive).await.unwrap_err();
        assert!(matches!(&err, AppError::Vault(m) if m.contains("wrong backup password")), "{err}");
    }

    #[tokio::test]
    async fn tampered_ciphertext_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let (db, store, _) = seed(dir.path()).await;
        let archive = dir.path().join("out.nxbackup");
        create(&db, &store, dir.path(), APP, "correct horse", &archive).await.unwrap();
        db.pool.close().await;
        let mut env: serde_json::Value = serde_json::from_slice(&std::fs::read(&archive).unwrap()).unwrap();
        let ct = env["ciphertext"].as_str().unwrap().to_string();
        let mut bytes = B64.decode(ct).unwrap();
        bytes[0] ^= 1;
        env["ciphertext"] = B64.encode(bytes).into();
        std::fs::write(&archive, serde_json::to_vec(&env).unwrap()).unwrap();
        assert!(inspect(dir.path(), APP, "correct horse", &archive).await.is_err());
    }

    #[tokio::test]
    async fn newer_app_version_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let (db, store, _) = seed(dir.path()).await;
        let archive = dir.path().join("out.nxbackup");
        // Create with a far-future app version, then inspect as an older app.
        create(&db, &store, dir.path(), "99.0.0", "correct horse", &archive).await.unwrap();
        db.pool.close().await;
        let err = inspect(dir.path(), "0.4.0", "correct horse", &archive).await.unwrap_err();
        assert!(matches!(&err, AppError::Validation(m) if m.contains("newer NexTerm")), "{err}");
    }

    #[test]
    fn version_compare() {
        assert!(is_newer("0.5.0", "0.4.0"));
        assert!(is_newer("1.0.0", "0.9.9"));
        assert!(!is_newer("0.4.0", "0.4.0"));
        assert!(!is_newer("0.3.0", "0.4.0"));
        assert!(!is_newer("0.4.0-beta", "0.4.0"));
        // Unparseable -> treated as not newer (schema guard decides).
        assert!(!is_newer("weird", "0.4.0"));
    }

    #[test]
    fn base_name_handles_both_separators() {
        assert_eq!(base_name("/home/u/keys/abc").as_deref(), Some("abc"));
        assert_eq!(base_name("C:\\Users\\u\\keys\\abc").as_deref(), Some("abc"));
        assert_eq!(base_name("plain").as_deref(), Some("plain"));
    }
}
