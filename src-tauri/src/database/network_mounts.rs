//! Standalone network drives (SMB/CIFS, WebDAV, FTP) persisted for the Mounts
//! view. Mirrors `database/snippets.rs`. The password lives in the OS vault
//! (keyed by the row id), never in this table — only `has_password` is derived
//! from the vault when rows are read.

use sqlx::Row;

use super::{opt_u16, Db};
use crate::error::{AppError, AppResult};
use crate::models::{new_id, now, NetworkMount, NetworkMountInput, NetworkMountType};
use crate::security::secrets::{network_mount_vault_ref, SecretStore};

fn row_to_network_mount(r: &sqlx::sqlite::SqliteRow, has_password: bool) -> AppResult<NetworkMount> {
    Ok(NetworkMount {
        id: r.get("id"),
        name: r.get("name"),
        kind: NetworkMountType::parse(r.get("type"))?,
        host: r.get("host"),
        port: opt_u16(r.get("port")),
        share: r.get("share"),
        url: r.get("url"),
        domain: r.get("domain"),
        vendor: r.get("vendor"),
        username: r.get("username"),
        remote_path: r.get("remote_path"),
        drive_letter: r.get("drive_letter"),
        mount_path: r.get("mount_path"),
        cache_mode: r.get("cache_mode"),
        cache_max_size: r.get("cache_max_size"),
        explicit_tls: r.get::<i64, _>("explicit_tls") != 0,
        auto_mount: r.get::<i64, _>("auto_mount") != 0,
        has_password,
        created_at: r.get("created_at"),
        updated_at: r.get("updated_at"),
    })
}

impl Db {
    pub async fn list_network_mounts(&self, vault: &dyn SecretStore) -> AppResult<Vec<NetworkMount>> {
        let rows =
            sqlx::query("SELECT * FROM network_mounts ORDER BY name COLLATE NOCASE").fetch_all(&self.pool).await?;
        rows.iter()
            .map(|r| {
                let id: String = r.get("id");
                let has = vault.get(&network_mount_vault_ref(&id)).map(|s| s.is_some()).unwrap_or(false);
                row_to_network_mount(r, has)
            })
            .collect()
    }

    pub async fn get_network_mount(&self, id: &str, vault: &dyn SecretStore) -> AppResult<NetworkMount> {
        let r = sqlx::query("SELECT * FROM network_mounts WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("network mount {id}")))?;
        let has = vault.get(&network_mount_vault_ref(id)).map(|s| s.is_some()).unwrap_or(false);
        row_to_network_mount(&r, has)
    }

    /// Creates a network drive. When the input carries a non-empty password it is
    /// written to the vault first (so nothing is persisted if the vault fails).
    pub async fn create_network_mount(
        &self,
        input: NetworkMountInput,
        vault: &dyn SecretStore,
    ) -> AppResult<NetworkMount> {
        let input = input.validate()?;
        let id = new_id();
        let vref = network_mount_vault_ref(&id);
        if let Some(pw) = input.password.as_deref().filter(|p| !p.is_empty()) {
            vault.set(&vref, pw)?;
        }
        let ts = now();
        let res = sqlx::query(
            "INSERT INTO network_mounts
             (id, name, type, host, port, share, url, domain, vendor, username, remote_path,
              drive_letter, mount_path, cache_mode, cache_max_size, explicit_tls, auto_mount,
              created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(&input.name)
        .bind(input.kind.as_str())
        .bind(&input.host)
        .bind(input.port.map(i64::from))
        .bind(&input.share)
        .bind(&input.url)
        .bind(&input.domain)
        .bind(&input.vendor)
        .bind(&input.username)
        .bind(&input.remote_path)
        .bind(&input.drive_letter)
        .bind(&input.mount_path)
        .bind(&input.cache_mode)
        .bind(&input.cache_max_size)
        .bind(i64::from(input.explicit_tls))
        .bind(i64::from(input.auto_mount))
        .bind(&ts)
        .bind(&ts)
        .execute(&self.pool)
        .await;
        if let Err(e) = res {
            let _ = vault.delete(&vref);
            return Err(e.into());
        }
        self.get_network_mount(&id, vault).await
    }

    /// Updates a network drive. A `Some` password replaces the stored one (or
    /// clears it when empty); `None` leaves the vault untouched.
    pub async fn update_network_mount(
        &self,
        id: &str,
        input: NetworkMountInput,
        vault: &dyn SecretStore,
    ) -> AppResult<NetworkMount> {
        let input = input.validate()?;
        let exists: Option<String> = sqlx::query_scalar("SELECT id FROM network_mounts WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?;
        if exists.is_none() {
            return Err(AppError::NotFound(format!("network mount {id}")));
        }
        let vref = network_mount_vault_ref(id);
        if let Some(pw) = input.password.as_deref() {
            if pw.is_empty() {
                vault.delete(&vref)?;
            } else {
                vault.set(&vref, pw)?;
            }
        }
        sqlx::query(
            "UPDATE network_mounts SET
               name = ?, type = ?, host = ?, port = ?, share = ?, url = ?, domain = ?, vendor = ?,
               username = ?, remote_path = ?, drive_letter = ?, mount_path = ?, cache_mode = ?,
               cache_max_size = ?, explicit_tls = ?, auto_mount = ?, updated_at = ?
             WHERE id = ?",
        )
        .bind(&input.name)
        .bind(input.kind.as_str())
        .bind(&input.host)
        .bind(input.port.map(i64::from))
        .bind(&input.share)
        .bind(&input.url)
        .bind(&input.domain)
        .bind(&input.vendor)
        .bind(&input.username)
        .bind(&input.remote_path)
        .bind(&input.drive_letter)
        .bind(&input.mount_path)
        .bind(&input.cache_mode)
        .bind(&input.cache_max_size)
        .bind(i64::from(input.explicit_tls))
        .bind(i64::from(input.auto_mount))
        .bind(now())
        .bind(id)
        .execute(&self.pool)
        .await?;
        self.get_network_mount(id, vault).await
    }

    pub async fn delete_network_mount(&self, id: &str, vault: &dyn SecretStore) -> AppResult<()> {
        let n =
            sqlx::query("DELETE FROM network_mounts WHERE id = ?").bind(id).execute(&self.pool).await?.rows_affected();
        if n == 0 {
            return Err(AppError::NotFound(format!("network mount {id}")));
        }
        // Best-effort: drop the stored password too.
        let _ = vault.delete(&network_mount_vault_ref(id));
        Ok(())
    }

    /// Resolves a network drive's stored password from the vault, if any.
    /// Internal use only — never exposed through an IPC command.
    pub async fn resolve_network_mount_password(&self, id: &str, vault: &dyn SecretStore) -> AppResult<Option<String>> {
        vault.get(&network_mount_vault_ref(id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::secrets::MemorySecretStore;

    fn smb_input(name: &str) -> NetworkMountInput {
        NetworkMountInput {
            name: name.into(),
            kind: NetworkMountType::Smb,
            host: Some("fileserver.lan".into()),
            port: None,
            share: Some("public".into()),
            url: None,
            domain: Some("CORP".into()),
            vendor: None,
            username: Some("alice".into()),
            remote_path: Some("projects".into()),
            drive_letter: Some("Y".into()),
            mount_path: None,
            cache_mode: Some("full".into()),
            cache_max_size: Some("10G".into()),
            explicit_tls: false,
            auto_mount: true,
            password: Some("hunter2".into()),
        }
    }

    #[tokio::test]
    async fn crud_roundtrip_keeps_password_in_vault_only() {
        let db = Db::open_memory().await.unwrap();
        let vault = MemorySecretStore::default();
        assert!(db.list_network_mounts(&vault).await.unwrap().is_empty());

        let created = db.create_network_mount(smb_input("Files"), &vault).await.unwrap();
        assert_eq!(created.name, "Files");
        assert_eq!(created.kind, NetworkMountType::Smb);
        assert_eq!(created.share.as_deref(), Some("public"));
        assert!(created.auto_mount);
        assert!(created.has_password);
        // Password is in the vault, under the row-id key.
        assert_eq!(
            vault.get(&network_mount_vault_ref(&created.id)).unwrap().as_deref(),
            Some("hunter2"),
            "password stored in the vault"
        );
        // ...and never in the DB row.
        let raw: Option<String> = sqlx::query_scalar(
            "SELECT group_concat(name) FROM pragma_table_info('network_mounts') WHERE name='password'",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert!(raw.is_none(), "there is no password column in the table");

        // Update without a password leaves the vault untouched.
        let mut edit = smb_input("Files renamed");
        edit.password = None;
        let updated = db.update_network_mount(&created.id, edit, &vault).await.unwrap();
        assert_eq!(updated.name, "Files renamed");
        assert_eq!(vault.get(&network_mount_vault_ref(&created.id)).unwrap().as_deref(), Some("hunter2"));
        assert_eq!(updated.id, created.id, "id stable across updates");

        // Clearing the password empties the vault entry.
        let mut clear = smb_input("Files renamed");
        clear.password = Some(String::new());
        let cleared = db.update_network_mount(&created.id, clear, &vault).await.unwrap();
        assert!(!cleared.has_password);
        assert_eq!(vault.get(&network_mount_vault_ref(&created.id)).unwrap(), None);

        // Resolve helper reads back whatever is stored.
        assert_eq!(db.resolve_network_mount_password(&created.id, &vault).await.unwrap(), None);

        db.delete_network_mount(&created.id, &vault).await.unwrap();
        assert!(db.list_network_mounts(&vault).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn delete_also_removes_vault_secret() {
        let db = Db::open_memory().await.unwrap();
        let vault = MemorySecretStore::default();
        let created = db.create_network_mount(smb_input("Files"), &vault).await.unwrap();
        assert!(vault.get(&network_mount_vault_ref(&created.id)).unwrap().is_some());
        db.delete_network_mount(&created.id, &vault).await.unwrap();
        assert_eq!(vault.get(&network_mount_vault_ref(&created.id)).unwrap(), None, "vault secret removed on delete");
    }

    #[tokio::test]
    async fn rejects_invalid_and_missing() {
        let db = Db::open_memory().await.unwrap();
        let vault = MemorySecretStore::default();
        let mut bad = smb_input("   ");
        bad.password = None;
        assert!(db.create_network_mount(bad, &vault).await.is_err(), "empty name rejected");
        assert!(db.list_network_mounts(&vault).await.unwrap().is_empty(), "nothing persisted on failure");
        assert!(db.update_network_mount("nope", smb_input("x"), &vault).await.is_err(), "update missing -> not found");
        assert!(db.delete_network_mount("nope", &vault).await.is_err(), "delete missing -> not found");
    }
}
