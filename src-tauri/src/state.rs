use std::path::PathBuf;
use std::sync::Arc;

use crate::database::Db;
use crate::security::secrets::SecretStore;
use crate::terminal::TerminalManager;

pub struct AppPaths {
    pub data_dir: PathBuf,
    pub database: PathBuf,
    pub log_dir: PathBuf,
}

pub struct AppState {
    pub db: Db,
    pub vault: Arc<dyn SecretStore>,
    pub terminals: TerminalManager,
    pub paths: AppPaths,
}
