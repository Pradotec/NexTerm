//! Crash reports and frontend error logging.
//!
//! A panic writes `crash-<time>.txt` in the log folder: version, OS, thread,
//! source location, the panic message (truncated) and a backtrace. NexTerm
//! never formats secrets into panic messages, and reports stay on this
//! computer — nothing is uploaded. At the next start the UI offers to show
//! the report; dismissed reports are renamed `.seen` and the newest
//! [`KEEP`] are kept.

use std::path::{Path, PathBuf};

use serde::Serialize;

pub const KEEP: usize = 10;
const MAX_MESSAGE: usize = 2048;

/// How many daily runtime-log files to keep (`nexterm.log.YYYY-MM-DD`).
pub const LOG_KEEP_DAYS: usize = 7;
/// File-name prefix of the daily rolling runtime log.
pub const LOG_PREFIX: &str = "nexterm.log";

/// Initialises the global tracing subscriber with two layers: stdout (for dev)
/// and a NON-BLOCKING, DAILY-ROLLING file in `log_dir` named
/// `nexterm.log.YYYY-MM-DD` (ANSI disabled). Runs once, from `setup()`, after
/// the log dir is known — `try_init` makes a second call a harmless no-op.
///
/// `tracing_appender::non_blocking` returns a `WorkerGuard` that MUST stay alive
/// for the whole process or buffered lines are dropped on exit. There is exactly
/// one subscriber for the app's lifetime, so the guard is intentionally leaked
/// (`Box::leak`): it lives until the process ends, which is precisely its needed
/// lifetime, and nothing that could be reused is kept from being freed.
pub fn init_tracing(log_dir: &Path) {
    use tracing_subscriber::layer::SubscriberExt;
    use tracing_subscriber::util::SubscriberInitExt;
    use tracing_subscriber::{fmt, EnvFilter, Registry};

    let _ = std::fs::create_dir_all(log_dir);
    let filter = EnvFilter::try_from_env("NEXTERM_LOG").unwrap_or_else(|_| EnvFilter::new("info,russh=warn,sqlx=warn"));
    let appender = tracing_appender::rolling::daily(log_dir, LOG_PREFIX);
    let (writer, guard) = tracing_appender::non_blocking(appender);
    // Keep the worker guard alive for the whole process (see the doc comment).
    Box::leak(Box::new(guard));
    let stdout_layer = fmt::layer().with_target(false);
    let file_layer = fmt::layer().with_ansi(false).with_target(false).with_writer(writer);
    let _ = Registry::default().with(filter).with(stdout_layer).with(file_layer).try_init();
}

/// Among the daily log files in `files` (named `nexterm.log.YYYY-MM-DD`),
/// returns the ones to delete so that only the newest `keep` remain. The date
/// suffix sorts lexicographically in chronological order, so the oldest files
/// come first. Non-log files are ignored. Input need not be sorted.
pub fn stale_log_files(files: &[PathBuf], keep: usize) -> Vec<PathBuf> {
    let mut logs: Vec<PathBuf> = files
        .iter()
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with(LOG_PREFIX) && n.len() > LOG_PREFIX.len())
        })
        .cloned()
        .collect();
    logs.sort_by(|a, b| a.file_name().cmp(&b.file_name()));
    if logs.len() <= keep {
        return Vec::new();
    }
    let cut = logs.len() - keep;
    logs.truncate(cut);
    logs
}

/// Deletes all but the newest `keep` daily runtime-log files in `dir`. Best
/// effort: a read or delete error is ignored so startup never fails over logs.
pub fn prune_logs(dir: &Path, keep: usize) {
    let files: Vec<PathBuf> = match std::fs::read_dir(dir) {
        Ok(rd) => rd.flatten().map(|e| e.path()).collect(),
        Err(_) => return,
    };
    for p in stale_log_files(&files, keep) {
        let _ = std::fs::remove_file(p);
    }
}

/// The most recent crash report file (pending `.txt` or acknowledged `.seen`)
/// in `dir`, if any. Used by the diagnostics bundle. Crash file names sort
/// chronologically, so the last entry is the newest.
pub fn newest_crash_report(dir: &Path) -> Option<PathBuf> {
    let mut all = reports(dir, ".txt");
    all.extend(reports(dir, ".seen"));
    all.sort();
    all.pop()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashReport {
    pub path: String,
    pub created_at: Option<String>,
    pub summary: String,
}

fn truncate(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut end = max;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}… (truncated)", &s[..end])
}

pub fn render_report(version: &str, thread: &str, location: &str, message: &str, backtrace: &str) -> String {
    format!(
        "NexTerm crash report\nversion: {version}\nos: {} {}\ntime: {}\nthread: {thread}\nlocation: {location}\nmessage: {}\n\nbacktrace:\n{backtrace}\n",
        std::env::consts::OS,
        std::env::consts::ARCH,
        chrono::Local::now().to_rfc3339(),
        truncate(message, MAX_MESSAGE),
    )
}

/// Installs the panic hook. The previous hook still runs (stderr output).
pub fn install_crash_handler(dir: PathBuf, version: String) {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let message = info
            .payload()
            .downcast_ref::<&str>()
            .map(|s| s.to_string())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "non-text panic payload".into());
        let location = info.location().map(|l| format!("{}:{}", l.file(), l.line())).unwrap_or_default();
        let thread = std::thread::current().name().unwrap_or("unnamed").to_string();
        let backtrace = std::backtrace::Backtrace::force_capture().to_string();
        let report = render_report(&version, &thread, &location, &message, &backtrace);
        let _ = std::fs::create_dir_all(&dir);
        let name = format!("crash-{}.txt", chrono::Local::now().format("%Y%m%d-%H%M%S-%3f"));
        let _ = std::fs::write(dir.join(name), report);
        previous(info);
    }));
}

fn reports(dir: &Path, ext: &str) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .map(|e| e.path())
                .filter(|p| {
                    p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("crash-") && n.ends_with(ext))
                })
                .collect()
        })
        .unwrap_or_default();
    v.sort();
    v
}

/// Reports not yet acknowledged by the user, newest first.
pub fn pending_reports(dir: &Path) -> Vec<CrashReport> {
    let mut out: Vec<CrashReport> = reports(dir, ".txt")
        .into_iter()
        .map(|p| {
            let text = std::fs::read_to_string(&p).unwrap_or_default();
            let line = |k: &str| text.lines().find_map(|l| l.strip_prefix(k)).unwrap_or("").to_string();
            CrashReport {
                path: p.to_string_lossy().into(),
                created_at: Some(line("time: ")).filter(|s| !s.is_empty()),
                summary: truncate(&format!("{} ({})", line("message: "), line("location: ")), 300),
            }
        })
        .collect();
    out.reverse();
    out
}

/// Marks every pending report as seen and prunes old ones.
pub fn dismiss_reports(dir: &Path) -> usize {
    let pending = reports(dir, ".txt");
    for p in &pending {
        let _ = std::fs::rename(p, p.with_extension("seen"));
    }
    let mut seen = reports(dir, ".seen");
    while seen.len() > KEEP {
        let _ = std::fs::remove_file(seen.remove(0));
    }
    pending.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn report_lifecycle() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..12 {
            std::fs::write(dir.path().join(format!("crash-2026010{}-0000{i:02}.seen", i % 9)), "old").unwrap();
        }
        let long = "x".repeat(5000);
        std::fs::write(
            dir.path().join("crash-20261210-101010-000.txt"),
            render_report("1.0.0", "main", "src/a.rs:3", &long, "bt"),
        )
        .unwrap();
        let p = pending_reports(dir.path());
        assert_eq!(p.len(), 1);
        assert!(p[0].summary.contains("src/a.rs:3") || p[0].summary.ends_with("(truncated)"));
        let text = std::fs::read_to_string(&p[0].path).unwrap();
        assert!(text.contains("(truncated)") && text.len() < 4000);
        assert_eq!(dismiss_reports(dir.path()), 1);
        assert!(pending_reports(dir.path()).is_empty());
        assert_eq!(reports(dir.path(), ".seen").len(), KEEP);
    }

    #[test]
    fn truncates_on_char_boundary() {
        assert_eq!(truncate("héllo", 2), "h… (truncated)");
        assert_eq!(truncate("ok", 10), "ok");
    }

    #[test]
    fn stale_log_files_keeps_newest_n() {
        let dir = Path::new("/logs");
        let mut files: Vec<PathBuf> = (20..=28).map(|d| dir.join(format!("nexterm.log.2026-12-{d}"))).collect();
        // Unsorted input and unrelated files must not confuse the selector.
        files.reverse();
        files.push(dir.join("crash-20261201-000000-000.txt"));
        files.push(dir.join("nexterm.log")); // bare prefix, no date suffix: ignored
        let stale = stale_log_files(&files, LOG_KEEP_DAYS);
        // 9 daily files, keep 7 → the two oldest (20th, 21st) are removed.
        assert_eq!(stale.len(), 2);
        assert_eq!(stale[0], dir.join("nexterm.log.2026-12-20"));
        assert_eq!(stale[1], dir.join("nexterm.log.2026-12-21"));
        // Fewer than the cap → nothing to delete.
        assert!(stale_log_files(&files[..3], LOG_KEEP_DAYS).is_empty());
    }

    #[test]
    fn prune_logs_deletes_old_daily_files() {
        let dir = tempfile::tempdir().unwrap();
        for d in 20..=28 {
            std::fs::write(dir.path().join(format!("nexterm.log.2026-12-{d}")), "x").unwrap();
        }
        std::fs::write(dir.path().join("crash-20261201-000000-000.txt"), "keep me").unwrap();
        prune_logs(dir.path(), LOG_KEEP_DAYS);
        let remaining: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.starts_with(LOG_PREFIX))
            .collect();
        assert_eq!(remaining.len(), LOG_KEEP_DAYS);
        assert!(!remaining.contains(&"nexterm.log.2026-12-20".to_string()));
        assert!(remaining.contains(&"nexterm.log.2026-12-28".to_string()));
        // The crash report is untouched.
        assert!(dir.path().join("crash-20261201-000000-000.txt").exists());
    }
}
