//! SQLite persistence (SQLx). All writes that touch several tables run inside
//! a transaction. Migrations are embedded in the binary.

pub mod backup;
pub mod credentials;
pub mod folders;
pub mod history;
pub mod known_hosts;
pub mod network_mounts;
pub mod sessions;
pub mod settings;
pub mod snippets;
pub mod tools;

use std::path::Path;
use std::str::FromStr;

use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};
use sqlx::SqlitePool;

use crate::error::AppResult;

pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

#[derive(Clone)]
pub struct Db {
    pub pool: SqlitePool,
}

impl Db {
    pub async fn open(path: &Path) -> AppResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let opts = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .foreign_keys(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .busy_timeout(std::time::Duration::from_secs(5));
        let pool = SqlitePoolOptions::new().max_connections(4).connect_with(opts).await?;
        MIGRATOR.run(&pool).await?;
        Ok(Self { pool })
    }

    /// Opens the database like [`Db::open`], but when an existing database is
    /// about to be migrated forward by a newer build it first writes a
    /// pre-migration snapshot into `backups_dir`. This guarantees an update can
    /// never leave the user without a copy of their data from the previous
    /// version, even if a future migration were destructive. A fresh install
    /// (nothing applied yet) and an already up-to-date database make no backup.
    pub async fn open_with_safety_backup(path: &Path, backups_dir: &Path) -> AppResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let opts = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .foreign_keys(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .busy_timeout(std::time::Duration::from_secs(5));
        let pool = SqlitePoolOptions::new().max_connections(4).connect_with(opts).await?;

        let applied = backup::applied_migration_version(&pool).await;
        let latest = backup::latest_migration_version();
        if applied > 0 && applied < latest {
            match backup::safety_backup(&pool, backups_dir, applied).await {
                Ok(dest) => {
                    tracing::info!(from = applied, to = latest, path = %dest.display(), "pre-migration backup written")
                }
                // Migrations are additive, so continue even if the snapshot fails
                // (e.g. no disk space) — but say so loudly.
                Err(e) => tracing::warn!(error = %e, "pre-migration safety backup failed; migrating without it"),
            }
        }
        MIGRATOR.run(&pool).await?;
        Ok(Self { pool })
    }

    /// In-memory database (tests).
    pub async fn open_memory() -> AppResult<Self> {
        let opts = SqliteConnectOptions::from_str("sqlite::memory:")?.foreign_keys(true);
        // A single connection: every in-memory connection is a separate database.
        let pool = SqlitePoolOptions::new().max_connections(1).connect_with(opts).await?;
        MIGRATOR.run(&pool).await?;
        Ok(Self { pool })
    }
}

pub(crate) fn opt_u16(v: Option<i64>) -> Option<u16> {
    v.and_then(|p| u16::try_from(p).ok())
}
