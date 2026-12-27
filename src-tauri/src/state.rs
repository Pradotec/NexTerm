use std::path::PathBuf;
use std::sync::Arc;

use crate::database::Db;
use crate::mount::MountManager;
use crate::rdp::RdpManager;
use crate::security::secrets::SecretStore;
use crate::sftp::SftpManager;
use crate::terminal::TerminalManager;
use crate::transfer::TransferManager;
use crate::tunnels::TunnelManager;
use crate::vnc::VncManager;

pub struct AppPaths {
    pub data_dir: PathBuf,
    pub database: PathBuf,
    pub log_dir: PathBuf,
    /// Managed temporary workspace for files opened in the editor.
    pub edit_dir: PathBuf,
    /// Staging area for files dropped from the OS file manager.
    pub drop_dir: PathBuf,
    /// Remote files staged for a drag out to the OS file manager.
    pub drag_dir: PathBuf,
}

pub struct AppState {
    pub db: Db,
    pub vault: Arc<dyn SecretStore>,
    pub terminals: TerminalManager,
    pub sftp: SftpManager,
    pub transfers: TransferManager,
    pub tunnels: TunnelManager,
    pub mounts: MountManager,
    pub vnc: VncManager,
    pub rdp: RdpManager,
    pub rdp_view: crate::rdp::embedded::RdpViewManager,
    pub net: crate::commands::network::NetRuns,
    pub monitors: crate::monitoring::MonitorManager,
    pub paths: AppPaths,
}
