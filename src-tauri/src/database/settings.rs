use std::collections::HashMap;

use sqlx::Row;

use super::Db;
use crate::error::{AppError, AppResult};
use crate::models::now;

/// Settings are stored as individual JSON values keyed by a dotted name
/// (e.g. `terminal.fontSize`). Keys are restricted to a safe charset.
fn validate_key(key: &str) -> AppResult<()> {
    if key.is_empty()
        || key.len() > 128
        || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
    {
        return Err(AppError::Validation(format!("invalid setting key '{key}'")));
    }
    Ok(())
}

impl Db {
    pub async fn get_settings(&self) -> AppResult<HashMap<String, serde_json::Value>> {
        let rows = sqlx::query("SELECT key, value FROM application_settings").fetch_all(&self.pool).await?;
        let mut map = HashMap::new();
        for r in rows {
            let v: String = r.get("value");
            if let Ok(json) = serde_json::from_str(&v) {
                map.insert(r.get("key"), json);
            }
        }
        Ok(map)
    }

    pub async fn set_settings(&self, values: HashMap<String, serde_json::Value>) -> AppResult<()> {
        let mut tx = self.pool.begin().await?;
        let ts = now();
        for (k, v) in values {
            validate_key(&k)?;
            let encoded = serde_json::to_string(&v)?;
            if encoded.len() > 64 * 1024 {
                return Err(AppError::Validation(format!("setting '{k}' is too large")));
            }
            sqlx::query(
                "INSERT INTO application_settings (key, value, updated_at) VALUES (?, ?, ?)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            )
            .bind(&k)
            .bind(encoded)
            .bind(&ts)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn reset_settings(&self) -> AppResult<()> {
        sqlx::query("DELETE FROM application_settings").execute(&self.pool).await?;
        Ok(())
    }

    pub async fn get_layout(&self, name: &str) -> AppResult<Option<serde_json::Value>> {
        let v: Option<String> = sqlx::query_scalar("SELECT layout FROM workspace_layouts WHERE name = ?")
            .bind(name)
            .fetch_optional(&self.pool)
            .await?;
        Ok(v.and_then(|s| serde_json::from_str(&s).ok()))
    }

    pub async fn save_layout(&self, name: &str, layout: &serde_json::Value) -> AppResult<()> {
        validate_key(name)?;
        let encoded = serde_json::to_string(layout)?;
        if encoded.len() > 512 * 1024 {
            return Err(AppError::Validation("layout is too large".into()));
        }
        let existing: Option<String> = sqlx::query_scalar("SELECT id FROM workspace_layouts WHERE name = ?")
            .bind(name)
            .fetch_optional(&self.pool)
            .await?;
        match existing {
            Some(id) => {
                sqlx::query("UPDATE workspace_layouts SET layout = ?, updated_at = ? WHERE id = ?")
                    .bind(encoded)
                    .bind(now())
                    .bind(id)
                    .execute(&self.pool)
                    .await?;
            }
            None => {
                sqlx::query("INSERT INTO workspace_layouts (id, name, layout, updated_at) VALUES (?, ?, ?, ?)")
                    .bind(crate::models::new_id())
                    .bind(name)
                    .bind(encoded)
                    .bind(now())
                    .execute(&self.pool)
                    .await?;
            }
        }
        Ok(())
    }
}
