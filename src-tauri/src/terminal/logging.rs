//! Terminal session logging to file.
//!
//! When enabled for a session, every chunk of decoded terminal output is teed
//! into a log file under `{data_dir}/logs`, alongside being sent to the
//! frontend (see `commands::terminal::make_sink`). Two modes are offered:
//!
//! * **Raw** — bytes are written exactly as the terminal received them, ANSI
//!   escape sequences included (faithful replay, e.g. with `cat`/`less -R`).
//! * **Clean** — escape sequences are stripped so the file holds readable
//!   plain text (see [`strip_ansi`]).
//!
//! Only the session's own output is logged. Interactive input (including typed
//! passwords) never flows through the output sink, so it is never recorded.

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::error::{AppError, AppResult};

/// How a session's output is logged to disk.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoggingMode {
    /// No logging.
    Off,
    /// Write output verbatim, ANSI escape sequences included.
    Raw,
    /// Strip ANSI escape sequences before writing.
    Clean,
}

impl LoggingMode {
    /// Parses a stored string ("off" | "raw" | "clean"), case-insensitively.
    /// Any unrecognized value returns `None` so callers can fall back.
    pub fn parse(s: &str) -> Option<LoggingMode> {
        match s.trim().to_ascii_lowercase().as_str() {
            "off" => Some(LoggingMode::Off),
            "raw" => Some(LoggingMode::Raw),
            "clean" => Some(LoggingMode::Clean),
            _ => None,
        }
    }
}

/// Resolves the effective logging mode for a session: a recognized per-session
/// override wins, otherwise the recognized global default, otherwise `Off`.
///
/// A per-session value of `"off"` therefore disables logging even when the
/// global default is `Raw`/`Clean`; an unrecognized per-session value is
/// ignored and falls through to the global default.
pub fn resolve_logging_mode(session_override: Option<&str>, global_default: Option<&str>) -> LoggingMode {
    session_override
        .and_then(LoggingMode::parse)
        .or_else(|| global_default.and_then(LoggingMode::parse))
        .unwrap_or(LoggingMode::Off)
}

/// Reduces a session name to a filesystem-safe slug (mirrors the mount naming
/// rules): ASCII alphanumerics, `-` and `_` are kept, every run of anything
/// else collapses to a single `-`, and the result is trimmed and capped.
fn sanitize_name(name: &str) -> String {
    let mut out: String =
        name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' }).collect();
    while out.contains("--") {
        out = out.replace("--", "-");
    }
    let out = out.trim_matches('-').to_string();
    if out.is_empty() {
        "session".into()
    } else {
        out.chars().take(64).collect()
    }
}

/// Builds the log file name `{sanitized-name}-{timestamp}.log`. The timestamp is
/// passed in (formatted `YYYYMMDD-HHMMSS`) so the function stays pure and testable.
fn log_file_name(session_name: &str, timestamp: &str) -> String {
    format!("{}-{}.log", sanitize_name(session_name), timestamp)
}

/// An open session log file. Writes are appended and flushed immediately; the
/// file is closed when the logger is dropped (on session end / sink teardown).
pub struct SessionLogger {
    file: Mutex<File>,
    mode: LoggingMode,
    path: PathBuf,
}

impl SessionLogger {
    /// Opens a log file for `session_name` in `logs_dir`, creating the directory
    /// (0700 on unix) and the file (0600 on unix). `mode` must be `Raw` or
    /// `Clean`; `Off` is rejected so callers never create an empty file.
    pub fn create(logs_dir: &Path, session_name: &str, mode: LoggingMode) -> AppResult<SessionLogger> {
        let ts = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
        Self::create_at(logs_dir, session_name, mode, &ts)
    }

    /// Like [`create`](Self::create) but with an explicit timestamp (for tests).
    pub fn create_at(
        logs_dir: &Path,
        session_name: &str,
        mode: LoggingMode,
        timestamp: &str,
    ) -> AppResult<SessionLogger> {
        if mode == LoggingMode::Off {
            return Err(AppError::Validation("session logging is off".into()));
        }
        std::fs::create_dir_all(logs_dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(logs_dir, std::fs::Permissions::from_mode(0o700));
        }
        let path = logs_dir.join(log_file_name(session_name, timestamp));
        let mut opts = OpenOptions::new();
        opts.create(true).append(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let file = opts.open(&path)?;
        Ok(SessionLogger { file: Mutex::new(file), mode, path })
    }

    /// The path of the log file on disk.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Appends a chunk of terminal output, transformed per the logging mode, and
    /// flushes. Errors are swallowed after a single warning so a failing disk
    /// never disrupts the live session.
    pub fn write(&self, data: &str) {
        let bytes = match self.mode {
            LoggingMode::Clean => strip_ansi(data).into_bytes(),
            // Raw (and, defensively, Off — never constructed with Off).
            _ => data.as_bytes().to_vec(),
        };
        if bytes.is_empty() {
            return;
        }
        let mut file = match self.file.lock() {
            Ok(f) => f,
            Err(e) => e.into_inner(),
        };
        if let Err(e) = file.write_all(&bytes).and_then(|_| file.flush()) {
            tracing::warn!(path = %self.path.display(), error = %e, "failed writing session log");
        }
    }
}

/// Removes ANSI/VT escape sequences from `input`, keeping the printable text,
/// newlines and tabs. Handles:
///
/// * CSI sequences `ESC [ ... <final>` (SGR colours, cursor moves, erases …),
/// * OSC sequences `ESC ] ... (BEL | ESC \\)` (window title, hyperlinks …),
/// * other two-byte escapes `ESC <byte>` (e.g. `ESC(B`, keypad modes),
/// * a lone/truncated `ESC` at end of input (dropped safely),
/// * the single-byte C1-style `\x9b` CSI and `\x9d` OSC introducers,
/// * stray control bytes other than `\n`, `\r` and `\t`.
///
/// It is intentionally forgiving of partial sequences so chunked output never
/// produces garbage: an unterminated OSC/CSI simply consumes to end of input.
pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        match b {
            0x1b => {
                // ESC — look at the following byte to classify the sequence.
                match bytes.get(i + 1) {
                    Some(b'[') => i = skip_csi(bytes, i + 2),
                    Some(b']') => i = skip_osc(bytes, i + 2),
                    // ESC P (DCS), ESC X (SOS), ESC ^ (PM), ESC _ (APC): string
                    // sequences terminated by ST (ESC \ or BEL).
                    Some(b'P') | Some(b'X') | Some(b'^') | Some(b'_') => i = skip_osc(bytes, i + 2),
                    // Any other two-byte escape (charset selection, etc.).
                    Some(_) => i += 2,
                    // Lone trailing ESC: drop it.
                    None => i += 1,
                }
            }
            // C1 CSI / OSC introducers (rare, but seen in some streams).
            0x9b => i = skip_csi(bytes, i + 1),
            0x9d => i = skip_osc(bytes, i + 1),
            // Keep ordinary text and the whitespace that structures a log.
            b'\n' | b'\r' | b'\t' => {
                out.push(b as char);
                i += 1;
            }
            // Drop other C0 control bytes (BEL, backspace handling is left to
            // the viewer; here we just avoid writing raw control characters).
            0x00..=0x08 | 0x0b..=0x1f | 0x7f => i += 1,
            // UTF-8 continuation / multibyte: copy the whole code point so we
            // never split it. Find the next boundary.
            _ => {
                let start = i;
                i += 1;
                while i < bytes.len() && (bytes[i] & 0xc0) == 0x80 {
                    i += 1;
                }
                out.push_str(&input[start..i]);
            }
        }
    }
    out
}

/// Advances past a CSI sequence body, which runs until a final byte in the
/// range 0x40..=0x7e. Starts just after the `[`. Returns the index past the
/// final byte (or end of input for a truncated sequence).
fn skip_csi(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() {
        let b = bytes[i];
        i += 1;
        if (0x40..=0x7e).contains(&b) {
            break;
        }
    }
    i
}

/// Advances past an OSC/string sequence, terminated by BEL (0x07) or ST
/// (ESC `\`). Starts just after the introducer. Returns the index past the
/// terminator (or end of input for a truncated sequence).
fn skip_osc(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() {
        match bytes[i] {
            0x07 => return i + 1,
            0x1b if bytes.get(i + 1) == Some(&b'\\') => return i + 2,
            // Bare ST byte (0x9c).
            0x9c => return i + 1,
            _ => i += 1,
        }
    }
    i
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mode_parse() {
        assert_eq!(LoggingMode::parse("off"), Some(LoggingMode::Off));
        assert_eq!(LoggingMode::parse("RAW"), Some(LoggingMode::Raw));
        assert_eq!(LoggingMode::parse(" Clean "), Some(LoggingMode::Clean));
        assert_eq!(LoggingMode::parse("nope"), None);
    }

    #[test]
    fn resolve_precedence() {
        // Per-session override wins over global.
        assert_eq!(resolve_logging_mode(Some("clean"), Some("raw")), LoggingMode::Clean);
        // Per-session "off" overrides a global default.
        assert_eq!(resolve_logging_mode(Some("off"), Some("raw")), LoggingMode::Off);
        // No override falls back to global.
        assert_eq!(resolve_logging_mode(None, Some("raw")), LoggingMode::Raw);
        // Unrecognized override falls through to global.
        assert_eq!(resolve_logging_mode(Some("bogus"), Some("clean")), LoggingMode::Clean);
        // Nothing set at all: Off.
        assert_eq!(resolve_logging_mode(None, None), LoggingMode::Off);
        assert_eq!(resolve_logging_mode(None, Some("bogus")), LoggingMode::Off);
    }

    #[test]
    fn sanitize_and_filename() {
        assert_eq!(sanitize_name("web-01"), "web-01");
        assert_eq!(sanitize_name("prod/db server!"), "prod-db-server");
        assert_eq!(sanitize_name("///"), "session");
        assert_eq!(log_file_name("web 01", "20240101-120000"), "web-01-20240101-120000.log");
    }

    #[test]
    fn strip_sgr_colour() {
        // Red "error" then reset.
        assert_eq!(strip_ansi("\x1b[31merror\x1b[0m"), "error");
        assert_eq!(strip_ansi("\x1b[1;32mok\x1b[0m done"), "ok done");
    }

    #[test]
    fn strip_cursor_moves() {
        // Cursor home, clear screen, column move.
        assert_eq!(strip_ansi("\x1b[H\x1b[2Jhello\x1b[10G"), "hello");
    }

    #[test]
    fn strip_osc_title() {
        // OSC window title, BEL-terminated, then text.
        assert_eq!(strip_ansi("\x1b]0;my title\x07prompt$ "), "prompt$ ");
        // OSC ST-terminated (ESC backslash).
        assert_eq!(strip_ansi("\x1b]2;title\x1b\\text"), "text");
    }

    #[test]
    fn keeps_plain_text_and_whitespace() {
        assert_eq!(strip_ansi("line1\nline2\tcol\r\n"), "line1\nline2\tcol\r\n");
        // UTF-8 multibyte preserved.
        assert_eq!(strip_ansi("caf\u{e9} \u{1f600}"), "caf\u{e9} \u{1f600}");
    }

    #[test]
    fn handles_partial_escapes() {
        // Lone trailing ESC is dropped, not emitted.
        assert_eq!(strip_ansi("abc\x1b"), "abc");
        // Truncated CSI (no final byte) consumes the rest safely.
        assert_eq!(strip_ansi("abc\x1b[31"), "abc");
        // Truncated OSC (no terminator) consumes the rest safely.
        assert_eq!(strip_ansi("abc\x1b]0;unfinished"), "abc");
        // Drops stray control bytes.
        assert_eq!(strip_ansi("a\x07b\x08c"), "abc");
    }

    #[test]
    fn logger_writes_raw_and_clean() {
        let dir = std::env::temp_dir().join(format!("nexterm-logtest-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);

        let raw = SessionLogger::create_at(&dir, "sess", LoggingMode::Raw, "20240101-000000").unwrap();
        raw.write("\x1b[31mhi\x1b[0m\n");
        let raw_bytes = std::fs::read(raw.path()).unwrap();
        assert_eq!(raw_bytes, b"\x1b[31mhi\x1b[0m\n");

        let clean = SessionLogger::create_at(&dir, "sess", LoggingMode::Clean, "20240101-000001").unwrap();
        clean.write("\x1b[31mhi\x1b[0m\n");
        let clean_text = std::fs::read_to_string(clean.path()).unwrap();
        assert_eq!(clean_text, "hi\n");

        // Appends across writes.
        clean.write("more\n");
        assert_eq!(std::fs::read_to_string(clean.path()).unwrap(), "hi\nmore\n");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(clean.path()).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }

        // Off is rejected.
        assert!(SessionLogger::create_at(&dir, "sess", LoggingMode::Off, "x").is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
