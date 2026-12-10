//! Database backup and restore.
//!
//! A backup is a consistent SQLite snapshot made with `VACUUM INTO`. It holds
//! sessions, folders, keys metadata, tunnels, macros, settings and history,
//! plus *references* to credentials: secret values live in the OS vault and
//! are never part of a backup.
//!
//! Restoring never swaps the live database under a running pool: the chosen
//! file is checked, then staged next to the database and applied at the next
//! start, before the database is opened. The previous database is kept.

use std::path::{Path, PathBuf};
use std::str::FromStr;

use serde::Serialize;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::Row;

use super::{Db, MIGRATOR};
use crate::error::{AppError, AppResult};

pub const PENDING_RESTORE: &str = "restore-pending.db";
pub const AUTO_BACKUP_DIR: &str = "backups";
pub const AUTO_BACKUP_KEEP: usize = 7;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub path: String,
    pub bytes: u64,
    pub modified: Option<String>,
    pub schema_version: i64,
    pub sessions: i64,
    pub folders: i64,
    pub credentials: i64,
    pub ssh_keys: i64,
    pub tunnels: i64,
    pub macros: i64,
}

fn latest_migration() -> i64 {
    MIGRATOR.iter().map(|m| m.version).max().unwrap_or(0)
}

/// Writes `tmp` then renames it over `dest`, so a failed snapshot never leaves
/// a truncated file where the user asked for a backup.
async fn snapshot(db: &Db, dest: &Path) -> AppResult<()> {
    let tmp = dest.with_extension("partial");
    let _ = std::fs::remove_file(&tmp);
    sqlx::query("VACUUM INTO ?").bind(tmp.to_string_lossy().to_string()).execute(&db.pool).await?;
    if dest.exists() {
        std::fs::remove_file(dest)?;
    }
    std::fs::rename(&tmp, dest)?;
    Ok(())
}

impl Db {
    /// Writes a consistent snapshot of the database to `dest`. The caller has
    /// validated the destination (and the user confirmed any overwrite in the
    /// native save dialog).
    pub async fn backup_to(&self, dest: &Path) -> AppResult<BackupInfo> {
        snapshot(self, dest).await?;
        inspect_backup(dest).await
    }

    /// One automatic snapshot per day in `<data>/backups`, keeping the newest
    /// [`AUTO_BACKUP_KEEP`].
    pub async fn auto_backup(&self, data_dir: &Path) -> AppResult<Option<PathBuf>> {
        let dir = data_dir.join(AUTO_BACKUP_DIR);
        std::fs::create_dir_all(&dir)?;
        let name = format!("auto-{}.ntbak", chrono::Local::now().format("%Y-%m-%d"));
        let dest = dir.join(&name);
        let made = if dest.exists() {
            None
        } else {
            snapshot(self, &dest).await?;
            Some(dest)
        };
        let mut autos = list_auto_backups(data_dir);
        autos.sort();
        while autos.len() > AUTO_BACKUP_KEEP {
            let _ = std::fs::remove_file(autos.remove(0));
        }
        Ok(made)
    }
}

pub fn list_auto_backups(data_dir: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(data_dir.join(AUTO_BACKUP_DIR))
        .map(|rd| {
            rd.flatten()
                .map(|e| e.path())
                .filter(|p| {
                    p.file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(|n| n.starts_with("auto-") && n.ends_with(".ntbak"))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Opens `path` read-only and checks that it is a NexTerm database this
/// version can use: SQLite integrity, known schema, not from a newer release.
pub async fn inspect_backup(path: &Path) -> AppResult<BackupInfo> {
    let meta = std::fs::metadata(path)
        .map_err(|_| AppError::NotFound(format!("backup file not found: {}", path.display())))?;
    if !meta.is_file() {
        return Err(AppError::Validation("the backup must be a file".into()));
    }
    let mut header = [0u8; 16];
    {
        use std::io::Read;
        let mut f = std::fs::File::open(path)?;
        if f.read_exact(&mut header).is_err() || &header != b"SQLite format 3\0" {
            return Err(AppError::Validation("this file is not a NexTerm backup (not an SQLite database)".into()));
        }
    }
    let opts = SqliteConnectOptions::from_str("sqlite://")?.filename(path).read_only(true).immutable(true);
    let pool = SqlitePoolOptions::new().max_connections(1).connect_with(opts).await?;
    let result = async {
        let check: String = sqlx::query_scalar("PRAGMA integrity_check").fetch_one(&pool).await?;
        if check != "ok" {
            return Err(AppError::Validation(format!("the backup is damaged: {check}")));
        }
        let version: i64 =
            sqlx::query_scalar("SELECT COALESCE(MAX(version), 0) FROM _sqlx_migrations WHERE success = 1")
                .fetch_one(&pool)
                .await
                .map_err(|_| {
                    AppError::Validation("this file is not a NexTerm backup (no schema information)".into())
                })?;
        if version > latest_migration() {
            return Err(AppError::Validation(
                "this backup was made by a newer NexTerm version; update NexTerm first".into(),
            ));
        }
        let count = |table: &'static str| {
            let pool = pool.clone();
            async move {
                sqlx::query(&format!("SELECT COUNT(*) AS n FROM {table}"))
                    .fetch_one(&pool)
                    .await
                    .map(|r| r.get::<i64, _>("n"))
                    .unwrap_or(0)
            }
        };
        Ok(BackupInfo {
            path: path.to_string_lossy().into(),
            bytes: meta.len(),
            modified: meta.modified().ok().map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339()),
            schema_version: version,
            sessions: count("sessions").await,
            folders: count("folders").await,
            credentials: count("credentials").await,
            ssh_keys: count("ssh_keys").await,
            tunnels: count("tunnels").await,
            macros: count("macros").await,
        })
    }
    .await;
    pool.close().await;
    result
}

/// Copies a checked backup next to the live database; it replaces the live
/// database at the next start.
pub async fn stage_restore(backup: &Path, database: &Path) -> AppResult<BackupInfo> {
    let info = inspect_backup(backup).await?;
    let pending = pending_path(database);
    std::fs::copy(backup, &pending)?;
    Ok(info)
}

pub fn pending_path(database: &Path) -> PathBuf {
    database.with_file_name(PENDING_RESTORE)
}

pub fn cancel_restore(database: &Path) -> bool {
    std::fs::remove_file(pending_path(database)).is_ok()
}

/// `rename` with a few retries: on Windows a file closed a moment ago (SQLite
/// worker thread, antivirus scan) can stay locked briefly.
fn rename_retry(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut attempt = 0;
    loop {
        match std::fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(e) if attempt < 20 && cfg!(windows) => {
                attempt += 1;
                tracing::debug!(error = %e, attempt, "file still locked, retrying rename");
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            Err(e) => return Err(e),
        }
    }
}

/// Called at startup before the database is opened. The current database
/// (with its WAL files) is renamed `nexterm.pre-restore-<time>.db`, never
/// deleted. Returns the path it was moved to.
pub fn apply_pending_restore(database: &Path) -> AppResult<Option<PathBuf>> {
    let pending = pending_path(database);
    if !pending.exists() {
        return Ok(None);
    }
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let kept = database.with_file_name(format!("nexterm.pre-restore-{stamp}.db"));
    if database.exists() {
        rename_retry(database, &kept)?;
        for suffix in ["-wal", "-shm"] {
            let side = PathBuf::from(format!("{}{suffix}", database.display()));
            if side.exists() {
                rename_retry(&side, &PathBuf::from(format!("{}{suffix}", kept.display())))?;
            }
        }
    }
    rename_retry(&pending, database)?;
    Ok(Some(kept))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::SessionInput;

    async fn file_db(dir: &Path) -> Db {
        Db::open(&dir.join("nexterm.db")).await.unwrap()
    }

    #[tokio::test]
    async fn backup_inspect_and_restore_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let db = file_db(dir.path()).await;
        let mut input: SessionInput =
            serde_json::from_value(serde_json::json!({ "name": "web-01", "protocol": "ssh", "host": "web.lan" }))
                .unwrap();
        db.create_session(input.clone()).await.unwrap();

        let backup = dir.path().join("out.ntbak");
        let info = db.backup_to(&backup).await.unwrap();
        assert_eq!(info.sessions, 1);
        assert_eq!(info.schema_version, latest_migration());

        input.name = "added-after-backup".into();
        db.create_session(input).await.unwrap();
        db.pool.close().await;

        let database = dir.path().join("nexterm.db");
        stage_restore(&backup, &database).await.unwrap();
        let kept = apply_pending_restore(&database).unwrap().expect("restore applied");
        assert!(kept.exists(), "previous database is kept");
        assert!(!pending_path(&database).exists());

        let db = file_db(dir.path()).await;
        let names: Vec<String> = db.list_sessions().await.unwrap().into_iter().map(|s| s.name).collect();
        assert_eq!(names, vec!["web-01".to_string()]);
        assert_eq!(apply_pending_restore(&database).unwrap(), None);
    }

    #[tokio::test]
    async fn rejects_files_that_are_not_backups() {
        let dir = tempfile::tempdir().unwrap();
        let junk = dir.path().join("junk.ntbak");
        std::fs::write(&junk, b"hello, definitely not sqlite").unwrap();
        assert!(matches!(inspect_backup(&junk).await, Err(AppError::Validation(_))));

        // A valid SQLite file without NexTerm's schema.
        let other = dir.path().join("other.db");
        let opts = SqliteConnectOptions::from_str("sqlite://").unwrap().filename(&other).create_if_missing(true);
        let pool = SqlitePoolOptions::new().connect_with(opts).await.unwrap();
        sqlx::query("CREATE TABLE t (x)").execute(&pool).await.unwrap();
        pool.close().await;
        let err = inspect_backup(&other).await.unwrap_err();
        assert!(err.to_string().contains("not a NexTerm backup"), "{err}");
        assert!(inspect_backup(&dir.path().join("missing.ntbak")).await.is_err());
    }

    #[tokio::test]
    async fn auto_backup_once_per_day_and_pruned() {
        let dir = tempfile::tempdir().unwrap();
        let db = file_db(dir.path()).await;
        let backups = dir.path().join(AUTO_BACKUP_DIR);
        std::fs::create_dir_all(&backups).unwrap();
        for d in 1..=9 {
            std::fs::write(backups.join(format!("auto-2020-01-0{d}.ntbak")), b"x").unwrap();
        }
        assert!(db.auto_backup(dir.path()).await.unwrap().is_some());
        assert!(db.auto_backup(dir.path()).await.unwrap().is_none(), "only one per day");
        let left = list_auto_backups(dir.path());
        assert_eq!(left.len(), AUTO_BACKUP_KEEP);
        assert!(left
            .iter()
            .any(|p| p.to_string_lossy().contains(&chrono::Local::now().format("%Y-%m-%d").to_string())));
    }
}
