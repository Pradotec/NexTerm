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
}
