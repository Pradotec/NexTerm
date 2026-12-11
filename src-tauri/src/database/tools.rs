//! SSH keys, tunnels and macros.

use sqlx::Row;

use super::Db;
use crate::error::{AppError, AppResult};
use crate::models::{
    new_id, now, Macro, MacroInput, MacroStep, MacroStepKind, SshKey, StepCondition, Tunnel, TunnelInput, TunnelKind,
};

fn row_to_key(r: &sqlx::sqlite::SqliteRow) -> SshKey {
    SshKey {
        id: r.get("id"),
        name: r.get("name"),
        key_type: r.get("key_type"),
        fingerprint: r.get("fingerprint"),
        public_key: r.get("public_key"),
        private_key_path: r.get("private_key_path"),
        passphrase_credential_id: r.get("passphrase_credential_id"),
        managed: r.get::<i64, _>("managed") != 0,
        encrypted: r.get::<i64, _>("encrypted") != 0,
        created_at: r.get("created_at"),
        updated_at: r.get("updated_at"),
    }
}

fn row_to_tunnel(r: &sqlx::sqlite::SqliteRow) -> AppResult<Tunnel> {
    Ok(Tunnel {
        id: r.get("id"),
        name: r.get("name"),
        session_id: r.get("session_id"),
        kind: TunnelKind::parse(r.get("kind"))?,
        bind_address: r.get("bind_address"),
        bind_port: r.get::<i64, _>("bind_port") as u16,
        target_host: r.get("target_host"),
        target_port: r.get::<Option<i64>, _>("target_port").map(|p| p as u16),
        auto_start: r.get::<i64, _>("auto_start") != 0,
        created_at: r.get("created_at"),
        updated_at: r.get("updated_at"),
    })
}

pub struct NewKey<'a> {
    pub name: &'a str,
    pub key_type: &'a str,
    pub fingerprint: &'a str,
    pub public_key: &'a str,
    pub private_key_path: &'a str,
    pub managed: bool,
    pub encrypted: bool,
}

impl Db {
    // ------------------------------------------------------------ keys ---

    pub async fn list_ssh_keys(&self) -> AppResult<Vec<SshKey>> {
        let rows = sqlx::query("SELECT * FROM ssh_keys ORDER BY name COLLATE NOCASE").fetch_all(&self.pool).await?;
        Ok(rows.iter().map(row_to_key).collect())
    }

    pub async fn get_ssh_key(&self, id: &str) -> AppResult<SshKey> {
        sqlx::query("SELECT * FROM ssh_keys WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .map(|r| row_to_key(&r))
            .ok_or_else(|| AppError::NotFound(format!("ssh key {id}")))
    }

    pub async fn insert_ssh_key(&self, k: NewKey<'_>) -> AppResult<SshKey> {
        let name = k.name.trim();
        if name.is_empty() {
            return Err(AppError::Validation("key name is required".into()));
        }
        let id = new_id();
        let ts = now();
        sqlx::query(
            "INSERT INTO ssh_keys (id, name, key_type, fingerprint, public_key, private_key_path, managed, encrypted, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(name)
        .bind(k.key_type)
        .bind(k.fingerprint)
        .bind(k.public_key)
        .bind(k.private_key_path)
        .bind(k.managed as i64)
        .bind(k.encrypted as i64)
        .bind(&ts)
        .bind(&ts)
        .execute(&self.pool)
        .await?;
        self.get_ssh_key(&id).await
    }

    pub async fn update_ssh_key(
        &self,
        id: &str,
        name: &str,
        passphrase_credential_id: Option<&str>,
    ) -> AppResult<SshKey> {
        let name = name.trim();
        if name.is_empty() {
            return Err(AppError::Validation("key name is required".into()));
        }
        let n = sqlx::query("UPDATE ssh_keys SET name = ?, passphrase_credential_id = ?, updated_at = ? WHERE id = ?")
            .bind(name)
            .bind(passphrase_credential_id)
            .bind(now())
            .bind(id)
            .execute(&self.pool)
            .await?
            .rows_affected();
        if n == 0 {
            return Err(AppError::NotFound(format!("ssh key {id}")));
        }
        self.get_ssh_key(id).await
    }

    pub async fn delete_ssh_key(&self, id: &str) -> AppResult<SshKey> {
        let key = self.get_ssh_key(id).await?;
        sqlx::query("DELETE FROM ssh_keys WHERE id = ?").bind(id).execute(&self.pool).await?;
        Ok(key)
    }

    /// Sessions using a key: (id, name).
    pub async fn sessions_using_key(&self, id: &str) -> AppResult<Vec<(String, String)>> {
        let rows = sqlx::query("SELECT id, name FROM sessions WHERE ssh_key_id = ? ORDER BY name")
            .bind(id)
            .fetch_all(&self.pool)
            .await?;
        Ok(rows.iter().map(|r| (r.get("id"), r.get("name"))).collect())
    }

    // --------------------------------------------------------- tunnels ---

    pub async fn list_tunnels(&self) -> AppResult<Vec<Tunnel>> {
        let rows = sqlx::query("SELECT * FROM tunnels ORDER BY name COLLATE NOCASE").fetch_all(&self.pool).await?;
        rows.iter().map(row_to_tunnel).collect()
    }

    pub async fn get_tunnel(&self, id: &str) -> AppResult<Tunnel> {
        let r = sqlx::query("SELECT * FROM tunnels WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("tunnel {id}")))?;
        row_to_tunnel(&r)
    }

    pub async fn save_tunnel(&self, id: Option<&str>, mut input: TunnelInput) -> AppResult<Tunnel> {
        input.validate()?;
        let session = self.get_session(&input.session_id).await?;
        if !matches!(session.protocol, crate::models::Protocol::Ssh | crate::models::Protocol::Sftp) {
            return Err(AppError::Validation("tunnels need an SSH session".into()));
        }
        // Two tunnels cannot listen on the same local port.
        if input.kind != TunnelKind::Remote {
            let clash: Option<String> = sqlx::query_scalar(
                "SELECT name FROM tunnels WHERE kind != 'remote' AND bind_port = ? AND bind_address = ? AND id != ?",
            )
            .bind(input.bind_port as i64)
            .bind(&input.bind_address)
            .bind(id.unwrap_or(""))
            .fetch_optional(&self.pool)
            .await?;
            if let Some(name) = clash {
                return Err(AppError::Conflict(format!(
                    "tunnel '{name}' already uses {}:{}",
                    input.bind_address, input.bind_port
                )));
            }
        }
        let ts = now();
        let id = match id {
            Some(id) => {
                let n = sqlx::query(
                    "UPDATE tunnels SET name=?, session_id=?, kind=?, bind_address=?, bind_port=?, target_host=?, target_port=?, auto_start=?, updated_at=? WHERE id=?",
                )
                .bind(&input.name)
                .bind(&input.session_id)
                .bind(input.kind.as_str())
                .bind(&input.bind_address)
                .bind(input.bind_port as i64)
                .bind(&input.target_host)
                .bind(input.target_port.map(|p| p as i64))
                .bind(input.auto_start as i64)
                .bind(&ts)
                .bind(id)
                .execute(&self.pool)
                .await?
                .rows_affected();
                if n == 0 {
                    return Err(AppError::NotFound(format!("tunnel {id}")));
                }
                id.to_string()
            }
            None => {
                let id = new_id();
                sqlx::query(
                    "INSERT INTO tunnels (id, name, session_id, kind, bind_address, bind_port, target_host, target_port, auto_start, created_at, updated_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                )
                .bind(&id)
                .bind(&input.name)
                .bind(&input.session_id)
                .bind(input.kind.as_str())
                .bind(&input.bind_address)
                .bind(input.bind_port as i64)
                .bind(&input.target_host)
                .bind(input.target_port.map(|p| p as i64))
                .bind(input.auto_start as i64)
                .bind(&ts)
                .bind(&ts)
                .execute(&self.pool)
                .await?;
                id
            }
        };
        self.get_tunnel(&id).await
    }

    pub async fn delete_tunnel(&self, id: &str) -> AppResult<()> {
        sqlx::query("DELETE FROM tunnels WHERE id = ?").bind(id).execute(&self.pool).await?;
        Ok(())
    }

    pub async fn auto_start_tunnels(&self, session_id: &str) -> AppResult<Vec<Tunnel>> {
        let rows = sqlx::query("SELECT * FROM tunnels WHERE session_id = ? AND auto_start = 1")
            .bind(session_id)
            .fetch_all(&self.pool)
            .await?;
        rows.iter().map(row_to_tunnel).collect()
    }

    // ---------------------------------------------------------- macros ---

    pub async fn list_macros(&self) -> AppResult<Vec<Macro>> {
        let rows =
            sqlx::query("SELECT * FROM macros ORDER BY sort_order, name COLLATE NOCASE").fetch_all(&self.pool).await?;
        let steps = sqlx::query("SELECT * FROM macro_steps ORDER BY macro_id, position").fetch_all(&self.pool).await?;
        let mut out = Vec::new();
        for r in rows {
            let id: String = r.get("id");
            let protocols: Vec<String> = serde_json::from_str(&r.get::<String, _>("protocols")).unwrap_or_default();
            out.push(Macro {
                steps: steps
                    .iter()
                    .filter(|s| s.get::<String, _>("macro_id") == id)
                    .map(|s| MacroStep {
                        kind: if s.get::<String, _>("kind") == "delay" {
                            MacroStepKind::Delay
                        } else {
                            MacroStepKind::Command
                        },
                        value: s.get("value"),
                        condition: StepCondition::parse(&s.get::<String, _>("condition")),
                    })
                    .collect(),
                id,
                name: r.get("name"),
                description: r.get("description"),
                shortcut: r.get("shortcut"),
                protocols,
                created_at: r.get("created_at"),
                updated_at: r.get("updated_at"),
            });
        }
        Ok(out)
    }

    pub async fn get_macro(&self, id: &str) -> AppResult<Macro> {
        self.list_macros()
            .await?
            .into_iter()
            .find(|m| m.id == id)
            .ok_or_else(|| AppError::NotFound(format!("macro {id}")))
    }

    pub async fn save_macro(&self, id: Option<&str>, mut input: MacroInput) -> AppResult<Macro> {
        input.validate()?;
        let ts = now();
        let mut tx = self.pool.begin().await?;
        let id = match id {
            Some(id) => {
                let n = sqlx::query(
                    "UPDATE macros SET name=?, description=?, shortcut=?, protocols=?, updated_at=? WHERE id=?",
                )
                .bind(&input.name)
                .bind(&input.description)
                .bind(&input.shortcut)
                .bind(serde_json::to_string(&input.protocols)?)
                .bind(&ts)
                .bind(id)
                .execute(&mut *tx)
                .await?
                .rows_affected();
                if n == 0 {
                    return Err(AppError::NotFound(format!("macro {id}")));
                }
                sqlx::query("DELETE FROM macro_steps WHERE macro_id = ?").bind(id).execute(&mut *tx).await?;
                id.to_string()
            }
            None => {
                let id = new_id();
                sqlx::query(
                    "INSERT INTO macros (id, name, description, shortcut, protocols, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                )
                .bind(&id)
                .bind(&input.name)
                .bind(&input.description)
                .bind(&input.shortcut)
                .bind(serde_json::to_string(&input.protocols)?)
                .bind(&ts)
                .bind(&ts)
                .execute(&mut *tx)
                .await?;
                id
            }
        };
        for (i, s) in input.steps.iter().enumerate() {
            sqlx::query(
                "INSERT INTO macro_steps (id, macro_id, position, kind, value, condition) VALUES (?, ?, ?, ?, ?, ?)",
            )
            .bind(new_id())
            .bind(&id)
            .bind(i as i64)
            .bind(if s.kind == MacroStepKind::Delay { "delay" } else { "command" })
            .bind(&s.value)
            .bind(s.condition.as_str())
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        self.get_macro(&id).await
    }

    pub async fn delete_macro(&self, id: &str) -> AppResult<()> {
        sqlx::query("DELETE FROM macros WHERE id = ?").bind(id).execute(&self.pool).await?;
        Ok(())
    }

    // ------------------------------------------------- command history ---

    pub async fn record_command(
        &self,
        session_id: Option<&str>,
        command: &str,
        source: &str,
        exit_status: Option<i64>,
    ) -> AppResult<()> {
        let session_id = match session_id {
            Some(id) => {
                sqlx::query_scalar::<_, String>("SELECT id FROM sessions WHERE id = ?")
                    .bind(id)
                    .fetch_optional(&self.pool)
                    .await?
            }
            None => None,
        };
        sqlx::query("INSERT INTO command_history (id, session_id, command, source, exit_status, created_at) VALUES (?, ?, ?, ?, ?, ?)")
            .bind(new_id())
            .bind(session_id)
            .bind(command.chars().take(4000).collect::<String>())
            .bind(source)
            .bind(exit_status)
            .bind(now())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn list_command_history(&self, limit: i64) -> AppResult<Vec<crate::models::CommandRecord>> {
        let rows = sqlx::query(
            "SELECT c.*, s.name AS session_name FROM command_history c LEFT JOIN sessions s ON s.id = c.session_id
             ORDER BY c.created_at DESC LIMIT ?",
        )
        .bind(limit.clamp(1, 10_000))
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .iter()
            .map(|r| crate::models::CommandRecord {
                id: r.get("id"),
                session_id: r.get("session_id"),
                session_name: r.get("session_name"),
                command: r.get("command"),
                source: r.get("source"),
                exit_status: r.get("exit_status"),
                created_at: r.get("created_at"),
            })
            .collect())
    }

    pub async fn clear_command_history(&self) -> AppResult<u64> {
        Ok(sqlx::query("DELETE FROM command_history").execute(&self.pool).await?.rows_affected())
    }
}
