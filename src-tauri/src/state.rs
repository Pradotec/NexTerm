use std::path::PathBuf;
use std::sync::Arc;

use crate::database::Db;
use crate::security::secrets::SecretStore;
use crate::sftp::SftpManager;
use crate::terminal::TerminalManager;
use crate::transfer::TransferManager;
use crate::tunnels::TunnelManager;

pub struct AppPaths {
    pub data_dir: PathBuf,
    pub database: PathBuf,
    pub log_dir: PathBuf,
    /// Managed temporary workspace for files opened in the editor.
    pub edit_dir: PathBuf,
}

pub struct AppState {
    pub db: Db,
    pub vault: Arc<dyn SecretStore>,
    pub terminals: TerminalManager,
    pub sftp: SftpManager,
    pub transfers: TransferManager,
    pub tunnels: TunnelManager,
    pub paths: AppPaths,
}
