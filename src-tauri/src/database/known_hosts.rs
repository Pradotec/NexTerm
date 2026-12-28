use sqlx::Row;

use super::Db;
use crate::error::AppResult;
use crate::models::{new_id, now, HostKeyPrompt, KnownHost};

/// Result of checking a presented host key against the trust store.
#[derive(Debug, PartialEq, Eq)]
pub enum HostKeyStatus {
    Trusted,
    Unknown,
    Mismatch,
}

impl Db {
    /// The trusted host keys stored for a host:port, each as an OpenSSH
    /// `"<keytype> <base64>"` string (the form a known_hosts line ends with).
    /// Empty when the host has never been trusted. Used to hand rclone a
    /// known_hosts file so a mounted SFTP drive verifies the host like the
    /// terminal and file explorer do, instead of trusting it blindly.
    pub async fn trusted_host_keys(&self, host: &str, port: u16) -> AppResult<Vec<String>> {
        let rows = sqlx::query("SELECT public_key FROM known_hosts WHERE host = ? AND port = ?")
            .bind(host.to_lowercase())
            .bind(port as i64)
            .fetch_all(&self.pool)
            .await?;
        Ok(rows.iter().map(|r| r.get::<String, _>("public_key")).collect())
    }

    pub async fn check_host_key(
        &self,
        host: &str,
        port: u16,
        key_type: &str,
        public_key: &str,
    ) -> AppResult<HostKeyStatus> {
        let rows = sqlx::query("SELECT key_type, public_key FROM known_hosts WHERE host = ? AND port = ?")
            .bind(host.to_lowercase())
            .bind(port as i64)
            .fetch_all(&self.pool)
            .await?;
        if rows.is_empty() {
            return Ok(HostKeyStatus::Unknown);
        }
        for r in &rows {
            let kt: String = r.get("key_type");
            let pk: String = r.get("public_key");
            if kt == key_type {
                return Ok(if pk == public_key { HostKeyStatus::Trusted } else { HostKeyStatus::Mismatch });
            }
        }
        // Host known with a different key type: treat as unknown key type, but
        // the user must still confirm explicitly.
        Ok(HostKeyStatus::Unknown)
    }

    pub async fn trust_host_key(&self, p: &HostKeyPrompt) -> AppResult<()> {
        sqlx::query(
            "INSERT INTO known_hosts (id, host, port, key_type, fingerprint, public_key, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(host, port, key_type) DO UPDATE SET fingerprint = excluded.fingerprint,
                public_key = excluded.public_key, created_at = excluded.created_at",
        )
        .bind(new_id())
        .bind(p.host.to_lowercase())
        .bind(p.port as i64)
        .bind(&p.key_type)
        .bind(&p.fingerprint)
        .bind(&p.public_key)
        .bind(now())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn list_known_hosts(&self) -> AppResult<Vec<KnownHost>> {
        let rows = sqlx::query("SELECT * FROM known_hosts ORDER BY host, port").fetch_all(&self.pool).await?;
        Ok(rows
            .iter()
            .map(|r| KnownHost {
                id: r.get("id"),
                host: r.get("host"),
                port: r.get::<i64, _>("port") as u16,
                key_type: r.get("key_type"),
                fingerprint: r.get("fingerprint"),
                created_at: r.get("created_at"),
            })
            .collect())
    }

    pub async fn remove_known_host(&self, id: &str) -> AppResult<()> {
        sqlx::query("DELETE FROM known_hosts WHERE id = ?").bind(id).execute(&self.pool).await?;
        Ok(())
    }

    /// Renders every trusted host key as OpenSSH `known_hosts` file content:
    /// one `"<host>|[host]:port <keytype> <base64>"` line per stored key, in a
    /// stable order. Host keys are public, so this holds no secret. Reuses the
    /// same line format the SFTP mount hands to rclone (`mount::known_hosts_spec`).
    pub async fn export_known_hosts(&self) -> AppResult<String> {
        let rows = sqlx::query("SELECT host, port, public_key FROM known_hosts ORDER BY host, port, key_type")
            .fetch_all(&self.pool)
            .await?;
        let mut out = String::new();
        for r in &rows {
            let host: String = r.get("host");
            let port = r.get::<i64, _>("port") as u16;
            let public_key: String = r.get("public_key");
            let spec = crate::mount::known_hosts_spec(&host, port);
            out.push_str(&format!("{spec} {}\n", public_key.trim()));
        }
        Ok(out)
    }
}
