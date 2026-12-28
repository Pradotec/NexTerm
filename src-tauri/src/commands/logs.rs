//! Commands for the terminal session log files written under `{data_dir}/logs`.

use serde::Serialize;
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// Reveals a folder in the OS file manager, creating it first if missing.
fn open_folder(path: &std::path::Path) -> AppResult<()> {
    std::fs::create_dir_all(path)?;
    let (program, args): (&str, Vec<&str>) = if cfg!(windows) {
        ("explorer", vec![])
    } else if cfg!(target_os = "macos") {
        ("open", vec![])
    } else {
        ("xdg-open", vec![])
    };
    std::process::Command::new(program)
        .args(args)
        .arg(path)
        .spawn()
        .map_err(|e| AppError::Other(format!("could not open the file manager: {e}")))?;
    Ok(())
}

/// Opens the session-logs folder (`{data_dir}/logs`) in the OS file manager.
#[tauri::command]
pub fn open_logs_folder(state: State<'_, AppState>) -> AppResult<()> {
    open_folder(&state.paths.data_dir.join("logs"))
}

/// One recorded session log file.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionLogFile {
    pub name: String,
    pub path: String,
    pub bytes: u64,
    /// RFC3339 modification time, when available.
    pub modified: Option<String>,
}

/// Lists the `.log` files in `{data_dir}/logs`, newest first.
#[tauri::command]
pub fn list_session_logs(state: State<'_, AppState>) -> AppResult<Vec<SessionLogFile>> {
    let dir = state.paths.data_dir.join("logs");
    let mut out = Vec::new();
    let entries = match std::fs::read_dir(&dir) {
        Ok(e) => e,
        // No folder yet means no logs.
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(out),
        Err(e) => return Err(e.into()),
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("log") {
            continue;
        }
        let meta = match entry.metadata() {
            Ok(m) if m.is_file() => m,
            _ => continue,
        };
        let modified = meta.modified().ok().map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339());
        out.push(SessionLogFile {
            name: entry.file_name().to_string_lossy().into_owned(),
            path: path.to_string_lossy().into_owned(),
            bytes: meta.len(),
            modified,
        });
    }
    // Newest first (by modification time, falling back to name).
    out.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| b.name.cmp(&a.name)));
    Ok(out)
}
