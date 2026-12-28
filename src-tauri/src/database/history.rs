use sqlx::{QueryBuilder, Row, Sqlite};

use super::Db;
use crate::error::AppResult;
use crate::models::{
    new_id, now, ActivityEntry, ActivityQuery, ConnectionEvent, DashboardStats, HistoryQuery, Session, TransferRecord,
};

fn row_to_event(r: &sqlx::sqlite::SqliteRow) -> ConnectionEvent {
    ConnectionEvent {
        id: r.get("id"),
        session_id: r.get("session_id"),
        session_name: r.get("session_name"),
        protocol: r.get("protocol"),
        host: r.get("host"),
        event: r.get("event"),
        message: r.get("message"),
        created_at: r.get("created_at"),
    }
}

impl Db {
    pub async fn record_connection_event(
        &self,
        session: &Session,
        event: &str,
        message: Option<&str>,
    ) -> AppResult<()> {
        // Messages are produced by NexTerm itself (never raw terminal output),
        // so they cannot contain typed passwords. Truncate defensively anyway.
        let message = message.map(|m| m.chars().take(1000).collect::<String>());
        sqlx::query(
            "INSERT INTO connection_history (id, session_id, session_name, protocol, host, event, message, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(new_id())
        .bind(&session.id)
        .bind(&session.name)
        .bind(session.protocol.as_str())
        .bind(&session.host)
        .bind(event)
        .bind(message)
        .bind(now())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn list_connection_history(&self, q: HistoryQuery) -> AppResult<Vec<ConnectionEvent>> {
        let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new("SELECT * FROM connection_history WHERE 1=1");
        if let Some(s) = q.search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let like = format!("%{}%", s.replace('%', "\\%").replace('_', "\\_"));
            qb.push(" AND (session_name LIKE ")
                .push_bind(like.clone())
                .push(" ESCAPE '\\' OR host LIKE ")
                .push_bind(like.clone())
                .push(" ESCAPE '\\' OR message LIKE ")
                .push_bind(like)
                .push(" ESCAPE '\\')");
        }
        if let Some(e) = q.event.as_deref().filter(|e| !e.is_empty()) {
            qb.push(" AND event = ").push_bind(e.to_string());
        }
        if let Some(f) = q.from.as_deref().filter(|e| !e.is_empty()) {
            qb.push(" AND created_at >= ").push_bind(f.to_string());
        }
        if let Some(t) = q.to.as_deref().filter(|e| !e.is_empty()) {
            qb.push(" AND created_at <= ").push_bind(t.to_string());
        }
        qb.push(" ORDER BY created_at DESC LIMIT ").push_bind(q.limit.unwrap_or(500).clamp(1, 10_000));
        let rows = qb.build().fetch_all(&self.pool).await?;
        Ok(rows.iter().map(row_to_event).collect())
    }

    pub async fn clear_connection_history(&self) -> AppResult<u64> {
        Ok(sqlx::query("DELETE FROM connection_history").execute(&self.pool).await?.rows_affected())
    }

    /// Applies the retention policy (days). 0 = keep forever.
    pub async fn prune_history(&self, retention_days: i64) -> AppResult<u64> {
        if retention_days <= 0 {
            return Ok(0);
        }
        let cutoff = (chrono::Utc::now() - chrono::Duration::days(retention_days))
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let mut n = 0;
        for table in ["connection_history", "command_history", "transfer_history", "activity_log"] {
            n += sqlx::query(&format!("DELETE FROM {table} WHERE created_at < ?"))
                .bind(&cutoff)
                .execute(&self.pool)
                .await?
                .rows_affected();
        }
        Ok(n)
    }

    pub async fn dashboard_stats(&self) -> AppResult<DashboardStats> {
        let total_sessions: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sessions").fetch_one(&self.pool).await?;
        let favorite_sessions: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM sessions WHERE favorite = 1").fetch_one(&self.pool).await?;
        let total_folders: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM folders").fetch_one(&self.pool).await?;
        let by_protocol = sqlx::query("SELECT protocol, COUNT(*) AS n FROM sessions GROUP BY protocol ORDER BY n DESC")
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(|r| (r.get("protocol"), r.get("n")))
            .collect();
        let by_environment =
            sqlx::query("SELECT environment, COUNT(*) AS n FROM sessions GROUP BY environment ORDER BY n DESC")
                .fetch_all(&self.pool)
                .await?
                .iter()
                .map(|r| (r.get("environment"), r.get("n")))
                .collect();
        let since =
            (chrono::Utc::now() - chrono::Duration::hours(24)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let failures_24h: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM connection_history WHERE event = 'error' AND created_at >= ?")
                .bind(&since)
                .fetch_one(&self.pool)
                .await?;
        let connections_24h: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM connection_history WHERE event = 'connected' AND created_at >= ?")
                .bind(&since)
                .fetch_one(&self.pool)
                .await?;
        Ok(DashboardStats {
            total_sessions,
            favorite_sessions,
            total_folders,
            by_protocol,
            by_environment,
            failures_24h,
            connections_24h,
        })
    }

    pub async fn record_transfer(&self, t: &crate::transfer::TransferInfo) -> AppResult<()> {
        let status = serde_json::to_value(t.status)?.as_str().unwrap_or("unknown").to_string();
        let direction = serde_json::to_value(t.direction)?.as_str().unwrap_or("upload").to_string();
        sqlx::query(
            "INSERT INTO transfer_history (id, session_id, direction, source, destination, bytes, status, message, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(new_id())
        .bind(sqlx::query_scalar::<_, String>("SELECT id FROM sessions WHERE id = ?").bind(&t.session_id).fetch_optional(&self.pool).await?)
        .bind(direction)
        .bind(&t.source)
        .bind(&t.destination)
        .bind(t.transferred_bytes as i64)
        .bind(status)
        .bind(t.error.as_deref().map(|m| m.chars().take(1000).collect::<String>()))
        .bind(now())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn list_transfer_history(&self, limit: i64) -> AppResult<Vec<TransferRecord>> {
        let rows = sqlx::query("SELECT * FROM transfer_history ORDER BY created_at DESC LIMIT ?")
            .bind(limit.clamp(1, 10_000))
            .fetch_all(&self.pool)
            .await?;
        Ok(rows
            .iter()
            .map(|r| TransferRecord {
                id: r.get("id"),
                session_id: r.get("session_id"),
                direction: r.get("direction"),
                source: r.get("source"),
                destination: r.get("destination"),
                bytes: r.get("bytes"),
                status: r.get("status"),
                message: r.get("message"),
                created_at: r.get("created_at"),
            })
            .collect())
    }

    pub async fn clear_transfer_history(&self) -> AppResult<u64> {
        Ok(sqlx::query("DELETE FROM transfer_history").execute(&self.pool).await?.rows_affected())
    }

    /// Records an activity entry. Callers must never pass secrets; text is truncated.
    pub async fn log_activity(
        &self,
        category: &str,
        session_id: Option<&str>,
        title: &str,
        detail: Option<&str>,
        status: &str,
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
        sqlx::query(
            "INSERT INTO activity_log (id, category, session_id, title, detail, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(new_id())
        .bind(category)
        .bind(session_id)
        .bind(title.chars().take(500).collect::<String>())
        .bind(detail.map(|d| d.chars().take(4000).collect::<String>()))
        .bind(status)
        .bind(now())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn list_activity(&self, q: ActivityQuery) -> AppResult<Vec<ActivityEntry>> {
        let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new("SELECT * FROM activity_log WHERE 1=1");
        if let Some(c) = q.category.as_deref().filter(|c| !c.is_empty()) {
            qb.push(" AND category = ").push_bind(c.to_string());
        }
        // Multi-category filter: keep rows whose category is in the given set.
        // An empty set means "no filter" (same as not sending one).
        if let Some(cats) = q.categories.as_ref().filter(|c| !c.is_empty()) {
            qb.push(" AND category IN (");
            let mut sep = qb.separated(", ");
            for c in cats {
                sep.push_bind(c.clone());
            }
            qb.push(")");
        }
        if let Some(sid) = q.session_id.as_deref().filter(|s| !s.is_empty()) {
            qb.push(" AND session_id = ").push_bind(sid.to_string());
        }
        if let Some(s) = q.search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let like = format!("%{}%", s.replace('%', "\\%").replace('_', "\\_"));
            qb.push(" AND (title LIKE ")
                .push_bind(like.clone())
                .push(" ESCAPE '\\' OR detail LIKE ")
                .push_bind(like)
                .push(" ESCAPE '\\')");
        }
        if let Some(f) = q.from.as_deref().filter(|e| !e.is_empty()) {
            qb.push(" AND created_at >= ").push_bind(f.to_string());
        }
        if let Some(t) = q.to.as_deref().filter(|e| !e.is_empty()) {
            qb.push(" AND created_at <= ").push_bind(t.to_string());
        }
        qb.push(" ORDER BY created_at DESC LIMIT ").push_bind(q.limit.unwrap_or(500).clamp(1, 10_000));
        let rows = qb.build().fetch_all(&self.pool).await?;
        Ok(rows
            .iter()
            .map(|r| ActivityEntry {
                id: r.get("id"),
                category: r.get("category"),
                session_id: r.get("session_id"),
                title: r.get("title"),
                detail: r.get("detail"),
                status: r.get("status"),
                created_at: r.get("created_at"),
            })
            .collect())
    }

    pub async fn clear_activity(&self) -> AppResult<u64> {
        Ok(sqlx::query("DELETE FROM activity_log").execute(&self.pool).await?.rows_affected())
    }
}
