use sqlx::{QueryBuilder, Row, Sqlite};

use super::Db;
use crate::error::AppResult;
use crate::models::{
    new_id, now, ActivityEntry, ActivityQuery, ConnectionEvent, DashboardStats, HistoryQuery, PruneSummary, Session,
    TransferRecord,
};

/// The four history tables subject to retention pruning. Each has a `created_at`
/// TEXT column (ISO-8601 UTC, same format as [`crate::models::now`]) and an
/// index on it. This list is a fixed allowlist — never user input — so it is
/// safe to interpolate into the (otherwise parameterized) prune statements.
const HISTORY_TABLES: [&str; 4] = ["connection_history", "command_history", "transfer_history", "activity_log"];

/// ISO-8601 cutoff for a retention window: rows with `created_at` strictly older
/// than this string should be pruned. Returns `None` when retention is disabled
/// (`retention_days <= 0`, i.e. "keep forever"). The format matches
/// [`crate::models::now`] so a lexicographic string comparison on `created_at`
/// is a correct chronological comparison.
pub fn retention_cutoff(now: chrono::DateTime<chrono::Utc>, retention_days: i64) -> Option<String> {
    if retention_days <= 0 {
        return None;
    }
    Some((now - chrono::Duration::days(retention_days)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
}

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

    /// Applies the history retention policy across all four history tables, in a
    /// single transaction. For each table it:
    ///   1. deletes rows older than the cutoff (`created_at < now - retention_days`)
    ///      when `retention_days > 0`; and
    ///   2. when `max_rows > 0` and the table still exceeds it, deletes the
    ///      oldest rows beyond `max_rows`, keeping the newest `max_rows`.
    ///
    /// `retention_days <= 0` disables the age cutoff and `max_rows <= 0` disables
    /// the row cap; with both disabled nothing is deleted. Safe on empty tables.
    /// Returns the rows removed per table (for logging / UI).
    pub async fn prune_history(&self, retention_days: i64, max_rows: i64) -> AppResult<PruneSummary> {
        let cutoff = retention_cutoff(chrono::Utc::now(), retention_days);
        if cutoff.is_none() && max_rows <= 0 {
            return Ok(PruneSummary::default());
        }
        let mut tx = self.pool.begin().await?;
        let mut summary = PruneSummary::default();
        for table in HISTORY_TABLES {
            let mut removed = 0u64;
            if let Some(cutoff) = cutoff.as_deref() {
                // Parameterized value; `table` is from the fixed allowlist above.
                removed += sqlx::query(&format!("DELETE FROM {table} WHERE created_at < ?"))
                    .bind(cutoff)
                    .execute(&mut *tx)
                    .await?
                    .rows_affected();
            }
            if max_rows > 0 {
                // Keep the newest `max_rows` rows; delete everything past that.
                // `ORDER BY created_at DESC, id DESC` gives a stable ordering even
                // when timestamps collide. `LIMIT -1 OFFSET ?` skips the newest N
                // and selects the remainder for deletion (empty when the table has
                // `max_rows` rows or fewer).
                removed += sqlx::query(&format!(
                    "DELETE FROM {table} WHERE id IN \
                     (SELECT id FROM {table} ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?)"
                ))
                .bind(max_rows)
                .execute(&mut *tx)
                .await?
                .rows_affected();
            }
            match table {
                "connection_history" => summary.connection_history = removed,
                "command_history" => summary.command_history = removed,
                "transfer_history" => summary.transfer_history = removed,
                "activity_log" => summary.activity_log = removed,
                _ => unreachable!("table is from HISTORY_TABLES"),
            }
            summary.total += removed;
        }
        tx.commit().await?;
        Ok(summary)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cutoff_disabled_when_retention_non_positive() {
        let now = chrono::Utc::now();
        assert_eq!(retention_cutoff(now, 0), None);
        assert_eq!(retention_cutoff(now, -5), None);
    }

    #[test]
    fn cutoff_subtracts_the_retention_window() {
        // A fixed instant so the expected string is exact.
        let now = chrono::DateTime::parse_from_rfc3339("2026-01-31T12:00:00.000Z").unwrap().with_timezone(&chrono::Utc);
        assert_eq!(retention_cutoff(now, 1).as_deref(), Some("2026-01-30T12:00:00.000Z"));
        assert_eq!(retention_cutoff(now, 30).as_deref(), Some("2026-01-01T12:00:00.000Z"));
        // Cutoff format matches `now()`, so string comparison is chronological.
        assert!(retention_cutoff(now, 1).unwrap() < now.to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
    }

    /// Inserts a row into a history table with an explicit `created_at`.
    async fn seed(db: &Db, table: &str, id: &str, created_at: &str) {
        let sql = match table {
            "connection_history" => "INSERT INTO connection_history \
                 (id, session_name, protocol, host, event, created_at) VALUES (?, 'n', 'ssh', 'h', 'connected', ?)",
            "command_history" => {
                "INSERT INTO command_history (id, command, source, created_at) VALUES (?, 'ls', 'terminal', ?)"
            }
            "transfer_history" => "INSERT INTO transfer_history \
                 (id, direction, source, destination, status, created_at) VALUES (?, 'upload', 's', 'd', 'done', ?)",
            "activity_log" => {
                "INSERT INTO activity_log (id, category, title, status, created_at) VALUES (?, 'system', 't', 'info', ?)"
            }
            _ => unreachable!(),
        };
        sqlx::query(sql).bind(id).bind(created_at).execute(&db.pool).await.unwrap();
    }

    async fn count(db: &Db, table: &str) -> i64 {
        sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}")).fetch_one(&db.pool).await.unwrap()
    }

    #[tokio::test]
    async fn prune_is_a_noop_on_empty_tables_and_when_disabled() {
        let db = Db::open_memory().await.unwrap();
        // Both policies disabled: nothing happens even with no rows.
        assert_eq!(db.prune_history(0, 0).await.unwrap(), PruneSummary::default());
        // Policies enabled but no rows: still a clean no-op.
        assert_eq!(db.prune_history(90, 1000).await.unwrap(), PruneSummary::default());
    }

    #[tokio::test]
    async fn prune_removes_old_rows_and_keeps_recent_ones() {
        let db = Db::open_memory().await.unwrap();
        let old =
            (chrono::Utc::now() - chrono::Duration::days(200)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let recent =
            (chrono::Utc::now() - chrono::Duration::days(2)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        for table in HISTORY_TABLES {
            seed(&db, table, &format!("{table}-old"), &old).await;
            seed(&db, table, &format!("{table}-recent"), &recent).await;
        }

        // 90-day retention, no row cap: the 200-day-old rows go, the 2-day-old stay.
        let summary = db.prune_history(90, 0).await.unwrap();
        assert_eq!(summary.total, 4, "one old row removed per table");
        assert_eq!(summary.connection_history, 1);
        assert_eq!(summary.command_history, 1);
        assert_eq!(summary.transfer_history, 1);
        assert_eq!(summary.activity_log, 1);
        for table in HISTORY_TABLES {
            assert_eq!(count(&db, table).await, 1, "{table} keeps the recent row");
            // The surviving row is the recent one; the old row is gone.
            let survivor: String =
                sqlx::query_scalar(&format!("SELECT id FROM {table}")).fetch_one(&db.pool).await.unwrap();
            assert_eq!(survivor, format!("{table}-recent"));
        }
    }

    #[tokio::test]
    async fn prune_trims_to_the_newest_max_rows() {
        let db = Db::open_memory().await.unwrap();
        // 10 rows per table, all recent (ascending timestamps so r09 is newest).
        let base = chrono::Utc::now() - chrono::Duration::days(1);
        for table in HISTORY_TABLES {
            for i in 0..10 {
                let ts = (base + chrono::Duration::seconds(i)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
                seed(&db, table, &format!("{table}-r{i:02}"), &ts).await;
            }
        }

        // No age cutoff, keep newest 3 per table: 7 removed each.
        let summary = db.prune_history(0, 3).await.unwrap();
        assert_eq!(summary.total, 28);
        for table in HISTORY_TABLES {
            assert_eq!(count(&db, table).await, 3, "{table} trimmed to max_rows");
            let survivors: Vec<String> =
                sqlx::query_scalar(&format!("SELECT id FROM {table} ORDER BY created_at DESC, id DESC"))
                    .fetch_all(&db.pool)
                    .await
                    .unwrap();
            // The three newest are kept.
            assert_eq!(
                survivors,
                vec![format!("{table}-r09"), format!("{table}-r08"), format!("{table}-r07")],
                "{table} keeps the newest N"
            );
        }

        // Idempotent: already at the cap, so a second pass removes nothing.
        assert_eq!(db.prune_history(0, 3).await.unwrap(), PruneSummary::default());
    }

    #[tokio::test]
    async fn prune_combines_age_cutoff_and_row_cap() {
        let db = Db::open_memory().await.unwrap();
        let old =
            (chrono::Utc::now() - chrono::Duration::days(400)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let base = chrono::Utc::now() - chrono::Duration::days(1);
        // 2 very old rows plus 5 recent rows.
        seed(&db, "command_history", "old-a", &old).await;
        seed(&db, "command_history", "old-b", &old).await;
        for i in 0..5 {
            let ts = (base + chrono::Duration::seconds(i)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
            seed(&db, "command_history", &format!("r{i}"), &ts).await;
        }
        // 90-day cutoff drops the 2 old rows; max_rows=2 trims the 5 recent to 2.
        let summary = db.prune_history(90, 2).await.unwrap();
        assert_eq!(summary.command_history, 5, "2 old + 3 over the cap");
        assert_eq!(count(&db, "command_history").await, 2);
    }
}
