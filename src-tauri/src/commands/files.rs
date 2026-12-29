//! File explorer, SFTP, editor and transfer commands.

use std::path::Path;

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::State;

use crate::commands::terminal::{open_ssh, OneTimeSecret};
use crate::error::{AppError, AppResult};
use crate::filesystem::{self, looks_binary, DirListing, FileEntry, Place, MAX_EDIT_BYTES};
use crate::ftp::FtpConn;
use crate::models::{new_id, Protocol};
use crate::s3::S3Conn;
use crate::sftp::{RemoteConn, SftpConn, SftpInfo};
use crate::state::AppState;
use crate::transfer::{ConflictPolicy, Direction, TransferInfo};

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> AppResult<T> + Send + 'static) -> AppResult<T> {
    tokio::task::spawn_blocking(f).await.map_err(|e| AppError::Other(e.to_string()))?
}

// ---------------------------------------------------------------- local ---

#[tauri::command]
pub async fn fs_list(path: String) -> AppResult<DirListing> {
    blocking(move || filesystem::list_dir(&path)).await
}

#[tauri::command]
pub fn fs_places() -> Vec<Place> {
    filesystem::places()
}

#[tauri::command]
pub fn fs_home() -> String {
    filesystem::home_dir()
}

#[tauri::command]
pub async fn fs_mkdir(dir: String, name: String) -> AppResult<FileEntry> {
    blocking(move || filesystem::make_dir(&dir, &name)).await
}

#[tauri::command]
pub async fn fs_create_file(dir: String, name: String) -> AppResult<FileEntry> {
    blocking(move || filesystem::create_file(&dir, &name)).await
}

#[tauri::command]
pub async fn fs_rename(path: String, new_dir: Option<String>, new_name: String) -> AppResult<FileEntry> {
    blocking(move || filesystem::rename(&path, new_dir.as_deref(), &new_name)).await
}

#[tauri::command]
pub async fn fs_delete(paths: Vec<String>) -> AppResult<u64> {
    blocking(move || {
        for p in &paths {
            filesystem::remove(p)?;
        }
        Ok(paths.len() as u64)
    })
    .await
}

#[tauri::command]
pub async fn fs_copy(paths: Vec<String>, dest_dir: String) -> AppResult<u64> {
    blocking(move || {
        for p in &paths {
            filesystem::copy(p, &dest_dir)?;
        }
        Ok(paths.len() as u64)
    })
    .await
}

#[tauri::command]
pub async fn fs_chmod(path: String, mode: u32) -> AppResult<()> {
    blocking(move || filesystem::chmod(&path, mode)).await
}

#[tauri::command]
pub async fn fs_stat(path: String) -> AppResult<FileEntry> {
    blocking(move || filesystem::entry_from_path(&filesystem::require_absolute(&path)?)).await
}

/// Writes UTF-8 `contents` to the local file at `path`, overwriting it. The
/// webview has no filesystem plugin, so features that serialise data on the
/// frontend (e.g. terminal scrollback export) save through this command after
/// picking a destination with the dialog plugin. The path must be absolute.
#[tauri::command]
pub async fn write_text_file(path: String, contents: String) -> AppResult<()> {
    blocking(move || {
        let p = filesystem::require_absolute(&path)?;
        std::fs::write(&p, contents.as_bytes())?;
        Ok(())
    })
    .await
}

// ----------------------------------------------------------------- sftp ---

#[tauri::command]
pub async fn sftp_open(
    state: State<'_, AppState>,
    session_id: String,
    secret: Option<OneTimeSecret>,
) -> AppResult<SftpInfo> {
    let session = state.db.get_session(&session_id).await?;
    if session.protocol == Protocol::Ftp {
        return open_ftp(&state, &session, secret.as_ref()).await;
    }
    if session.protocol == Protocol::S3 {
        return open_s3(&state, &session, secret.as_ref()).await;
    }
    let (handle, jump) = open_ssh(&state, &session, secret.as_ref()).await?;
    let conn = SftpConn::open(new_id(), session.id.clone(), session.name.clone(), handle, jump).await?;
    let info = state.sftp.insert(RemoteConn::Sftp(std::sync::Arc::new(conn))).info();
    tracing::info!(sftp = %info.id, host = %session.host, "sftp session opened");
    Ok(info)
}

/// Opens an FTP/FTPS connection for a saved FTP session. The password is
/// resolved from the credential vault (or a one-time prompt) and only held for
/// the login; an FTP session with no username logs in anonymously.
async fn open_ftp(
    state: &AppState,
    session: &crate::models::Session,
    secret: Option<&OneTimeSecret>,
) -> AppResult<SftpInfo> {
    use std::time::Duration;
    let _ = state.db.record_connection_event(session, "attempt", None).await;
    let result = async {
        let stored = match &session.credential_id {
            Some(cid) => state.db.resolve_secret(cid, state.vault.as_ref()).await?,
            None => None,
        };
        let password = secret.and_then(|s| s.password.clone()).or(stored);
        // A named login needs a password; prompt for it (like SSH) instead of
        // silently attempting an anonymous login. An empty username is anonymous.
        let named = session.username.as_deref().is_some_and(|u| !u.is_empty());
        if named && password.is_none() {
            return Err(AppError::AuthRequired(format!(
                "password required for {}@{}",
                session.username.as_deref().unwrap_or_default(),
                session.host
            )));
        }
        let timeout = Duration::from_secs(session.options.connect_timeout_secs.unwrap_or(15) as u64);
        FtpConn::open(
            new_id(),
            session.id.clone(),
            session.name.clone(),
            &session.host,
            session.effective_port().unwrap_or(21),
            session.username.as_deref(),
            password.as_deref(),
            session.options.ftps,
            timeout,
        )
        .await
    }
    .await;
    match result {
        Ok(conn) => {
            let info = state.sftp.insert(RemoteConn::Ftp(std::sync::Arc::new(conn))).info();
            let _ = state.db.record_connection_event(session, "connected", None).await;
            tracing::info!(ftp = %info.id, host = %session.host, ftps = session.options.ftps, "ftp session opened");
            Ok(info)
        }
        Err(e) => {
            let _ = state.db.record_connection_event(session, "failed", Some(&e.to_string())).await;
            Err(e)
        }
    }
}

/// Opens an S3-compatible connection for a saved S3 session. The access key id
/// is the session username; the secret access key is resolved from the vault (or
/// a one-time prompt) and only held to build the client. Endpoint, region,
/// bucket and path-style come from the session options; no AWS environment
/// variables or profiles are consulted.
async fn open_s3(
    state: &AppState,
    session: &crate::models::Session,
    secret: Option<&OneTimeSecret>,
) -> AppResult<SftpInfo> {
    use std::time::Duration;
    let _ = state.db.record_connection_event(session, "attempt", None).await;
    let result = async {
        let stored = match &session.credential_id {
            Some(cid) => state.db.resolve_secret(cid, state.vault.as_ref()).await?,
            None => None,
        };
        let secret_key = secret.and_then(|s| s.password.clone()).or(stored);
        let access_key = session.username.as_deref().unwrap_or_default();
        if access_key.is_empty() {
            return Err(AppError::Validation("an S3 access key id is required (set it as the username)".into()));
        }
        let secret_key = match secret_key {
            Some(s) => s,
            None => return Err(AppError::AuthRequired(format!("secret access key required for {access_key}"))),
        };
        let timeout = Duration::from_secs(session.options.connect_timeout_secs.unwrap_or(15) as u64);
        S3Conn::open(
            new_id(),
            session.id.clone(),
            session.name.clone(),
            session.options.endpoint.as_deref(),
            session.options.region.as_deref(),
            session.options.bucket.as_deref(),
            session.options.path_style,
            access_key,
            &secret_key,
            timeout,
        )
    }
    .await;
    match result {
        Ok(conn) => {
            let info = state.sftp.insert(RemoteConn::S3(std::sync::Arc::new(conn))).info();
            let _ = state.db.record_connection_event(session, "connected", None).await;
            tracing::info!(s3 = %info.id, "s3 session opened");
            Ok(info)
        }
        Err(e) => {
            let _ = state.db.record_connection_event(session, "failed", Some(&e.to_string())).await;
            Err(e)
        }
    }
}

/// Opens an SFTP browser on the connection of an open SSH terminal: no new
/// login, and closing it leaves the terminal running.
#[tauri::command]
pub async fn sftp_attach_terminal(state: State<'_, AppState>, terminal_id: String) -> AppResult<SftpInfo> {
    let (handle, session_id, title) = state.terminals.ssh_connection(&terminal_id)?;
    let conn = SftpConn::open_shared(new_id(), session_id.unwrap_or_default(), title, handle).await?;
    Ok(state.sftp.insert(RemoteConn::Sftp(std::sync::Arc::new(conn))).info())
}

#[tauri::command]
pub async fn sftp_close(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.transfers.cancel_for(&id);
    if let Some(conn) = state.sftp.remove(&id) {
        let owned = conn.owns_connection();
        let session_id = conn.session_id().to_string();
        conn.close().await;
        if owned {
            if let Ok(s) = state.db.get_session(&session_id).await {
                let _ = state.db.record_connection_event(&s, "disconnected", None).await;
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn sftp_list_open(state: State<'_, AppState>) -> Vec<SftpInfo> {
    state.sftp.list()
}

#[tauri::command]
pub async fn sftp_list(state: State<'_, AppState>, id: String, path: String) -> AppResult<DirListing> {
    state.sftp.get(&id)?.list(&path).await
}

#[tauri::command]
pub async fn sftp_stat(state: State<'_, AppState>, id: String, path: String) -> AppResult<FileEntry> {
    state.sftp.get(&id)?.stat(&path).await
}

#[tauri::command]
pub async fn sftp_mkdir(state: State<'_, AppState>, id: String, dir: String, name: String) -> AppResult<FileEntry> {
    state.sftp.get(&id)?.mkdir(&dir, &name).await
}

#[tauri::command]
pub async fn sftp_create_file(
    state: State<'_, AppState>,
    id: String,
    dir: String,
    name: String,
) -> AppResult<FileEntry> {
    state.sftp.get(&id)?.create_file(&dir, &name).await
}

#[tauri::command]
pub async fn sftp_rename(
    state: State<'_, AppState>,
    id: String,
    path: String,
    new_dir: Option<String>,
    new_name: String,
) -> AppResult<FileEntry> {
    state.sftp.get(&id)?.rename(&path, new_dir.as_deref(), &new_name).await
}

#[tauri::command]
pub async fn sftp_delete(state: State<'_, AppState>, id: String, paths: Vec<String>) -> AppResult<u64> {
    let conn = state.sftp.get(&id)?;
    let mut n = 0;
    for p in &paths {
        n += conn.remove(p).await?;
    }
    Ok(n)
}

#[tauri::command]
pub async fn sftp_copy(state: State<'_, AppState>, id: String, paths: Vec<String>, dest_dir: String) -> AppResult<u64> {
    let conn = state.sftp.get(&id)?;
    for p in &paths {
        conn.copy(p, &dest_dir).await?;
    }
    Ok(paths.len() as u64)
}

#[tauri::command]
pub async fn sftp_chmod(
    state: State<'_, AppState>,
    id: String,
    path: String,
    mode: u32,
    recursive: bool,
) -> AppResult<()> {
    if mode > 0o7777 {
        return Err(AppError::Validation("invalid permission mode".into()));
    }
    state.sftp.get(&id)?.chmod(&path, mode, recursive).await
}

// --------------------------------------------------------------- editor ---

/// A file opened in the editor. `version` (mtime + size) detects remote
/// changes made by someone else before saving.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorFile {
    pub path: String,
    pub name: String,
    pub content: String,
    pub size: u64,
    pub modified: Option<i64>,
    pub readonly: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileVersion {
    pub size: u64,
    pub modified: Option<i64>,
}

/// Copies the downloaded file into the managed edit workspace (owner-only
/// permissions) so a local copy survives a failed upload.
fn stash_copy(edit_dir: &Path, name: &str, data: &[u8]) {
    let dir = edit_dir.join(new_id());
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    if crate::security::validation::validate_file_name(name).is_ok() {
        let _ = std::fs::write(dir.join(name), data);
    }
}

fn decode(data: Vec<u8>) -> AppResult<String> {
    if looks_binary(&data) {
        return Err(AppError::Validation("this looks like a binary file and cannot be edited as text".into()));
    }
    String::from_utf8(data).map_err(|_| AppError::Validation("the file is not valid UTF-8 text".into()))
}

#[tauri::command]
pub async fn editor_open(state: State<'_, AppState>, sftp_id: Option<String>, path: String) -> AppResult<EditorFile> {
    match sftp_id {
        Some(id) => {
            let conn = state.sftp.get(&id)?;
            let (data, entry) = conn.read_text(&path, MAX_EDIT_BYTES).await?;
            stash_copy(&state.paths.edit_dir, &entry.name, &data);
            Ok(EditorFile {
                path,
                name: entry.name,
                content: decode(data)?,
                size: entry.size,
                modified: entry.modified,
                readonly: false,
            })
        }
        None => {
            blocking(move || {
                let p = filesystem::require_absolute(&path)?;
                let entry = filesystem::entry_from_path(&p)?;
                if entry.size > MAX_EDIT_BYTES {
                    return Err(AppError::Validation("file is too large to edit".into()));
                }
                let data = std::fs::read(&p)?;
                Ok(EditorFile {
                    path,
                    name: entry.name,
                    content: decode(data)?,
                    size: entry.size,
                    modified: entry.modified,
                    readonly: entry.readonly,
                })
            })
            .await
        }
    }
}

#[tauri::command]
pub async fn editor_save(
    state: State<'_, AppState>,
    sftp_id: Option<String>,
    path: String,
    content: String,
    expected: Option<FileVersion>,
    force: bool,
) -> AppResult<FileEntry> {
    if content.len() as u64 > MAX_EDIT_BYTES {
        return Err(AppError::Validation("file is too large to save from the editor".into()));
    }
    let expected = expected.map(|v| (v.size, v.modified));
    let changed =
        move |e: &FileEntry| expected.is_some_and(|(size, modified)| e.size != size || e.modified != modified);
    const CONFLICT: &str = "the file was modified on the server since it was opened";
    match sftp_id {
        Some(id) => {
            let conn = state.sftp.get(&id)?;
            if !force {
                if let Ok(current) = conn.stat(&path).await {
                    if changed(&current) {
                        return Err(AppError::Conflict(CONFLICT.into()));
                    }
                }
            }
            stash_copy(&state.paths.edit_dir, &crate::sftp::rname(&path), content.as_bytes());
            conn.write_text(&path, content.as_bytes()).await
        }
        None => {
            blocking(move || {
                let p = filesystem::require_absolute(&path)?;
                if !force {
                    if let Ok(current) = filesystem::entry_from_path(&p) {
                        if changed(&current) {
                            return Err(AppError::Conflict("the file was modified on disk since it was opened".into()));
                        }
                    }
                }
                std::fs::write(&p, content.as_bytes())?;
                filesystem::entry_from_path(&p)
            })
            .await
        }
    }
}

// ------------------------------------------------------------ transfers ---

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferRequest {
    pub sftp_id: String,
    pub direction: Direction,
    pub sources: Vec<String>,
    pub dest_dir: String,
    pub conflict: ConflictPolicy,
    /// Verify each file's SHA-256 after transfer (SFTP only; off by default).
    #[serde(default)]
    pub verify: bool,
}

/// Returns the names that already exist at the destination, so the user
/// can choose a policy before anything is written.
#[tauri::command]
pub async fn transfer_check_conflicts(
    state: State<'_, AppState>,
    sftp_id: String,
    direction: Direction,
    sources: Vec<String>,
    dest_dir: String,
) -> AppResult<Vec<String>> {
    let conn = state.sftp.get(&sftp_id)?;
    let mut out = Vec::new();
    for s in sources {
        let name = match direction {
            Direction::Upload => {
                Path::new(&s).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
            }
            Direction::Download => crate::sftp::rname(&s),
        };
        let exists = match direction {
            Direction::Upload => conn.exists(&crate::sftp::rjoin(&dest_dir, &name)?).await,
            Direction::Download => {
                filesystem::child(&filesystem::require_absolute(&dest_dir)?, &name)?.symlink_metadata().is_ok()
            }
        };
        if exists {
            out.push(name);
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn transfer_start(state: State<'_, AppState>, request: TransferRequest) -> AppResult<Vec<String>> {
    let conn = state.sftp.get(&request.sftp_id)?;
    // Point the S3 multipart resume store at the app data dir (idempotent). Done
    // through the command layer, which holds the data dir, so the transfer layer
    // never reaches into app setup.
    state.transfers.set_resume_dir(state.paths.data_dir.join("transfer").join("s3-resume"));
    state.transfers.enqueue(
        conn,
        request.direction,
        request.sources,
        request.dest_dir,
        request.conflict,
        request.verify,
    )
}

/// Default mtime tolerance for sync comparisons (seconds): covers FAT's 2 s
/// resolution and small clock skew between the two machines.
const SYNC_MTIME_TOLERANCE_SECS: i64 = 2;

/// Computes a one-way sync plan (no files changed), for the confirm dialog.
#[tauri::command]
pub async fn sftp_sync_plan(
    state: State<'_, AppState>,
    sftp_id: String,
    direction: Direction,
    local_dir: String,
    remote_dir: String,
) -> AppResult<crate::transfer::SyncSummary> {
    let conn = state.sftp.get(&sftp_id)?;
    state.transfers.sync_plan(conn, direction, local_dir, remote_dir, SYNC_MTIME_TOLERANCE_SECS).await
}

/// Runs a one-way sync through the transfer queue. `delete_extraneous` (opt-in)
/// removes destination files missing from the source.
#[tauri::command]
pub async fn sftp_sync_run(
    state: State<'_, AppState>,
    sftp_id: String,
    direction: Direction,
    local_dir: String,
    remote_dir: String,
    delete_extraneous: bool,
) -> AppResult<crate::transfer::SyncRunResult> {
    let conn = state.sftp.get(&sftp_id)?;
    state.transfers.sync_run(conn, direction, local_dir, remote_dir, delete_extraneous, SYNC_MTIME_TOLERANCE_SECS).await
}

/// Computes a two-way (bidirectional) sync plan (no files changed), for the
/// confirm dialog and conflict review.
#[tauri::command]
pub async fn sftp_sync_plan_bidi(
    state: State<'_, AppState>,
    sftp_id: String,
    local_dir: String,
    remote_dir: String,
) -> AppResult<crate::transfer::BidiSummary> {
    let conn = state.sftp.get(&sftp_id)?;
    state.transfers.sync_plan_bidi(conn, local_dir, remote_dir, SYNC_MTIME_TOLERANCE_SECS).await
}

/// Runs a two-way sync through the transfer queue, applying per-path conflict
/// resolutions (rel → keep local/remote/both/skip). Never deletes.
#[tauri::command]
pub async fn sftp_sync_run_bidi(
    state: State<'_, AppState>,
    sftp_id: String,
    local_dir: String,
    remote_dir: String,
    resolutions: std::collections::HashMap<String, crate::transfer::ConflictResolution>,
) -> AppResult<crate::transfer::BidiRunResult> {
    let conn = state.sftp.get(&sftp_id)?;
    state.transfers.sync_run_bidi(conn, local_dir, remote_dir, resolutions, SYNC_MTIME_TOLERANCE_SECS).await
}

#[tauri::command]
pub fn transfers_subscribe(state: State<'_, AppState>, on_event: Channel<TransferInfo>) -> Vec<TransferInfo> {
    // Configure the S3 resume store (and prune stale records) at subscribe time,
    // so cross-restart resume is ready before the first upload. Idempotent.
    state.transfers.set_resume_dir(state.paths.data_dir.join("transfer").join("s3-resume"));
    state.transfers.subscribe(on_event);
    state.transfers.list()
}

#[tauri::command]
pub fn transfer_pause(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.transfers.pause(&id)
}

#[tauri::command]
pub fn transfer_resume(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.transfers.resume(&id)
}

#[tauri::command]
pub fn transfer_cancel(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.transfers.cancel(&id)
}

#[tauri::command]
pub fn transfer_retry(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.transfers.retry(&id)
}

#[tauri::command]
pub fn transfers_clear_finished(state: State<'_, AppState>) {
    state.transfers.clear_finished()
}

#[tauri::command]
pub async fn list_transfer_history(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> AppResult<Vec<crate::models::TransferRecord>> {
    state.db.list_transfer_history(limit.unwrap_or(500)).await
}

#[tauri::command]
pub async fn clear_transfer_history(state: State<'_, AppState>) -> AppResult<u64> {
    state.db.clear_transfer_history().await
}

// ------------------------------------------------- files dropped from the OS ---
//
// Files dragged from Explorer / Finder into the webview arrive as browser
// `File` objects without a path. The UI streams their bytes here into a
// private staging folder, then starts a normal upload from it (progress,
// conflicts, pause/resume). The staging folder is removed afterwards and at
// every start.

fn stage_dir(state: &AppState, stage: &str) -> AppResult<std::path::PathBuf> {
    if stage.len() != 36 || !stage.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        return Err(AppError::Validation("invalid drop id".into()));
    }
    Ok(state.paths.drop_dir.join(stage))
}

fn stage_rel(rel: &str) -> AppResult<String> {
    if rel.is_empty() || rel.len() > 4096 || rel.chars().any(|c| c.is_control()) {
        return Err(AppError::Validation("invalid dropped file name".into()));
    }
    for part in rel.split(['/', '\\']) {
        if part.is_empty() || part == "." || part == ".." || part.contains(':') {
            return Err(AppError::Validation(format!("unsafe dropped path '{rel}'")));
        }
    }
    Ok(rel.replace('\\', "/"))
}

/// Copies remote files to a private staging folder before a drag out.
#[tauri::command]
pub async fn drag_out_stage(state: State<'_, AppState>, sftp_id: String, paths: Vec<String>) -> AppResult<String> {
    let conn = state.sftp.get(&sftp_id)?;
    let RemoteConn::Sftp(sftp) = &*conn else {
        return Err(AppError::Validation(
            "dragging files out is only supported over SFTP — use Download instead".into(),
        ));
    };
    let id = new_id();
    crate::dragout::stage(sftp.as_ref(), &state.paths.drag_dir, &id, &paths).await?;
    Ok(id)
}

/// Starts the OS drag of a staged set (blocks the UI thread's drag loop, as
/// every native drag does). Returns whether something accepted the drop.
#[tauri::command]
pub async fn drag_out_start(app: tauri::AppHandle, state: State<'_, AppState>, id: String) -> AppResult<bool> {
    let root = state.paths.drag_dir.clone();
    let files = crate::dragout::staged_files(&root, &id)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(crate::dragout::os_drag(&files));
    })
    .map_err(|e| AppError::Other(e.to_string()))?;
    let result = rx.await.map_err(|_| AppError::Other("the drag was interrupted".into()))?;
    // The receiving app may still be copying: keep the files a little while.
    let dir = crate::dragout::stage_path(&root, &id)?;
    let delay = if matches!(result, Ok(true)) { 600 } else { 0 };
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(delay)).await;
        let _ = tokio::fs::remove_dir_all(dir).await;
    });
    result
}

#[tauri::command]
pub fn drag_out_discard(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let dir = crate::dragout::stage_path(&state.paths.drag_dir, &id)?;
    let _ = std::fs::remove_dir_all(dir);
    Ok(())
}

#[tauri::command]
pub fn drop_stage_begin(state: State<'_, AppState>) -> AppResult<String> {
    let id = new_id();
    std::fs::create_dir_all(stage_dir(&state, &id)?)?;
    Ok(id)
}

/// Appends a chunk to a staged file. Raw body; headers: `x-stage`,
/// `x-path` (URI-encoded relative path), `x-first` ("1" truncates).
#[tauri::command]
pub fn drop_stage_write(state: State<'_, AppState>, request: tauri::ipc::Request<'_>) -> AppResult<()> {
    use std::io::Write;
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let dir = stage_dir(&state, &header("x-stage"))?;
    if !dir.is_dir() {
        return Err(AppError::NotFound("drop staging folder".into()));
    }
    let rel = percent_decode(&header("x-path"))?;
    let path = crate::security::validation::safe_join(&dir, &stage_rel(&rel)?)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::Validation("expected raw bytes".into()));
    };
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .append(header("x-first") != "1")
        .truncate(header("x-first") == "1")
        .open(&path)?;
    f.write_all(bytes)?;
    Ok(())
}

/// Creates an (empty) folder inside the staging area.
#[tauri::command]
pub fn drop_stage_mkdir(state: State<'_, AppState>, stage: String, rel: String) -> AppResult<()> {
    let dir = stage_dir(&state, &stage)?;
    std::fs::create_dir_all(crate::security::validation::safe_join(&dir, &stage_rel(&rel)?)?)?;
    Ok(())
}

/// Top-level staged entries, as local paths for `transfer_start`.
#[tauri::command]
pub fn drop_stage_entries(state: State<'_, AppState>, stage: String) -> AppResult<Vec<String>> {
    let dir = stage_dir(&state, &stage)?;
    let mut out: Vec<String> =
        std::fs::read_dir(&dir)?.flatten().map(|e| e.path().to_string_lossy().into_owned()).collect();
    out.sort();
    Ok(out)
}

#[tauri::command]
pub fn drop_stage_remove(state: State<'_, AppState>, stage: String) -> AppResult<()> {
    let dir = stage_dir(&state, &stage)?;
    let _ = std::fs::remove_dir_all(dir);
    Ok(())
}

fn percent_decode(s: &str) -> AppResult<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3])
                .map_err(|_| AppError::Validation("bad path encoding".into()))?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| AppError::Validation("bad path encoding".into()))?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| AppError::Validation("bad path encoding".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dropped_paths_are_confined() {
        assert_eq!(stage_rel("dir/a.txt").unwrap(), "dir/a.txt");
        assert_eq!(stage_rel("dir\\a.txt").unwrap(), "dir/a.txt");
        for bad in ["", "../x", "a/../../x", "/etc/passwd", "C:\\x", "a//b", "a\nb"] {
            assert!(stage_rel(bad).is_err(), "{bad:?}");
        }
        assert_eq!(percent_decode("caf%C3%A9%20menu.txt").unwrap(), "café menu.txt");
        assert!(percent_decode("%zz").is_err());
    }

    #[tokio::test]
    async fn write_text_file_writes_utf8_and_overwrites() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("scrollback.txt");
        let p = path.to_string_lossy().into_owned();

        write_text_file(p.clone(), "café ☕\nline two".into()).await.unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "café ☕\nline two");

        // A second write replaces the contents rather than appending.
        write_text_file(p, "fresh".into()).await.unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "fresh");
    }

    #[tokio::test]
    async fn write_text_file_rejects_relative_paths() {
        assert!(write_text_file("relative/path.txt".into(), "x".into()).await.is_err());
    }
}
