use sqlx::Row;

use super::Db;
use crate::error::{AppError, AppResult};
use crate::models::{new_id, now, Credential, CredentialInput, CredentialKind};
use crate::security::secrets::{vault_ref, SecretStore};

fn row_to_credential(r: &sqlx::sqlite::SqliteRow, has_secret: bool) -> AppResult<Credential> {
    Ok(Credential {
        id: r.get("id"),
        name: r.get("name"),
        kind: CredentialKind::parse(r.get("kind"))?,
        username: r.get("username"),
        description: r.get("description"),
        has_secret,
        created_at: r.get("created_at"),
        updated_at: r.get("updated_at"),
    })
}

impl Db {
    pub async fn list_credentials(&self, vault: &dyn SecretStore) -> AppResult<Vec<Credential>> {
        let rows = sqlx::query("SELECT * FROM credentials ORDER BY name COLLATE NOCASE").fetch_all(&self.pool).await?;
        rows.iter()
            .map(|r| {
                let vref: String = r.get("vault_ref");
                let has = vault.get(&vref).map(|s| s.is_some()).unwrap_or(false);
                row_to_credential(r, has)
            })
            .collect()
    }

    pub async fn get_credential(&self, id: &str, vault: &dyn SecretStore) -> AppResult<Credential> {
        let r = sqlx::query("SELECT * FROM credentials WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("credential {id}")))?;
        let vref: String = r.get("vault_ref");
        let has = vault.get(&vref).map(|s| s.is_some()).unwrap_or(false);
        row_to_credential(&r, has)
    }

    pub async fn create_credential(&self, input: CredentialInput, vault: &dyn SecretStore) -> AppResult<Credential> {
        let name = input.name.trim().to_string();
        if name.is_empty() {
            return Err(AppError::Validation("credential name is required".into()));
        }
        let id = new_id();
        let vref = vault_ref(&id);
        // Store the secret first: if the vault fails, nothing is persisted.
        if let Some(secret) = input.secret.as_deref().filter(|s| !s.is_empty()) {
            vault.set(&vref, secret)?;
        }
        let ts = now();
        let res = sqlx::query(
            "INSERT INTO credentials (id, name, kind, username, vault_ref, description, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(&name)
        .bind(input.kind.as_str())
        .bind(input.username.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .bind(&vref)
        .bind(input.description.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .bind(&ts)
        .bind(&ts)
        .execute(&self.pool)
        .await;
        if let Err(e) = res {
            let _ = vault.delete(&vref);
            return Err(e.into());
        }
        self.get_credential(&id, vault).await
    }

    pub async fn update_credential(
        &self,
        id: &str,
        input: CredentialInput,
        vault: &dyn SecretStore,
    ) -> AppResult<Credential> {
        let name = input.name.trim().to_string();
        if name.is_empty() {
            return Err(AppError::Validation("credential name is required".into()));
        }
        let vref: String = sqlx::query_scalar("SELECT vault_ref FROM credentials WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("credential {id}")))?;
        if let Some(secret) = input.secret.as_deref() {
            if secret.is_empty() {
                vault.delete(&vref)?;
            } else {
                vault.set(&vref, secret)?;
            }
        }
        sqlx::query("UPDATE credentials SET name=?, kind=?, username=?, description=?, updated_at=? WHERE id=?")
            .bind(&name)
            .bind(input.kind.as_str())
            .bind(input.username.as_deref().map(str::trim).filter(|s| !s.is_empty()))
            .bind(input.description.as_deref().map(str::trim).filter(|s| !s.is_empty()))
            .bind(now())
            .bind(id)
            .execute(&self.pool)
            .await?;
        self.get_credential(id, vault).await
    }

    pub async fn delete_credential(&self, id: &str, vault: &dyn SecretStore) -> AppResult<()> {
        let vref: Option<String> = sqlx::query_scalar("SELECT vault_ref FROM credentials WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?;
        let Some(vref) = vref else {
            return Err(AppError::NotFound(format!("credential {id}")));
        };
        vault.delete(&vref)?;
        sqlx::query("DELETE FROM credentials WHERE id = ?").bind(id).execute(&self.pool).await?;
        Ok(())
    }

    /// Resolves the secret for a credential. Internal use only — never
    /// exposed through an IPC command.
    pub async fn resolve_secret(&self, id: &str, vault: &dyn SecretStore) -> AppResult<Option<String>> {
        let vref: Option<String> = sqlx::query_scalar("SELECT vault_ref FROM credentials WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?;
        match vref {
            Some(v) => vault.get(&v),
            None => Err(AppError::NotFound(format!("credential {id}"))),
        }
    }
}
