//! NexTerm native backend.
//!
//! Layering: `commands` (IPC surface) → `database` / protocol engines
//! (`terminal`, `ssh`) → `security` (validation, OS vault).

pub mod commands;
pub mod database;
pub mod dragout;
#[cfg(windows)]
mod dragout_win;
pub mod error;
pub mod filesystem;
pub mod ftp;
pub mod logging;
pub mod mobaxterm;
pub mod models;
pub mod monitoring;
pub mod mount;
pub mod network;
pub mod putty;
pub mod rdp;
pub mod s3;
pub mod security;
pub mod sftp;
pub mod ssh;
pub mod state;
pub mod terminal;
pub mod transfer;
pub mod tunnels;
pub mod vnc;

use std::sync::Arc;

use tauri::Manager;

use crate::security::file_vault::FileSecretStore;
use crate::security::secrets::{MemorySecretStore, OsSecretStore, SecretStore};
use crate::state::{AppPaths, AppState};

/// Probes the OS vault once at startup; falls back to an encrypted file vault
/// (master password) when no keyring service is available. `NEXTERM_VAULT=file`
/// forces the file vault.
fn select_vault(data_dir: std::path::PathBuf) -> Arc<dyn SecretStore> {
    let file = || -> Arc<dyn SecretStore> { Arc::new(FileSecretStore::new(data_dir.join("vault.json"))) };
    if std::env::var("NEXTERM_VAULT").as_deref() == Ok("file") {
        return file();
    }
    let os = OsSecretStore;
    let probe_key = "nexterm:probe";
    match os.set(probe_key, "ok").and_then(|_| os.get(probe_key)) {
        Ok(Some(_)) => {
            let _ = os.delete(probe_key);
            Arc::new(os)
        }
        other => {
            tracing::warn!(error = ?other.err(), "OS credential store unavailable; using the encrypted file vault");
            file()
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_process::init());

    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    builder
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let log_dir = app.path().app_log_dir().unwrap_or_else(|_| data_dir.join("logs"));
            std::fs::create_dir_all(&data_dir)?;
            // Initialise tracing now that the log dir is known: runtime logs go to
            // both stdout (dev) and a daily-rolling file in `log_dir`, so they
            // survive in the packaged GUI, which has no console. Then trim old
            // daily files so the folder does not grow forever.
            logging::init_tracing(&log_dir);
            logging::prune_logs(&log_dir, logging::LOG_KEEP_DAYS);
            logging::install_crash_handler(log_dir.clone(), app.package_info().version.to_string());
            let database = data_dir.join("nexterm.db");
            match database::backup::apply_pending_restore(&database) {
                Ok(Some(kept)) => tracing::info!(previous = %kept.display(), "restored database from backup"),
                Ok(None) => {}
                Err(e) => {
                    tracing::error!(error = %e, "could not apply the pending restore; keeping the current database")
                }
            }
            tracing::info!(path = %database.display(), "opening database");
            let backups_dir = data_dir.join(database::backup::AUTO_BACKUP_DIR);
            let db = tauri::async_runtime::block_on(database::Db::open_with_safety_backup(&database, &backups_dir))
                .map_err(|e| Box::<dyn std::error::Error>::from(e.to_string()))?;
            // Apply the history retention policy off the startup path. Pruning
            // must never block or fail app launch: log the outcome and move on.
            {
                let db = db.clone();
                tauri::async_runtime::spawn(async move {
                    let (days, max_rows) = commands::history::retention_settings(&db).await;
                    match db.prune_history(days, max_rows).await {
                        Ok(summary) if summary.total > 0 => {
                            tracing::info!(pruned = summary.total, "history retention applied");
                        }
                        Ok(_) => {}
                        Err(e) => tracing::warn!(error = %e, "history retention pruning failed"),
                    }
                });
            }
            // Daily automatic snapshot (kept: 7), off the startup path.
            {
                let db = db.clone();
                let data_dir = data_dir.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = db.auto_backup(&data_dir).await {
                        tracing::warn!(error = %e, "automatic backup failed");
                    }
                });
            }
            let vault_dir = data_dir.clone();
            let vault = tauri::async_runtime::block_on(async {
                tokio::task::spawn_blocking(move || select_vault(vault_dir)).await
            })
            .unwrap_or_else(|_| Arc::new(MemorySecretStore::default()));
            // Managed editor workspace: recreated empty at every start.
            let edit_dir = app.path().app_cache_dir().unwrap_or_else(|_| data_dir.join("cache")).join("edit");
            let _ = std::fs::remove_dir_all(&edit_dir);
            let _ = std::fs::create_dir_all(&edit_dir);
            let drop_dir = edit_dir.with_file_name("drop");
            let _ = std::fs::remove_dir_all(&drop_dir);
            let _ = std::fs::create_dir_all(&drop_dir);
            let drag_dir = edit_dir.with_file_name("drag");
            let _ = std::fs::remove_dir_all(&drag_dir);
            let _ = std::fs::create_dir_all(&drag_dir);
            // Clear any stale FUSE mountpoints left under {data_dir}/mounts by a
            // previous hard crash ("Transport endpoint is not connected"). Runs
            // off the startup path and never blocks or fails the app.
            {
                let data_dir = data_dir.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = tokio::task::spawn_blocking(move || mount::reconcile_orphan_mounts(&data_dir)).await;
                });
            }
            app.manage(AppState {
                transfers: transfer::TransferManager::new(Some(db.clone())),
                db,
                vault,
                terminals: terminal::TerminalManager::default(),
                sftp: sftp::SftpManager::default(),
                tunnels: tunnels::TunnelManager::default(),
                mounts: mount::MountManager::default(),
                vnc: vnc::VncManager::default(),
                rdp_view: rdp::embedded::RdpViewManager::default(),
                rdp: rdp::RdpManager::default(),
                net: commands::network::NetRuns::default(),
                monitors: monitoring::MonitorManager::default(),
                paths: AppPaths { data_dir, database, log_dir, edit_dir, drop_dir, drag_dir },
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                if window.label() == "main" {
                    if let Some(state) = window.try_state::<AppState>() {
                        state.terminals.close_all();
                        state.tunnels.stop_all();
                        state.mounts.unmount_all();
                        state.vnc.close_all();
                        state.rdp_view.close_all();
                        state.rdp.stop_all();
                        state.net.cancel_all();
                        state.monitors.stop_all();
                        for conn in state.sftp.drain() {
                            tauri::async_runtime::block_on(conn.close());
                        }
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::files::sftp_attach_terminal,
            commands::files::drag_out_stage,
            commands::files::drag_out_start,
            commands::files::drag_out_discard,
            commands::files::drop_stage_begin,
            commands::files::drop_stage_write,
            commands::files::drop_stage_mkdir,
            commands::files::drop_stage_entries,
            commands::files::drop_stage_remove,
            commands::maintenance::backup_create,
            commands::maintenance::backup_inspect,
            commands::maintenance::backup_list_auto,
            commands::maintenance::backup_restore,
            commands::maintenance::backup_cancel_restore,
            commands::maintenance::full_backup_create,
            commands::maintenance::full_backup_inspect,
            commands::maintenance::full_backup_restore,
            commands::maintenance::crash_reports_pending,
            commands::maintenance::crash_reports_dismiss,
            commands::maintenance::log_frontend_error,
            commands::sessions::list_sessions,
            commands::sessions::get_session,
            commands::sessions::create_session,
            commands::sessions::update_session,
            commands::sessions::delete_sessions,
            commands::sessions::duplicate_session,
            commands::sessions::set_session_favorite,
            commands::sessions::move_sessions,
            commands::sessions::bulk_update_sessions,
            commands::sessions::list_tags,
            commands::sessions::export_sessions,
            commands::sessions::ssh_config_preview,
            commands::sessions::ssh_config_import,
            commands::sessions::ssh_config_export,
            commands::mobaxterm::mobaxterm_preview,
            commands::mobaxterm::mobaxterm_import,
            commands::putty::putty_preview,
            commands::putty::putty_import,
            commands::sessions::import_sessions,
            commands::folders::list_folders,
            commands::folders::create_folder,
            commands::folders::rename_folder,
            commands::folders::move_folder,
            commands::folders::set_folder_expanded,
            commands::folders::delete_folder,
            commands::settings::get_settings,
            commands::settings::set_settings,
            commands::settings::reset_settings,
            commands::settings::get_layout,
            commands::settings::save_layout,
            commands::credentials::list_credentials,
            commands::credentials::create_credential,
            commands::credentials::update_credential,
            commands::credentials::delete_credential,
            commands::credentials::vault_info,
            commands::credentials::vault_unlock,
            commands::credentials::vault_lock,
            commands::credentials::trust_host_key,
            commands::credentials::list_known_hosts,
            commands::credentials::remove_known_host,
            commands::credentials::export_known_hosts,
            commands::history::list_connection_history,
            commands::history::clear_connection_history,
            commands::history::prune_history_now,
            commands::history::dashboard_stats,
            commands::history::recent_sessions,
            commands::system::app_info,
            commands::system::list_shells,
            commands::logs::open_logs_folder,
            commands::logs::list_session_logs,
            commands::logs::open_app_logs_folder,
            commands::logs::read_app_log,
            commands::logs::copy_diagnostics,
            commands::terminal::open_local_terminal,
            commands::terminal::connect_ssh,
            commands::terminal::test_ssh_connection,
            commands::terminal::terminal_write,
            commands::terminal::terminal_resize,
            commands::terminal::terminal_close,
            commands::terminal::list_terminals,
            commands::files::fs_list,
            commands::files::fs_places,
            commands::files::fs_home,
            commands::files::fs_mkdir,
            commands::files::fs_create_file,
            commands::files::fs_rename,
            commands::files::fs_delete,
            commands::files::fs_copy,
            commands::files::fs_chmod,
            commands::files::fs_stat,
            commands::files::write_text_file,
            commands::files::sftp_open,
            commands::files::sftp_close,
            commands::files::sftp_list_open,
            commands::files::sftp_list,
            commands::files::sftp_stat,
            commands::files::sftp_mkdir,
            commands::files::sftp_create_file,
            commands::files::sftp_rename,
            commands::files::sftp_delete,
            commands::files::sftp_copy,
            commands::files::sftp_chmod,
            commands::files::editor_open,
            commands::files::editor_save,
            commands::files::transfer_check_conflicts,
            commands::files::transfer_start,
            commands::files::sftp_sync_plan,
            commands::files::sftp_sync_run,
            commands::files::sftp_sync_plan_bidi,
            commands::files::sftp_sync_run_bidi,
            commands::files::transfers_subscribe,
            commands::files::transfer_pause,
            commands::files::transfer_resume,
            commands::files::transfer_cancel,
            commands::files::transfer_retry,
            commands::files::transfers_clear_finished,
            commands::files::list_transfer_history,
            commands::files::clear_transfer_history,
            commands::tools::list_ssh_keys,
            commands::tools::generate_ssh_key,
            commands::tools::import_ssh_key,
            commands::tools::update_ssh_key,
            commands::tools::delete_ssh_key,
            commands::tools::ssh_key_usage,
            commands::tools::export_public_key,
            commands::tools::list_tunnels,
            commands::tools::save_tunnel,
            commands::tools::delete_tunnel,
            commands::tools::tunnels_subscribe,
            commands::tools::start_tunnel,
            commands::tools::stop_tunnel,
            commands::tools::check_dangerous,
            commands::tools::multi_exec_run,
            commands::tools::terminals_broadcast,
            commands::tools::list_macros,
            commands::tools::save_macro,
            commands::tools::delete_macro,
            commands::tools::log_macro_run,
            commands::snippets::list_snippets,
            commands::snippets::create_snippet,
            commands::snippets::update_snippet,
            commands::snippets::delete_snippet,
            commands::tools::list_command_history,
            commands::tools::clear_command_history,
            commands::tools::list_activity,
            commands::tools::clear_activity,
            commands::audit::export_activity,
            commands::terminal::connect_telnet,
            commands::terminal::connect_rlogin,
            commands::terminal::open_serial,
            commands::terminal::list_serial_ports,
            commands::network::net_run_process,
            commands::network::net_cancel,
            commands::network::net_dns,
            commands::network::net_reverse_dns,
            commands::network::net_port_check,
            commands::network::net_udp_probe,
            commands::network::net_whois,
            commands::network::net_local_info,
            commands::network::net_public_ip,
            commands::network::net_http,
            commands::network::net_tls,
            commands::network::net_bandwidth,
            commands::remote::monitor_start,
            commands::remote::terminal_monitor_start,
            commands::remote::monitor_stop,
            commands::remote::monitor_list,
            commands::remote::vnc_connect,
            commands::remote::vnc_input,
            commands::remote::vnc_disconnect,
            commands::remote::rdp_view_connect,
            commands::remote::rdp_view_input,
            commands::remote::rdp_view_disconnect,
            commands::remote::rdp_client_info,
            commands::remote::rdp_launch,
            commands::remote::rdp_stop,
            commands::mounts::mount_dependencies,
            commands::mounts::download_rclone,
            commands::mounts::mount_session,
            commands::mounts::mount_startup_sessions,
            commands::mounts::unmount,
            commands::mounts::remount,
            commands::mounts::mount_reveal,
            commands::mounts::list_mounts,
            commands::mounts::mounts_subscribe,
            commands::mounts::list_network_mounts,
            commands::mounts::save_network_mount,
            commands::mounts::delete_network_mount,
            commands::mounts::mount_network_drive,
            commands::window::open_session_window,
        ])
        .run(tauri::generate_context!())
        .expect("error while running NexTerm");
}
