use sqlx::{QueryBuilder, Row, Sqlite};

use super::Db;
use crate::error::AppResult;
use crate::models::{new_id, now, ConnectionEvent, DashboardStats, HistoryQuery, Session};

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
        for table in ["connection_history", "command_history", "transfer_history"] {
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
}
