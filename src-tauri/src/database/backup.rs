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

/// The newest migration bundled in this build.
pub fn latest_migration_version() -> i64 {
    latest_migration()
}

/// The highest migration already applied to `pool` (0 for a fresh/empty file
/// with no `_sqlx_migrations` table yet).
pub async fn applied_migration_version(pool: &sqlx::SqlitePool) -> i64 {
    let has_table: Option<String> =
        sqlx::query_scalar("SELECT name FROM sqlite_master WHERE type='table' AND name='_sqlx_migrations'")
            .fetch_optional(pool)
            .await
            .ok()
            .flatten();
    if has_table.is_none() {
        return 0;
    }
    sqlx::query_scalar::<_, i64>("SELECT COALESCE(MAX(version), 0) FROM _sqlx_migrations WHERE success = 1")
        .fetch_one(pool)
        .await
        .unwrap_or(0)
}

/// Takes a snapshot of the database *before* migrations run, so an update that
/// changes the schema always leaves a restore point from the previous version.
/// Returns the file written. Kept apart from the daily auto-backups and never
/// pruned by [`auto_backup`].
pub async fn safety_backup(pool: &sqlx::SqlitePool, dir: &Path, from_version: i64) -> AppResult<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let ts = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let dest = dir.join(format!("pre-update-v{from_version}-{ts}.ntbak"));
    let tmp = dest.with_extension("partial");
    let _ = std::fs::remove_file(&tmp);
    sqlx::query("VACUUM INTO ?").bind(tmp.to_string_lossy().to_string()).execute(pool).await?;
    if dest.exists() {
        std::fs::remove_file(&dest)?;
    }
    std::fs::rename(&tmp, &dest)?;
    Ok(dest)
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
    use sqlx::sqlite::SqliteConnectOptions;

    async fn file_db(dir: &Path) -> Db {
        Db::open(&dir.join("nexterm.db")).await.unwrap()
    }

    /// Builds a database that looks like one written by an older NexTerm: only
    /// migration 0001 is applied (with the checksum sqlx expects), plus a row of
    /// user data. Opening it with a newer build must migrate it forward.
    async fn old_version_db(path: &Path) {
        use sha2::{Digest, Sha384};
        let sql = std::fs::read("migrations/0001_initial.sql").unwrap();
        let checksum = Sha384::digest(&sql).to_vec();
        let opts = SqliteConnectOptions::new().filename(path).create_if_missing(true).foreign_keys(true);
        let pool = SqlitePoolOptions::new().max_connections(1).connect_with(opts).await.unwrap();
        sqlx::raw_sql(std::str::from_utf8(&sql).unwrap()).execute(&pool).await.unwrap();
        sqlx::raw_sql(
            "CREATE TABLE IF NOT EXISTS _sqlx_migrations (
                version BIGINT PRIMARY KEY,
                description TEXT NOT NULL,
                installed_on TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                success BOOLEAN NOT NULL,
                checksum BLOB NOT NULL,
                execution_time BIGINT NOT NULL
            );",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time) VALUES (1, 'initial', 1, ?, 0)")
            .bind(checksum)
            .execute(&pool)
            .await
            .unwrap();
        // A row of real user data that must survive the upgrade.
        sqlx::query("INSERT INTO application_settings (key, value, updated_at) VALUES ('probe', 'kept', '2026-01-01')")
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;
    }

    #[tokio::test]
    async fn update_takes_a_backup_and_keeps_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nexterm.db");
        old_version_db(&path).await;
        let backups = dir.path().join("backups");

        let db = Db::open_with_safety_backup(&path, &backups).await.unwrap();

        // A pre-migration snapshot was written, and it is a valid, readable backup.
        let snaps = std::fs::read_dir(&backups)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| p.file_name().unwrap().to_string_lossy().starts_with("pre-update-v1-"))
            .collect::<Vec<_>>();
        assert_eq!(snaps.len(), 1, "exactly one pre-migration backup");
        inspect_backup(&snaps[0]).await.unwrap();

        // The database is now at the latest schema and the user's data is intact.
        let probe: String = sqlx::query_scalar("SELECT value FROM application_settings WHERE key = 'probe'")
            .fetch_one(&db.pool)
            .await
            .unwrap();
        assert_eq!(probe, "kept");
        let applied = applied_migration_version(&db.pool).await;
        assert_eq!(applied, latest_migration());
    }

    #[tokio::test]
    async fn fresh_and_current_databases_make_no_safety_backup() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nexterm.db");
        let backups = dir.path().join("backups");

        // Fresh install: nothing to protect yet.
        let db = Db::open_with_safety_backup(&path, &backups).await.unwrap();
        db.pool.close().await;
        // Already up to date on the next launch.
        let db = Db::open_with_safety_backup(&path, &backups).await.unwrap();
        assert_eq!(applied_migration_version(&db.pool).await, latest_migration());

        let made = std::fs::read_dir(&backups).map(|rd| rd.count()).unwrap_or(0);
        assert_eq!(made, 0, "no safety backup without a pending migration");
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
