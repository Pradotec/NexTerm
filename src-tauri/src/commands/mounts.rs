//! "Mount as drive" IPC commands: detect dependencies, (optionally) download a
//! verified rclone binary, and mount/unmount SFTP and S3 sessions as real OS
//! drives via [`crate::mount`].
//!
//! Secrets are resolved from the vault exactly like `sftp_open`/`open_s3` and
//! handed to the rclone child through its environment only (see
//! [`crate::mount`] for the argv/secret rationale).

use std::time::Duration;

use tauri::ipc::Channel;
use tauri::State;

use crate::commands::terminal::OneTimeSecret;
use crate::error::{AppError, AppResult};
use crate::models::{new_id, AuthMethod, NetworkMount, NetworkMountInput, NetworkMountType, Protocol, Session};
use crate::mount::{
    self, Backend, Dependencies, MountSpec, MountStatus, MountTarget, RcloneInfo, VfsOptions, VfsOverrides,
};
use crate::state::AppState;

/// rclone's official download host. Only this host is contacted, over HTTPS
/// with certificate verification (see [`crate::network::http_client`]).
const RCLONE_DOWNLOAD_BASE: &str = "https://downloads.rclone.org";

// ------------------------------------------------------- dependency check ---

#[tauri::command]
pub async fn mount_dependencies(state: State<'_, AppState>) -> AppResult<Dependencies> {
    let data_dir = state.paths.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        let rclone = mount::find_rclone(&data_dir).map(|(path, source)| {
            let mut cmd = std::process::Command::new(&path);
            cmd.arg("version");
            // Windows: don't flash a console window when probing rclone.
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
            }
            let version =
                cmd.output().ok().and_then(|o| mount::parse_rclone_version(&String::from_utf8_lossy(&o.stdout)));
            RcloneInfo { path: path.to_string_lossy().into_owned(), version, source }
        });
        let driver_present = mount::driver_present();
        let ready = rclone.is_some() && driver_present;
        Dependencies { rclone, driver_present, driver_name: mount::driver_name().into(), ready }
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))
}

// ---------------------------------------------- optional verified download ---

/// Downloads the official rclone release for this OS/arch into
/// `{data_dir}/bin`, verifying its SHA256 against rclone's published checksum
/// file before the binary is extracted. Refuses on any mismatch so an
/// unverified binary is never written or run.
#[tauri::command]
pub async fn download_rclone(state: State<'_, AppState>) -> AppResult<RcloneInfo> {
    let (os, arch) = mount::rclone_os_arch()
        .ok_or_else(|| AppError::Validation("automatic rclone download is not supported on this platform".into()))?;
    let data_dir = state.paths.data_dir.clone();

    let client = crate::network::http_client(Duration::from_secs(120))?;

    // 1) Resolve the current version.
    let version_txt = client
        .get(format!("{RCLONE_DOWNLOAD_BASE}/version.txt"))
        .send()
        .await
        .map_err(|e| AppError::Other(format!("could not reach the rclone download server: {e}")))?
        .error_for_status()
        .map_err(|e| AppError::Other(format!("rclone download server error: {e}")))?
        .text()
        .await
        .map_err(|e| AppError::Other(e.to_string()))?;
    let version = mount::parse_rclone_version(&version_txt)
        .ok_or_else(|| AppError::Other("could not read the current rclone version".into()))?;

    let zip_name = mount::rclone_zip_name(&version, os, arch);

    // 2) Fetch the published checksums for this version.
    let sums = client
        .get(format!("{RCLONE_DOWNLOAD_BASE}/{version}/SHA256SUMS"))
        .send()
        .await
        .map_err(|e| AppError::Other(format!("could not fetch rclone checksums: {e}")))?
        .error_for_status()
        .map_err(|e| AppError::Other(format!("rclone checksum fetch failed: {e}")))?
        .text()
        .await
        .map_err(|e| AppError::Other(e.to_string()))?;
    let expected = mount::checksum_for(&sums, &zip_name)
        .ok_or_else(|| AppError::Other(format!("no published checksum for {zip_name}")))?;

    // 3) Download the release archive.
    let bytes = client
        .get(format!("{RCLONE_DOWNLOAD_BASE}/{version}/{zip_name}"))
        .send()
        .await
        .map_err(|e| AppError::Other(format!("could not download rclone: {e}")))?
        .error_for_status()
        .map_err(|e| AppError::Other(format!("rclone download failed: {e}")))?
        .bytes()
        .await
        .map_err(|e| AppError::Other(e.to_string()))?;

    // 4) Verify BEFORE writing or extracting anything. Refuse on mismatch.
    let actual = mount::sha256_hex(&bytes);
    if actual != expected {
        return Err(AppError::Other("rclone download failed SHA256 verification and was discarded".into()));
    }

    // 5) Extract the single rclone binary from the verified archive.
    let dest = mount::managed_rclone_path(&data_dir);
    tokio::task::spawn_blocking(move || extract_rclone(&bytes, &dest))
        .await
        .map_err(|e| AppError::Other(e.to_string()))??;

    mount_dependencies(state)
        .await?
        .rclone
        .ok_or_else(|| AppError::Other("rclone was downloaded but could not be located afterwards".into()))
}

/// Extracts the `rclone[.exe]` entry from a verified release zip to `dest`.
fn extract_rclone(zip_bytes: &[u8], dest: &std::path::Path) -> AppResult<()> {
    use std::io::Read;
    let reader = std::io::Cursor::new(zip_bytes);
    let mut archive =
        zip::ZipArchive::new(reader).map_err(|e| AppError::Other(format!("invalid rclone archive: {e}")))?;
    let want = if cfg!(windows) { "rclone.exe" } else { "rclone" };
    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|e| AppError::Other(e.to_string()))?;
        let name = file.enclosed_name().map(|p| p.file_name().map(|f| f.to_string_lossy().into_owned()));
        if name.flatten().as_deref() != Some(want) {
            continue;
        }
        let mut buf = Vec::with_capacity(file.size() as usize);
        file.read_to_end(&mut buf).map_err(AppError::Io)?;
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(dest, &buf)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(dest, std::fs::Permissions::from_mode(0o755))?;
        }
        return Ok(());
    }
    Err(AppError::Other("the rclone archive did not contain the rclone binary".into()))
}

// ----------------------------------------------------------- mount / list ---

#[tauri::command]
pub fn list_mounts(state: State<'_, AppState>) -> Vec<MountStatus> {
    state.mounts.statuses()
}

#[tauri::command]
pub fn mounts_subscribe(state: State<'_, AppState>, on_event: Channel<MountStatus>) -> Vec<MountStatus> {
    state.mounts.subscribe(on_event);
    state.mounts.statuses()
}

#[tauri::command]
pub async fn unmount(state: State<'_, AppState>, mount_id: String) -> AppResult<()> {
    // Capture target/session before the mount is torn down, for the audit log.
    let info = state.mounts.statuses().into_iter().find(|s| s.id == mount_id);
    state.mounts.unmount(&mount_id).await?;
    if let Some(s) = info {
        let _ = state
            .db
            .log_activity("system", Some(&s.session_id), &format!("Unmounted '{}'", s.session_name), None, "info")
            .await;
    }
    Ok(())
}

/// Retries a previously failed (or stopped) mount, re-arming it from the spec
/// the registry retained — no re-prompt is needed because the spec already
/// carries the obscured secret / key path.
///
/// The original mount id is reused, so the existing `Error` row is replaced in
/// place (not duplicated) and a FRESH attempt budget begins (the supervisor
/// started here has its own `intentional=false` flag). If nothing was retained
/// (e.g. the app was restarted since), a clear error asks the user to mount the
/// session again. If the mount is somehow already active, remounting is refused
/// rather than double-arming the same id.
#[tauri::command]
pub async fn remount(state: State<'_, AppState>, mount_id: String) -> AppResult<MountStatus> {
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut spec = state.mounts.retained_spec(&mount_id).ok_or_else(|| {
        AppError::NotFound("nothing to retry for this drive — mount the session again from the sessions list".into())
    })?;

    // A mount that is currently reconnecting is still live (its supervisor owns
    // the child), so it cannot be re-armed through the spawn path. Instead force
    // an immediate retry: reset its backoff budget and wake it now. A healthy,
    // mounted drive is left untouched (force_retry returns None).
    if state.mounts.is_mounted(&mount_id) {
        if let Some(status) = state.mounts.force_retry(&mount_id) {
            tracing::info!(mount = %status.id, "mount force-retried (backoff cut short, budget reset)");
            return Ok(status);
        }
        return Err(AppError::Validation("this drive is already active".into()));
    }

    // Dependencies must still be present.
    let deps = mount_dependencies(state.clone()).await?;
    let Some(rclone) = deps.rclone.as_ref() else {
        return Err(AppError::Validation(
            "rclone is required to mount a drive — install it or use the Download rclone button".into(),
        ));
    };
    if !deps.driver_present {
        return Err(AppError::Validation(format!(
            "the {} filesystem driver is required to mount a drive",
            deps.driver_name
        )));
    }

    let session_id = spec.session_id.clone();
    let session_name = spec.session_name.clone();
    let rclone_path = std::path::PathBuf::from(&rclone.path);
    // If the drive letter this mount used is now occupied (a leftover still holds
    // it), retry on a fresh free letter instead of failing with the same error.
    #[cfg(windows)]
    if let MountTarget::DriveLetter(c) = spec.target {
        if mount::occupied_drive_letters().contains(&c.to_ascii_uppercase()) {
            let mut used: Vec<char> = state
                .mounts
                .statuses()
                .iter()
                .filter(|s| matches!(s.state, mount::MountState::Mounting | mount::MountState::Mounted))
                .filter_map(|s| s.target.chars().next())
                .collect();
            used.extend(mount::occupied_drive_letters());
            if let Some(l) = mount::free_drive_letter(&used) {
                spec.target = MountTarget::DriveLetter(l);
            }
        }
    }
    // Re-arm through the exact same path the initial mount uses, reusing the id.
    let status = state.mounts.mount(&rclone_path, spec)?;
    tracing::info!(mount = %status.id, target = %status.target, "mount retried");
    let _ =
        state.db.log_activity("system", Some(&session_id), &format!("Remounted '{session_name}'"), None, "info").await;
    Ok(status)
}

/// Opens a mounted drive in the OS file manager.
#[tauri::command]
pub fn mount_reveal(state: State<'_, AppState>, mount_id: String) -> AppResult<()> {
    let target = state
        .mounts
        .statuses()
        .into_iter()
        .find(|s| s.id == mount_id)
        .map(|s| s.target)
        .ok_or_else(|| AppError::NotFound(format!("no mount '{mount_id}'")))?;
    // On Windows a drive mount is shown as "Z:\".
    let path = if target.ends_with(':') { format!("{target}\\") } else { target };
    let (program, args): (&str, Vec<&str>) = if cfg!(windows) {
        ("explorer", vec![])
    } else if cfg!(target_os = "macos") {
        ("open", vec![])
    } else {
        ("xdg-open", vec![])
    };
    std::process::Command::new(program)
        .args(args)
        .arg(&path)
        .spawn()
        .map_err(|e| AppError::Other(format!("could not open the file manager: {e}")))?;
    Ok(())
}

/// Mounts a saved SFTP or S3 session as a real OS drive.
///
/// The last four arguments are optional PER-MOUNT overrides supplied by the
/// "Mount options" dialog, applied on top of the session's stored preferences.
/// Their convention is uniform: `Some(..)` is an explicit choice the dialog made
/// (and WINS over the session value — even an empty string, which clears the
/// corresponding preference), while `None` means "no override, use the session's
/// stored value". So every non-dialog caller keeps its previous behaviour by
/// passing `None`.
///
/// * `remote_path_override` — the SFTP subtree exposed as the drive root (SFTP
///   only; empty = login/home directory, run through the same `normalize_remote_path`
///   semantics as the session value).
/// * `drive_letter_override` — the preferred Windows drive letter (empty = Auto).
/// * `mount_path_override` — a custom Unix mountpoint (empty = default).
/// * `cache_mode_override` — the VFS cache mode (off|minimal|writes|full).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn mount_session(
    state: State<'_, AppState>,
    session_id: String,
    secret: Option<OneTimeSecret>,
    options: Option<VfsOverrides>,
    remote_path_override: Option<String>,
    drive_letter_override: Option<String>,
    mount_path_override: Option<String>,
    cache_mode_override: Option<String>,
) -> AppResult<MountStatus> {
    let session = state.db.get_session(&session_id).await?;
    if !matches!(session.protocol, Protocol::Ssh | Protocol::Sftp | Protocol::S3) {
        return Err(AppError::Validation(format!("'{}' cannot be mounted (only SFTP and S3 sessions)", session.name)));
    }

    // Dependencies must be present; never attempt a mount otherwise.
    let deps = mount_dependencies(state.clone()).await?;
    let Some(rclone) = deps.rclone.as_ref() else {
        return Err(AppError::Validation(
            "rclone is required to mount a drive — install it or use the Download rclone button".into(),
        ));
    };
    if !deps.driver_present {
        return Err(AppError::Validation(format!(
            "the {} filesystem driver is required to mount a drive",
            deps.driver_name
        )));
    }

    let backend = resolve_backend(&state, &session, secret.as_ref(), remote_path_override.as_deref()).await?;
    let mut options = VfsOptions::default().with_overrides(&options.unwrap_or_default())?;
    // A one-off cache mode from the dialog wins over the settings-derived options
    // above; validated through the same path (an invalid mode is rejected).
    if let Some(mode) = cache_mode_override.as_deref().map(str::trim).filter(|m| !m.is_empty()) {
        options = options.with_overrides(&VfsOverrides { cache_mode: Some(mode.to_string()), ..Default::default() })?;
    }

    // Pick a target that is not already in use by another mount, honoring any
    // per-mount drive-letter / mountpoint override from the dialog.
    let target = choose_target(&state, &session, drive_letter_override.as_deref(), mount_path_override.as_deref())?;
    let cache_dir = state.paths.data_dir.join("cache").join("mounts");

    let spec = MountSpec {
        id: new_id(),
        session_id: session.id.clone(),
        session_name: session.name.clone(),
        backend,
        target,
        options,
        cache_dir,
    };

    let rclone_path = std::path::PathBuf::from(&rclone.path);
    // Log the actual rclone remote (e.g. ":sftp:/" for the server root vs ":sftp:"
    // for home) so a Diagnostics bundle shows exactly what was mounted. No secret.
    let rclone_remote = spec.backend.source();
    let status = state.mounts.mount(&rclone_path, spec)?;
    tracing::info!(
        mount = %status.id,
        target = %status.target,
        remote = %rclone_remote,
        binary = ?rclone.source,
        "mount started"
    );
    let _ = state
        .db
        .log_activity(
            "system",
            Some(&session.id),
            &format!("Mounted '{}' at {}", session.name, status.target),
            None,
            "info",
        )
        .await;
    Ok(status)
}

/// Mounts every session whose `options.mount_at_startup` is set, using the same
/// path [`mount_session`] does, but only when it can be done NON-INTERACTIVELY
/// (key auth, or a password already in the vault). Sessions that would need an
/// interactive prompt are skipped with a logged note.
///
/// Resilient by design: missing dependencies make it a no-op (it never errors
/// the whole app at startup), and one session failing — a backend error, a
/// resolve failure, or the supervisor dropping a mount — never aborts the
/// others. A mount that starts but then fails surfaces as an `Error` row the
/// user can force-retry from the Mounts view. Returns the mounts it started.
#[tauri::command]
pub async fn mount_startup_sessions(state: State<'_, AppState>) -> AppResult<Vec<MountStatus>> {
    // Dependencies missing → nothing to do; don't fail the app's bootstrap.
    let deps = mount_dependencies(state.clone()).await?;
    let Some(rclone) = deps.rclone.as_ref() else {
        tracing::info!("auto-mount skipped: rclone is not available");
        return Ok(Vec::new());
    };
    if !deps.driver_present {
        tracing::info!(driver = %deps.driver_name, "auto-mount skipped: filesystem driver not present");
        return Ok(Vec::new());
    }
    let rclone_path = std::path::PathBuf::from(&rclone.path);

    let sessions = state.db.list_sessions().await?;
    let mut started = Vec::new();
    for session in sessions.into_iter().filter(|s| s.options.mount_at_startup) {
        if !matches!(session.protocol, Protocol::Ssh | Protocol::Sftp | Protocol::S3) {
            tracing::info!(session = %session.name, "auto-mount skipped: not a mountable protocol");
            continue;
        }
        // Already mounted (or mounting/reconnecting) for this session: leave it.
        if state.mounts.statuses().iter().any(|m| {
            m.session_id == session.id
                && matches!(
                    m.state,
                    mount::MountState::Mounting | mount::MountState::Mounted | mount::MountState::Reconnecting
                )
        }) {
            continue;
        }

        // Resolve non-interactively: no one-time secret is available at startup,
        // so anything needing a prompt (or an unreadable vault) is skipped.
        let backend = match resolve_backend(&state, &session, None, None).await {
            Ok(b) => b,
            Err(AppError::AuthRequired(_)) => {
                tracing::info!(session = %session.name, "auto-mount skipped: needs an interactive password");
                continue;
            }
            Err(e) => {
                tracing::warn!(session = %session.name, error = %e, "auto-mount skipped: could not resolve the backend");
                continue;
            }
        };
        let target = match choose_target(&state, &session, None, None) {
            Ok(t) => t,
            Err(e) => {
                tracing::warn!(session = %session.name, error = %e, "auto-mount skipped: no mount target available");
                continue;
            }
        };
        let spec = MountSpec {
            id: new_id(),
            session_id: session.id.clone(),
            session_name: session.name.clone(),
            backend,
            target,
            options: VfsOptions::default(),
            cache_dir: state.paths.data_dir.join("cache").join("mounts"),
        };
        match state.mounts.mount(&rclone_path, spec) {
            Ok(status) => {
                tracing::info!(mount = %status.id, session = %session.name, target = %status.target, "auto-mounted at startup");
                let _ = state
                    .db
                    .log_activity(
                        "system",
                        Some(&session.id),
                        &format!("Auto-mounted '{}' at {}", session.name, status.target),
                        None,
                        "info",
                    )
                    .await;
                started.push(status);
            }
            Err(e) => {
                // A synchronous mount error (e.g. a target conflict) must not stop
                // the remaining sessions from mounting.
                tracing::warn!(session = %session.name, error = %e, "auto-mount failed to start");
            }
        }
    }

    // Also auto-mount flagged standalone network drives (SMB/WebDAV/FTP), using
    // the password stored in the vault — non-interactively, like the sessions
    // above. One failing drive never aborts the others.
    let net_mounts = state.db.list_network_mounts(state.vault.as_ref()).await.unwrap_or_default();
    for nm in net_mounts.into_iter().filter(|n| n.auto_mount) {
        if state.mounts.statuses().iter().any(|m| {
            m.session_id == nm.id
                && matches!(
                    m.state,
                    mount::MountState::Mounting | mount::MountState::Mounted | mount::MountState::Reconnecting
                )
        }) {
            continue;
        }
        let password = state.db.resolve_network_mount_password(&nm.id, state.vault.as_ref()).await.ok().flatten();
        let spec = match network_mount_spec(&state, &nm, password, None) {
            Ok(s) => s,
            Err(e) => {
                tracing::warn!(drive = %nm.name, error = %e, "auto-mount skipped: could not build the network drive");
                continue;
            }
        };
        match state.mounts.mount(&rclone_path, spec) {
            Ok(status) => {
                tracing::info!(mount = %status.id, drive = %nm.name, target = %status.target, "auto-mounted network drive at startup");
                let _ = state
                    .db
                    .log_activity(
                        "system",
                        None,
                        &format!("Auto-mounted network drive '{}' at {}", nm.name, status.target),
                        None,
                        "info",
                    )
                    .await;
                started.push(status);
            }
            Err(e) => tracing::warn!(drive = %nm.name, error = %e, "network-drive auto-mount failed to start"),
        }
    }

    Ok(started)
}

// ------------------------------------------------ standalone network drives ---

/// Lists the saved standalone network drives (SMB/WebDAV/FTP). Passwords are
/// never returned — each row's `hasPassword` reflects the vault only.
#[tauri::command]
pub async fn list_network_mounts(state: State<'_, AppState>) -> AppResult<Vec<NetworkMount>> {
    state.db.list_network_mounts(state.vault.as_ref()).await
}

/// Creates (when `id` is `None`) or updates a saved network drive. A non-empty
/// `input.password` is stored in the vault keyed by the drive id; `""` clears a
/// stored password and `null` leaves it unchanged (see the DB layer).
#[tauri::command]
pub async fn save_network_mount(
    state: State<'_, AppState>,
    id: Option<String>,
    input: NetworkMountInput,
) -> AppResult<NetworkMount> {
    match id {
        Some(id) => state.db.update_network_mount(&id, input, state.vault.as_ref()).await,
        None => state.db.create_network_mount(input, state.vault.as_ref()).await,
    }
}

/// Deletes a saved network drive and its stored vault password. Any active mount
/// of this drive is unmounted first.
#[tauri::command]
pub async fn delete_network_mount(state: State<'_, AppState>, id: String) -> AppResult<()> {
    if let Some(m) = state
        .mounts
        .statuses()
        .into_iter()
        .find(|s| s.session_id == id && !matches!(s.state, mount::MountState::Unmounted))
    {
        let _ = state.mounts.unmount(&m.id).await;
    }
    state.db.delete_network_mount(&id, state.vault.as_ref()).await
}

/// Builds the resolved [`Backend`] for a network drive, obscuring the password
/// (when any) so it reaches rclone through the environment only.
fn network_mount_backend(nm: &NetworkMount, password: Option<String>) -> Backend {
    let pass_obscured = password.filter(|p| !p.is_empty()).map(|p| mount::obscure(&p));
    let user = nm.username.clone().unwrap_or_default();
    let remote_path = nm.remote_path.clone();
    match nm.kind {
        NetworkMountType::Smb => Backend::Smb {
            host: nm.host.clone().unwrap_or_default(),
            share: nm.share.clone().unwrap_or_default(),
            domain: nm.domain.clone(),
            user,
            pass_obscured,
            remote_path,
        },
        NetworkMountType::WebDav => Backend::WebDav {
            url: nm.url.clone().unwrap_or_default(),
            vendor: nm.vendor.clone(),
            user,
            pass_obscured,
            remote_path,
        },
        NetworkMountType::Ftp => Backend::Ftp {
            host: nm.host.clone().unwrap_or_default(),
            port: nm.port.unwrap_or(21),
            user,
            pass_obscured,
            explicit_tls: nm.explicit_tls,
            remote_path,
        },
    }
}

/// Assembles a [`MountSpec`] for a network drive: resolved backend, a free/
/// preferred drive letter (or mountpoint), and the saved cache settings with any
/// per-mount `overrides` applied on top. Reuses the same target-selection logic
/// as session mounts.
fn network_mount_spec(
    state: &AppState,
    nm: &NetworkMount,
    password: Option<String>,
    overrides: Option<&VfsOverrides>,
) -> AppResult<MountSpec> {
    let backend = network_mount_backend(nm, password);
    // Start from the drive's saved cache settings, then apply dialog overrides.
    let mut options = VfsOptions::default().with_overrides(&VfsOverrides {
        cache_mode: nm.cache_mode.clone(),
        cache_max_size: nm.cache_max_size.clone(),
        ..Default::default()
    })?;
    if let Some(o) = overrides {
        options = options.with_overrides(o)?;
    }
    let preferred = nm.drive_letter.as_deref().and_then(|s| s.trim().chars().next());
    let target = choose_target_for(state, &nm.name, preferred, nm.mount_path.as_deref())?;
    Ok(MountSpec {
        id: new_id(),
        session_id: nm.id.clone(),
        session_name: nm.name.clone(),
        backend,
        target,
        options,
        cache_dir: state.paths.data_dir.join("cache").join("mounts"),
    })
}

/// Mounts a saved standalone network drive as a real OS drive, exactly like
/// [`mount_session`] but from a network-drive record: resolves the vault
/// password, builds the backend, picks a free drive letter / mountpoint and
/// starts rclone through [`crate::mount::MountManager`]. Optional `options` are
/// per-mount VFS overrides.
#[tauri::command]
pub async fn mount_network_drive(
    state: State<'_, AppState>,
    id: String,
    options: Option<VfsOverrides>,
) -> AppResult<MountStatus> {
    let nm = state.db.get_network_mount(&id, state.vault.as_ref()).await?;

    // Already mounted (or mounting/reconnecting) for this drive: refuse a duplicate.
    if state.mounts.statuses().iter().any(|m| {
        m.session_id == nm.id
            && matches!(
                m.state,
                mount::MountState::Mounting | mount::MountState::Mounted | mount::MountState::Reconnecting
            )
    }) {
        return Err(AppError::Validation(format!("'{}' is already mounted", nm.name)));
    }

    // Dependencies must be present; never attempt a mount otherwise.
    let deps = mount_dependencies(state.clone()).await?;
    let Some(rclone) = deps.rclone.as_ref() else {
        return Err(AppError::Validation(
            "rclone is required to mount a drive — install it or use the Download rclone button".into(),
        ));
    };
    if !deps.driver_present {
        return Err(AppError::Validation(format!(
            "the {} filesystem driver is required to mount a drive",
            deps.driver_name
        )));
    }

    let password = state.db.resolve_network_mount_password(&id, state.vault.as_ref()).await?;
    let spec = network_mount_spec(&state, &nm, password, options.as_ref())?;

    let rclone_path = std::path::PathBuf::from(&rclone.path);
    let rclone_remote = spec.backend.source();
    let status = state.mounts.mount(&rclone_path, spec)?;
    tracing::info!(
        mount = %status.id,
        target = %status.target,
        remote = %rclone_remote,
        kind = %nm.kind.as_str(),
        "network drive mount started"
    );
    let _ = state
        .db
        .log_activity(
            "system",
            None,
            &format!("Mounted network drive '{}' at {}", nm.name, status.target),
            None,
            "info",
        )
        .await;
    Ok(status)
}

/// Picks the effective SFTP remote path for a mount: a per-mount `override_val`
/// (from the dialog) wins over the session's stored value; `None` falls back to
/// the session. A blank value (override or session) means the login/home
/// directory, returned as `None`. Pure; unit-tested.
fn effective_remote_path(override_val: Option<&str>, session_val: Option<&str>) -> Option<String> {
    override_val.or(session_val).map(str::to_string).filter(|s| !s.trim().is_empty())
}

/// Picks the effective preferred Windows drive letter: a per-mount `override_val`
/// wins over the session's stored value; `None` falls back to the session. A
/// blank value means "Auto" (no preference), returned as `None`. Pure;
/// unit-tested.
fn effective_preferred_letter(override_val: Option<&str>, session_val: Option<&str>) -> Option<char> {
    override_val.or(session_val).and_then(|s| s.trim().chars().next())
}

/// Picks the effective Unix mountpoint: a per-mount `override_val` wins over the
/// session's stored value; `None` falls back to the session. A blank value means
/// "the default mountpoint under the data dir", returned as `None`. Pure;
/// unit-tested.
fn effective_mount_path(override_val: Option<&str>, session_val: Option<&str>) -> Option<String> {
    override_val.or(session_val).map(str::to_string).filter(|p| !p.trim().is_empty())
}

/// Picks a drive letter (Windows) or mountpoint (Unix) for a session, honoring a
/// per-mount override from the dialog first, then the session's stored mount
/// preferences:
///
/// * Windows: the preferred drive letter (`drive_letter_override`, else
///   `options.mount_drive_letter`) is used when it is free; when it is occupied
///   we fall back to a free letter (never hard-fail) and log which was used.
///   Letters held by any active mount or by the OS (disks, network drives,
///   leftover mounts) are always skipped.
/// * Unix: a custom mountpoint (`mount_path_override`, else `options.mount_path`)
///   is used (created on mount), else the default directory under the data dir.
fn choose_target(
    state: &AppState,
    session: &Session,
    drive_letter_override: Option<&str>,
    mount_path_override: Option<&str>,
) -> AppResult<MountTarget> {
    let preferred = effective_preferred_letter(drive_letter_override, session.options.mount_drive_letter.as_deref());
    let mount_path = effective_mount_path(mount_path_override, session.options.mount_path.as_deref());
    choose_target_for(state, &session.name, preferred, mount_path.as_deref())
}

/// Picks a mount target for an arbitrary `name` from a preferred drive letter
/// (Windows) or custom mountpoint (Unix), skipping letters held by active mounts
/// or the OS. Shared by session mounts and standalone network drives.
fn choose_target_for(
    state: &AppState,
    name: &str,
    preferred: Option<char>,
    mount_path: Option<&str>,
) -> AppResult<MountTarget> {
    let active = state.mounts.statuses();
    if cfg!(windows) {
        let mut used: Vec<char> = active
            .iter()
            .filter(|s| matches!(s.state, mount::MountState::Mounting | mount::MountState::Mounted))
            .filter_map(|s| s.target.chars().next())
            .collect();
        // Also skip letters Windows already holds (disks, network drives, or a
        // leftover mount), so we never pick one rclone would reject.
        used.extend(mount::occupied_drive_letters());
        let letter = mount::choose_drive_letter(preferred, &used)
            .ok_or_else(|| AppError::Conflict("no free drive letter is available".into()))?;
        if let Some(p) = preferred {
            if p.to_ascii_uppercase() != letter {
                tracing::warn!(
                    name = %name,
                    requested = %p,
                    used = %letter,
                    "preferred drive letter is occupied — mounted on a free letter instead"
                );
            }
        }
        Ok(MountTarget::DriveLetter(letter))
    } else {
        let path = match mount_path.map(str::trim).filter(|p| !p.is_empty()) {
            Some(p) => std::path::PathBuf::from(p),
            None => mount::mountpoint_path(&state.paths.data_dir, name),
        };
        Ok(MountTarget::Path(path))
    }
}

/// Resolves a session into a ready-to-mount [`Backend`], pulling secrets from
/// the vault (or a one-time prompt) the same way the explorer does. Returns
/// `AuthRequired` when a needed secret is missing, so the UI can prompt.
async fn resolve_backend(
    state: &AppState,
    session: &Session,
    secret: Option<&OneTimeSecret>,
    remote_path_override: Option<&str>,
) -> AppResult<Backend> {
    let stored = match &session.credential_id {
        Some(cid) => state.db.resolve_secret(cid, state.vault.as_ref()).await?,
        None => None,
    };

    match session.protocol {
        Protocol::S3 => {
            let access_key = session.username.as_deref().unwrap_or_default().to_string();
            if access_key.is_empty() {
                return Err(AppError::Validation("an S3 access key id is required (set it as the username)".into()));
            }
            let secret_key = secret
                .and_then(|s| s.password.clone())
                .or(stored)
                .ok_or_else(|| AppError::AuthRequired(format!("secret access key required for {access_key}")))?;
            let endpoint = session.options.endpoint.clone().filter(|e| !e.trim().is_empty());
            let region =
                session.options.region.clone().filter(|r| !r.trim().is_empty()).unwrap_or_else(|| "us-east-1".into());
            let provider = if endpoint.is_some() { "Other" } else { "AWS" }.to_string();
            Ok(Backend::S3 {
                provider,
                access_key,
                secret_key,
                endpoint,
                region,
                force_path_style: session.options.path_style,
                bucket: session.options.bucket.clone().filter(|b| !b.trim().is_empty()),
            })
        }
        // SSH and SFTP both mount over SFTP.
        _ => {
            let host = session.host.clone();
            let port = session.effective_port().unwrap_or(22);

            // Verify the server's host key like the terminal and explorer do:
            // mount only a host the user has already trusted, and hand rclone the
            // trusted host keys to pin so it refuses an unknown or changed key.
            // The host/port/pinning are unchanged by the alternate-user options
            // below — it is always the same server.
            let trusted = state.db.trusted_host_keys(&host, port).await?;
            if trusted.is_empty() {
                return Err(AppError::Validation(format!(
                    "the host key for {host}:{port} is not trusted yet — connect to this server once over SSH or SFTP and accept its key, then mount it"
                )));
            }

            // Remote subtree exposed as the drive root (empty = home root). A
            // per-mount override from the dialog wins over the session value.
            let remote_path = effective_remote_path(remote_path_override, session.options.mount_remote_path.as_deref());

            // An alternate mount user authenticates independently of the terminal
            // session's user — SFTP has no `su`, so this is a genuine separate SSH
            // login (e.g. mount as "deploy" even when the session connects as
            // root), on the SAME server with the SAME host-key pinning.
            if let Some(alt_user) = session.options.mount_user.clone().filter(|u| !u.is_empty()) {
                // Managed-key auth for the alternate user, when a key is chosen.
                if let Some(kid) = session.options.mount_ssh_key_id.clone().filter(|k| !k.trim().is_empty()) {
                    let managed = state.db.get_ssh_key(&kid).await.ok();
                    let key_file = managed.as_ref().and_then(|k| k.private_key_path.clone()).ok_or_else(|| {
                        AppError::Validation(format!(
                            "the SSH key selected to mount as '{alt_user}' has no private key file"
                        ))
                    })?;
                    return Ok(Backend::Sftp {
                        host,
                        port,
                        user: alt_user,
                        pass_obscured: None,
                        key_file: Some(key_file),
                        host_keys: trusted.clone(),
                        remote_path,
                    });
                }
                // Otherwise fall back to the password path (vault/prompt) for the
                // alternate user.
                let password = secret
                    .and_then(|s| s.password.clone())
                    .or(stored)
                    .ok_or_else(|| AppError::AuthRequired(format!("password required for {alt_user}@{host}")))?;
                return Ok(Backend::Sftp {
                    host,
                    port,
                    user: alt_user,
                    pass_obscured: Some(mount::obscure(&password)),
                    key_file: None,
                    host_keys: trusted.clone(),
                    remote_path,
                });
            }

            // Default: the session's own user and auth.
            let user = session
                .username
                .clone()
                .filter(|u| !u.is_empty())
                .ok_or_else(|| AppError::Validation(format!("session '{}' has no username", session.name)))?;
            match session.auth_method {
                AuthMethod::Key => {
                    let managed = match &session.ssh_key_id {
                        Some(kid) => state.db.get_ssh_key(kid).await.ok(),
                        None => None,
                    };
                    let key_file = managed
                        .as_ref()
                        .and_then(|k| k.private_key_path.clone())
                        .or_else(|| session.private_key_path.clone())
                        .ok_or_else(|| {
                            AppError::Validation(format!("session '{}' has no private key", session.name))
                        })?;
                    Ok(Backend::Sftp {
                        host,
                        port,
                        user,
                        pass_obscured: None,
                        key_file: Some(key_file),
                        host_keys: trusted.clone(),
                        remote_path,
                    })
                }
                _ => {
                    // Password / keyboard-interactive: rclone logs in with a password.
                    let password = secret
                        .and_then(|s| s.password.clone())
                        .or(stored)
                        .ok_or_else(|| AppError::AuthRequired(format!("password required for {user}@{host}")))?;
                    Ok(Backend::Sftp {
                        host,
                        port,
                        user,
                        pass_obscured: Some(mount::obscure(&password)),
                        key_file: None,
                        host_keys: trusted.clone(),
                        remote_path,
                    })
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_path_override_wins_over_session_value() {
        // An explicit override beats the session's stored path.
        assert_eq!(effective_remote_path(Some("/var/www"), Some("/home/deploy")).as_deref(), Some("/var/www"));
        // A blank override (home) clears the session's path rather than falling back.
        assert_eq!(effective_remote_path(Some(""), Some("/home/deploy")), None);
        assert_eq!(effective_remote_path(Some("   "), Some("/srv")), None);
        // No override falls back to the session value.
        assert_eq!(effective_remote_path(None, Some("/srv")).as_deref(), Some("/srv"));
        assert_eq!(effective_remote_path(None, None), None);

        // The chosen override reaches the SFTP source string the drive mounts.
        let with_override = Backend::Sftp {
            host: "h".into(),
            port: 22,
            user: "u".into(),
            pass_obscured: None,
            key_file: Some("/k".into()),
            host_keys: vec![],
            remote_path: effective_remote_path(Some("/var/www"), Some("/home/deploy")),
        };
        let (args, _) = crate::mount::build_command(&MountSpec {
            id: "m".into(),
            session_id: "s".into(),
            session_name: "web".into(),
            backend: with_override,
            target: MountTarget::Path(std::path::PathBuf::from("/m")),
            options: VfsOptions::default(),
            cache_dir: std::path::PathBuf::from("/c"),
        });
        // source() is argv[1]; the override subtree is exposed as the drive root.
        assert_eq!(args[1], ":sftp:/var/www");
    }

    #[test]
    fn root_remote_path_resolves_to_server_root_source() {
        // The exact chain a NORMAL mount (no dialog override) of a session whose
        // mountRemotePath = "/" takes: session value → effective_remote_path(None,
        // Some("/")) → Backend::Sftp.remote_path → source()/build_command → ":sftp:/".
        // This guards the user's reported bug ("/" landing in /root, i.e. the home
        // dir ":sftp:"): NOTHING here may strip "/" to empty.
        //
        // The non-empty filter in effective_remote_path keeps "/" (it is not blank),
        // exactly as the session value survives SessionInput::validate's trim_opt.
        let resolved = effective_remote_path(None, Some("/"));
        assert_eq!(resolved.as_deref(), Some("/"), "\"/\" must survive the non-empty filter");

        // source() turns the kept "/" into the server-root remote, not home.
        let backend = Backend::Sftp {
            host: "h".into(),
            port: 22,
            user: "root".into(),
            pass_obscured: None,
            key_file: Some("/k".into()),
            host_keys: vec![],
            remote_path: resolved.clone(),
        };
        assert_eq!(backend.source(), ":sftp:/", "\"/\" must map to the server filesystem root");

        // And end-to-end through build_command (argv[1] is the rclone remote). A
        // session mounting the home dir yields ":sftp:"; "/" must yield ":sftp:/".
        let (args, _) = crate::mount::build_command(&MountSpec {
            id: "m".into(),
            session_id: "s".into(),
            session_name: "web".into(),
            backend,
            target: MountTarget::Path(std::path::PathBuf::from("/m")),
            options: VfsOptions::default(),
            cache_dir: std::path::PathBuf::from("/c"),
        });
        assert_eq!(args[1], ":sftp:/");

        // Sanity: the empty/home default is distinct (would be the old bug's result).
        assert_eq!(effective_remote_path(None, Some("")), None);
        assert_eq!(effective_remote_path(None, None), None);
    }

    #[test]
    fn drive_letter_override_wins_over_session_value() {
        // An explicit override beats the session's stored letter.
        assert_eq!(effective_preferred_letter(Some("Y"), Some("Z")), Some('Y'));
        // A blank override means Auto — it drops the session preference.
        assert_eq!(effective_preferred_letter(Some(""), Some("Z")), None);
        assert_eq!(effective_preferred_letter(Some("  "), Some("Z")), None);
        // No override uses the session value.
        assert_eq!(effective_preferred_letter(None, Some("Z")), Some('Z'));
        assert_eq!(effective_preferred_letter(None, None), None);
    }

    #[test]
    fn mount_path_override_wins_over_session_value() {
        // An explicit override beats the session's stored mountpoint.
        assert_eq!(effective_mount_path(Some("/mnt/custom"), Some("/mnt/sess")).as_deref(), Some("/mnt/custom"));
        // A blank override means "default mountpoint" — it drops the session value.
        assert_eq!(effective_mount_path(Some("   "), Some("/mnt/sess")), None);
        // No override falls back to the session value.
        assert_eq!(effective_mount_path(None, Some("/mnt/sess")).as_deref(), Some("/mnt/sess"));
        assert_eq!(effective_mount_path(None, None), None);
    }
}
