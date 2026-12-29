//! Commands for the terminal session log files written under `{data_dir}/logs`
//! and for the app's own runtime logs / diagnostics (the app log dir).

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::logging;
use crate::state::AppState;

/// Default tail returned by `read_app_log` when the caller gives no size.
const DEFAULT_TAIL: u64 = 256 * 1024;
/// Hard cap on the tail `read_app_log` ever returns.
const MAX_TAIL: u64 = 2 * 1024 * 1024;
/// Tail of the newest log / crash report embedded in the diagnostics bundle.
const DIAG_TAIL: usize = 64 * 1024;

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

// --------------------------------------------------- app runtime logs -------
//
// The app's own `tracing` output is written to a daily-rolling file in the APP
// log dir (`app_log_dir`), which may differ from the session-recordings dir
// above. These commands reveal that folder, show the tail of the newest log,
// and assemble a copy-paste diagnostics bundle for a bug report.

/// Opens the APP log dir (runtime logs + crash reports) in the OS file manager.
#[tauri::command]
pub fn open_app_logs_folder(state: State<'_, AppState>) -> AppResult<()> {
    open_folder(&state.paths.log_dir)
}

/// The newest `nexterm.log*` file in `dir`, if any. File names carry a
/// `YYYY-MM-DD` suffix that sorts chronologically, so the last one is newest.
fn newest_app_log(dir: &Path) -> Option<PathBuf> {
    let mut logs: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(logging::LOG_PREFIX)))
        .collect();
    logs.sort_by(|a, b| a.file_name().cmp(&b.file_name()));
    logs.pop()
}

/// Reads the last `max` bytes of `path` (lossy UTF-8), without loading more than
/// needed. Returns an empty string when the file is missing.
fn read_tail(path: &Path, max: usize) -> std::io::Result<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(String::new()),
        Err(e) => return Err(e),
    };
    let len = f.metadata()?.len();
    let start = len.saturating_sub(max as u64);
    f.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::with_capacity((len - start) as usize);
    f.take(max as u64).read_to_end(&mut buf)?;
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

/// Tail of the newest app log file (name + content).
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppLogTail {
    /// The log file name, or `None` when no log file exists yet.
    pub name: Option<String>,
    /// The last `max_bytes` of the file as (lossy) UTF-8; empty when none.
    pub content: String,
}

/// Returns the TAIL of the newest `nexterm.log*` file in the app log dir.
/// Default ~256 KB, hard-capped at ~2 MB. Only files inside the app log dir are
/// ever read.
#[tauri::command]
pub fn read_app_log(state: State<'_, AppState>, max_bytes: Option<u64>) -> AppResult<AppLogTail> {
    let max = max_bytes.unwrap_or(DEFAULT_TAIL).min(MAX_TAIL) as usize;
    let dir = &state.paths.log_dir;
    let Some(path) = newest_app_log(dir) else {
        return Ok(AppLogTail::default());
    };
    let content = read_tail(&path, max).map_err(AppError::from)?;
    Ok(AppLogTail { name: path.file_name().map(|n| n.to_string_lossy().into_owned()), content })
}

/// Assembles a ready-to-paste diagnostics bundle for a bug report: app name and
/// version, OS/arch, the app log dir path, the vault backend, and the tail of
/// the newest log file plus the newest crash report (if any). Everything stays
/// on this computer — nothing is uploaded. No secrets are included: paths,
/// backend name and the log tail only (which never contains passwords).
#[tauri::command]
pub fn copy_diagnostics(state: State<'_, AppState>, app: tauri::AppHandle) -> AppResult<String> {
    let pkg = app.package_info();
    let dir = &state.paths.log_dir;
    let mut out = String::new();
    out.push_str(&format!("{} diagnostics\n", pkg.name));
    out.push_str(&format!("version: {}\n", pkg.version));
    out.push_str(&format!("os: {} {}\n", std::env::consts::OS, std::env::consts::ARCH));
    out.push_str(&format!("app log dir: {}\n", dir.display()));
    out.push_str(&format!("database: {}\n", state.paths.database.display()));
    out.push_str(&format!("vault: {}\n", state.vault.backend_name()));

    match newest_app_log(dir) {
        Some(p) => {
            let tail = read_tail(&p, DIAG_TAIL).unwrap_or_default();
            out.push_str(&format!(
                "\n--- {} (last {} KiB) ---\n",
                p.file_name().unwrap_or_default().to_string_lossy(),
                DIAG_TAIL / 1024
            ));
            out.push_str(if tail.is_empty() { "(empty)\n" } else { &tail });
            if !out.ends_with('\n') {
                out.push('\n');
            }
        }
        None => out.push_str("\n--- log ---\n(no log file yet)\n"),
    }

    if let Some(crash) = logging::newest_crash_report(dir) {
        let tail = read_tail(&crash, DIAG_TAIL).unwrap_or_default();
        out.push_str(&format!("\n--- {} ---\n", crash.file_name().unwrap_or_default().to_string_lossy()));
        out.push_str(&tail);
        if !out.ends_with('\n') {
            out.push('\n');
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_tail_returns_capped_end_of_file() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("nexterm.log.2026-12-29");
        std::fs::write(&p, b"0123456789abcdef").unwrap();
        // Capped: last 6 bytes only.
        assert_eq!(read_tail(&p, 6).unwrap(), "abcdef");
        // Larger than the file: whole content.
        assert_eq!(read_tail(&p, 100).unwrap(), "0123456789abcdef");
        // Missing file: empty, not an error.
        assert_eq!(read_tail(&dir.path().join("none"), 10).unwrap(), "");
    }

    #[test]
    fn newest_app_log_picks_latest_by_date() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["nexterm.log.2026-12-27", "nexterm.log.2026-12-29", "nexterm.log.2026-12-28", "crash-x.txt"] {
            std::fs::write(dir.path().join(name), "x").unwrap();
        }
        let newest = newest_app_log(dir.path()).unwrap();
        assert_eq!(newest.file_name().unwrap().to_str().unwrap(), "nexterm.log.2026-12-29");
        // Empty dir → None.
        let empty = tempfile::tempdir().unwrap();
        assert!(newest_app_log(empty.path()).is_none());
    }
}
