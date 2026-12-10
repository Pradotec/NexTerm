use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use sqlx::{Row, Sqlite, Transaction};

use super::{opt_u16, Db};
use crate::error::{AppError, AppResult};
use crate::models::{new_id, now, AuthMethod, Environment, Protocol, Session, SessionInput, SessionOptions};

fn row_to_session(r: &sqlx::sqlite::SqliteRow, tags: Vec<String>) -> AppResult<Session> {
    let options: SessionOptions = serde_json::from_str(r.get::<&str, _>("options")).unwrap_or_default();
    Ok(Session {
        id: r.get("id"),
        name: r.get("name"),
        protocol: Protocol::parse(r.get("protocol"))?,
        host: r.get("host"),
        port: opt_u16(r.get("port")),
        username: r.get("username"),
        auth_method: AuthMethod::parse(r.get("auth_method"))?,
        credential_id: r.get("credential_id"),
        ssh_key_id: r.get("ssh_key_id"),
        private_key_path: r.get("private_key_path"),
        folder_id: r.get("folder_id"),
        environment: Environment::parse(r.get("environment"))?,
        favorite: r.get::<i64, _>("favorite") != 0,
        color: r.get("color"),
        icon: r.get("icon"),
        description: r.get("description"),
        options,
        tags,
        sort_order: r.get("sort_order"),
        last_connected_at: r.get("last_connected_at"),
        created_at: r.get("created_at"),
        updated_at: r.get("updated_at"),
    })
}

/// Partial update applied to many sessions at once (bulk edit).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BulkSessionUpdate {
    /// `Some(None)` moves to root, `None` leaves unchanged.
    #[serde(default, with = "double_option")]
    pub folder_id: Option<Option<String>>,
    pub environment: Option<Environment>,
    pub favorite: Option<bool>,
    pub add_tags: Vec<String>,
    pub remove_tags: Vec<String>,
}

mod double_option {
    use serde::{Deserialize, Deserializer};
    pub fn deserialize<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
    where
        D: Deserializer<'de>,
        T: Deserialize<'de>,
    {
        Option::<T>::deserialize(d).map(Some)
    }
}

/// Portable export format. Credentials are exported as *references only*
/// (credential name), never as secrets.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExport {
    pub format: String,
    pub version: u32,
    pub exported_at: String,
    pub folders: Vec<ExportFolder>,
    pub sessions: Vec<ExportSession>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportFolder {
    pub id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSession {
    #[serde(flatten)]
    pub input: SessionInput,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub folders: usize,
    pub sessions: usize,
    pub skipped: Vec<String>,
}

pub const EXPORT_FORMAT: &str = "nexterm.sessions";

impl Db {
    async fn tags_by_session(&self) -> AppResult<HashMap<String, Vec<String>>> {
        let rows = sqlx::query(
            "SELECT st.session_id, t.name FROM session_tags st JOIN tags t ON t.id = st.tag_id
             ORDER BY t.name COLLATE NOCASE",
        )
        .fetch_all(&self.pool)
        .await?;
        let mut map: HashMap<String, Vec<String>> = HashMap::new();
        for r in rows {
            map.entry(r.get("session_id")).or_default().push(r.get("name"));
        }
        Ok(map)
    }

    pub async fn list_sessions(&self) -> AppResult<Vec<Session>> {
        let mut tags = self.tags_by_session().await?;
        let rows = sqlx::query("SELECT * FROM sessions ORDER BY sort_order, name COLLATE NOCASE")
            .fetch_all(&self.pool)
            .await?;
        rows.iter()
            .map(|r| {
                let id: String = r.get("id");
                row_to_session(r, tags.remove(&id).unwrap_or_default())
            })
            .collect()
    }

    pub async fn get_session(&self, id: &str) -> AppResult<Session> {
        let row = sqlx::query("SELECT * FROM sessions WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("session {id}")))?;
        let tags: Vec<String> = sqlx::query_scalar(
            "SELECT t.name FROM session_tags st JOIN tags t ON t.id = st.tag_id WHERE st.session_id = ?
             ORDER BY t.name COLLATE NOCASE",
        )
        .bind(id)
        .fetch_all(&self.pool)
        .await?;
        row_to_session(&row, tags)
    }

    async fn check_refs(&self, input: &SessionInput) -> AppResult<()> {
        if let Some(f) = &input.folder_id {
            self.get_folder(f).await?;
        }
        if let Some(c) = &input.credential_id {
            let exists: Option<String> = sqlx::query_scalar("SELECT id FROM credentials WHERE id = ?")
                .bind(c)
                .fetch_optional(&self.pool)
                .await?;
            if exists.is_none() {
                return Err(AppError::NotFound(format!("credential {c}")));
            }
        }
        Ok(())
    }

    pub async fn create_session(&self, input: SessionInput) -> AppResult<Session> {
        let input = input.validate()?;
        self.check_refs(&input).await?;
        let id = new_id();
        let mut tx = self.pool.begin().await?;
        insert_session(&mut tx, &id, &input).await?;
        tx.commit().await?;
        self.get_session(&id).await
    }

    pub async fn update_session(&self, id: &str, input: SessionInput) -> AppResult<Session> {
        let input = input.validate()?;
        self.check_refs(&input).await?;
        self.get_session(id).await?;
        let mut tx = self.pool.begin().await?;
        sqlx::query(
            "UPDATE sessions SET name=?, protocol=?, host=?, port=?, username=?, auth_method=?,
                credential_id=?, ssh_key_id=?, private_key_path=?, folder_id=?, environment=?,
                favorite=?, color=?, icon=?, description=?, options=?, updated_at=?
             WHERE id=?",
        )
        .bind(&input.name)
        .bind(input.protocol.as_str())
        .bind(&input.host)
        .bind(input.port.map(i64::from))
        .bind(&input.username)
        .bind(input.auth_method.as_str())
        .bind(&input.credential_id)
        .bind(&input.ssh_key_id)
        .bind(&input.private_key_path)
        .bind(&input.folder_id)
        .bind(input.environment.as_str())
        .bind(input.favorite as i64)
        .bind(&input.color)
        .bind(&input.icon)
        .bind(&input.description)
        .bind(serde_json::to_string(&input.options)?)
        .bind(now())
        .bind(id)
        .execute(&mut *tx)
        .await?;
        set_tags(&mut tx, id, &input.tags).await?;
        tx.commit().await?;
        self.get_session(id).await
    }

    pub async fn delete_sessions(&self, ids: &[String]) -> AppResult<u64> {
        let mut tx = self.pool.begin().await?;
        let mut n = 0;
        for id in ids {
            n += sqlx::query("DELETE FROM sessions WHERE id = ?").bind(id).execute(&mut *tx).await?.rows_affected();
        }
        sqlx::query(
            "DELETE FROM recent_items WHERE item_type = 'session' AND item_id NOT IN (SELECT id FROM sessions)",
        )
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(n)
    }

    pub async fn duplicate_session(&self, id: &str) -> AppResult<Session> {
        let s = self.get_session(id).await?;
        let mut input = session_to_input(&s);
        input.name = format!("{} (copy)", s.name);
        input.favorite = false;
        self.create_session(input).await
    }

    pub async fn set_session_favorite(&self, id: &str, favorite: bool) -> AppResult<Session> {
        sqlx::query("UPDATE sessions SET favorite = ?, updated_at = ? WHERE id = ?")
            .bind(favorite as i64)
            .bind(now())
            .bind(id)
            .execute(&self.pool)
            .await?;
        self.get_session(id).await
    }

    pub async fn move_sessions(&self, ids: &[String], folder_id: Option<&str>) -> AppResult<()> {
        if let Some(f) = folder_id {
            self.get_folder(f).await?;
        }
        let mut tx = self.pool.begin().await?;
        let ts = now();
        for id in ids {
            sqlx::query("UPDATE sessions SET folder_id = ?, updated_at = ? WHERE id = ?")
                .bind(folder_id)
                .bind(&ts)
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn bulk_update_sessions(&self, ids: &[String], upd: BulkSessionUpdate) -> AppResult<()> {
        if let Some(Some(f)) = &upd.folder_id {
            self.get_folder(f).await?;
        }
        let mut tx = self.pool.begin().await?;
        let ts = now();
        for id in ids {
            if let Some(folder) = &upd.folder_id {
                sqlx::query("UPDATE sessions SET folder_id = ?, updated_at = ? WHERE id = ?")
                    .bind(folder)
                    .bind(&ts)
                    .bind(id)
                    .execute(&mut *tx)
                    .await?;
            }
            if let Some(env) = upd.environment {
                sqlx::query("UPDATE sessions SET environment = ?, updated_at = ? WHERE id = ?")
                    .bind(env.as_str())
                    .bind(&ts)
                    .bind(id)
                    .execute(&mut *tx)
                    .await?;
            }
            if let Some(fav) = upd.favorite {
                sqlx::query("UPDATE sessions SET favorite = ?, updated_at = ? WHERE id = ?")
                    .bind(fav as i64)
                    .bind(&ts)
                    .bind(id)
                    .execute(&mut *tx)
                    .await?;
            }
            if !upd.add_tags.is_empty() || !upd.remove_tags.is_empty() {
                let mut current: Vec<String> = sqlx::query_scalar(
                    "SELECT t.name FROM session_tags st JOIN tags t ON t.id = st.tag_id WHERE st.session_id = ?",
                )
                .bind(id)
                .fetch_all(&mut *tx)
                .await?;
                current.retain(|t| !upd.remove_tags.iter().any(|r| r.eq_ignore_ascii_case(t)));
                for t in &upd.add_tags {
                    let t = t.trim();
                    if !t.is_empty() && !current.iter().any(|c| c.eq_ignore_ascii_case(t)) {
                        current.push(t.to_string());
                    }
                }
                set_tags(&mut tx, id, &current).await?;
            }
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn mark_session_connected(&self, id: &str) -> AppResult<()> {
        let ts = now();
        sqlx::query("UPDATE sessions SET last_connected_at = ? WHERE id = ?")
            .bind(&ts)
            .bind(id)
            .execute(&self.pool)
            .await?;
        sqlx::query(
            "INSERT INTO recent_items (id, item_type, item_id, opened_at) VALUES (?, 'session', ?, ?)
             ON CONFLICT(item_type, item_id) DO UPDATE SET opened_at = excluded.opened_at",
        )
        .bind(new_id())
        .bind(id)
        .bind(&ts)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn recent_session_ids(&self, limit: i64) -> AppResult<Vec<String>> {
        Ok(sqlx::query_scalar(
            "SELECT item_id FROM recent_items WHERE item_type = 'session' ORDER BY opened_at DESC LIMIT ?",
        )
        .bind(limit)
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn list_tags(&self) -> AppResult<Vec<String>> {
        Ok(sqlx::query_scalar(
            "SELECT name FROM tags WHERE id IN (SELECT tag_id FROM session_tags) ORDER BY name COLLATE NOCASE",
        )
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn export_sessions(&self, ids: Option<&[String]>) -> AppResult<SessionExport> {
        let sessions = self.list_sessions().await?;
        let folders = self.list_folders().await?;
        let sessions: Vec<ExportSession> = sessions
            .iter()
            .filter(|s| ids.is_none_or(|ids| ids.contains(&s.id)))
            .map(|s| {
                let mut input = session_to_input(s);
                // Credential and key ids are machine-local references; secrets are never exported.
                input.credential_id = None;
                input.ssh_key_id = None;
                ExportSession { input }
            })
            .collect();
        Ok(SessionExport {
            format: EXPORT_FORMAT.into(),
            version: 1,
            exported_at: now(),
            folders: folders
                .into_iter()
                .map(|f| ExportFolder { id: f.id, parent_id: f.parent_id, name: f.name, color: f.color })
                .collect(),
            sessions,
        })
    }

    /// Imports an export file. Folder ids are remapped so imports never clash
    /// with existing data.
    pub async fn import_sessions(&self, data: SessionExport) -> AppResult<ImportReport> {
        if data.format != EXPORT_FORMAT {
            return Err(AppError::Validation("not a NexTerm session export".into()));
        }
        if data.version > 1 {
            return Err(AppError::Validation(format!("unsupported export version {}", data.version)));
        }
        let mut report = ImportReport { folders: 0, sessions: 0, skipped: vec![] };
        let mut id_map: HashMap<String, String> = HashMap::new();
        let mut tx = self.pool.begin().await?;
        let ts = now();
        // Insert folders parents-first.
        let mut pending = data.folders.clone();
        let mut guard = 0;
        while !pending.is_empty() && guard < 10_000 {
            guard += 1;
            let f = pending.remove(0);
            let parent = match &f.parent_id {
                None => None,
                Some(p) => match id_map.get(p) {
                    Some(np) => Some(np.clone()),
                    None if data.folders.iter().any(|x| &x.id == p) => {
                        pending.push(f);
                        continue;
                    }
                    None => None,
                },
            };
            let name = f.name.trim();
            if name.is_empty() {
                report.skipped.push("folder with empty name".into());
                continue;
            }
            let nid = new_id();
            sqlx::query(
                "INSERT INTO folders (id, parent_id, name, color, sort_order, expanded, created_at, updated_at)
                 VALUES (?, ?, ?, NULL, 0, 1, ?, ?)",
            )
            .bind(&nid)
            .bind(&parent)
            .bind(name)
            .bind(&ts)
            .bind(&ts)
            .execute(&mut *tx)
            .await?;
            id_map.insert(f.id.clone(), nid);
            report.folders += 1;
        }
        for s in data.sessions {
            let mut input = s.input;
            input.folder_id = input.folder_id.and_then(|f| id_map.get(&f).cloned());
            input.credential_id = None;
            input.ssh_key_id = None;
            let name = input.name.clone();
            match input.validate() {
                Ok(valid) => {
                    insert_session(&mut tx, &new_id(), &valid).await?;
                    report.sessions += 1;
                }
                Err(e) => report.skipped.push(format!("{name}: {e}")),
            }
        }
        tx.commit().await?;
        Ok(report)
    }
}

pub fn session_to_input(s: &Session) -> SessionInput {
    SessionInput {
        name: s.name.clone(),
        protocol: s.protocol,
        host: s.host.clone(),
        port: s.port,
        username: s.username.clone(),
        auth_method: s.auth_method,
        credential_id: s.credential_id.clone(),
        ssh_key_id: s.ssh_key_id.clone(),
        private_key_path: s.private_key_path.clone(),
        folder_id: s.folder_id.clone(),
        environment: s.environment,
        favorite: s.favorite,
        color: s.color.clone(),
        icon: s.icon.clone(),
        description: s.description.clone(),
        options: s.options.clone(),
        tags: s.tags.clone(),
    }
}

async fn insert_session(tx: &mut Transaction<'_, Sqlite>, id: &str, input: &SessionInput) -> AppResult<()> {
    let ts = now();
    sqlx::query(
        "INSERT INTO sessions (id, name, protocol, host, port, username, auth_method, credential_id,
            ssh_key_id, private_key_path, folder_id, environment, favorite, color, icon, description,
            options, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
            (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM sessions), ?, ?)",
    )
    .bind(id)
    .bind(&input.name)
    .bind(input.protocol.as_str())
    .bind(&input.host)
    .bind(input.port.map(i64::from))
    .bind(&input.username)
    .bind(input.auth_method.as_str())
    .bind(&input.credential_id)
    .bind(&input.ssh_key_id)
    .bind(&input.private_key_path)
    .bind(&input.folder_id)
    .bind(input.environment.as_str())
    .bind(input.favorite as i64)
    .bind(&input.color)
    .bind(&input.icon)
    .bind(&input.description)
    .bind(serde_json::to_string(&input.options)?)
    .bind(&ts)
    .bind(&ts)
    .execute(&mut **tx)
    .await?;
    set_tags(tx, id, &input.tags).await
}

async fn set_tags(tx: &mut Transaction<'_, Sqlite>, session_id: &str, tags: &[String]) -> AppResult<()> {
    sqlx::query("DELETE FROM session_tags WHERE session_id = ?").bind(session_id).execute(&mut **tx).await?;
    for t in tags {
        let tag_id: String = match sqlx::query_scalar::<_, String>("SELECT id FROM tags WHERE name = ? COLLATE NOCASE")
            .bind(t)
            .fetch_optional(&mut **tx)
            .await?
        {
            Some(id) => id,
            None => {
                let id = new_id();
                sqlx::query("INSERT INTO tags (id, name) VALUES (?, ?)").bind(&id).bind(t).execute(&mut **tx).await?;
                id
            }
        };
        sqlx::query("INSERT OR IGNORE INTO session_tags (session_id, tag_id) VALUES (?, ?)")
            .bind(session_id)
            .bind(&tag_id)
            .execute(&mut **tx)
            .await?;
    }
    Ok(())
}
