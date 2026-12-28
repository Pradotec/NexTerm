//! Audit-log export. The audit view reads rows through `list_activity`
//! (see `commands::tools`); this module serialises those rows to CSV or JSON
//! and, optionally, writes them to a file picked by the user.
//!
//! CSV serialisation is a pure function so it can be unit-tested in isolation
//! and never depends on the database or Tauri runtime.

use tauri::State;

use crate::error::{AppError, AppResult};
use crate::models::{ActivityEntry, ActivityQuery};
use crate::state::AppState;

/// Quotes a single CSV field per RFC 4180: a field containing a comma, double
/// quote, CR or LF is wrapped in double quotes, and embedded quotes are
/// doubled. Everything else is emitted verbatim.
fn csv_field(value: &str) -> String {
    if value.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

/// Serialises activity rows to RFC 4180 CSV (CRLF line endings, header row).
/// Pure: no I/O, no database — unit-tested below.
pub fn activity_to_csv(rows: &[ActivityEntry]) -> String {
    let mut out = String::from("time,category,title,detail,status,session\r\n");
    for r in rows {
        let fields = [
            r.created_at.as_str(),
            r.category.as_str(),
            r.title.as_str(),
            r.detail.as_deref().unwrap_or(""),
            r.status.as_str(),
            r.session_id.as_deref().unwrap_or(""),
        ];
        let line = fields.iter().map(|f| csv_field(f)).collect::<Vec<_>>().join(",");
        out.push_str(&line);
        out.push_str("\r\n");
    }
    out
}

/// Exports the activity rows matching `query` as CSV or JSON. Returns the
/// serialised text. When `path` is given the text is also written there (the
/// webview has no filesystem plugin, so saving goes through this command).
#[tauri::command]
pub async fn export_activity(
    state: State<'_, AppState>,
    query: ActivityQuery,
    format: String,
    path: Option<String>,
) -> AppResult<String> {
    let rows = state.db.list_activity(query).await?;
    let out = match format.as_str() {
        "csv" => activity_to_csv(&rows),
        "json" => serde_json::to_string_pretty(&rows)?,
        other => return Err(AppError::Validation(format!("unknown export format '{other}'"))),
    };
    if let Some(p) = path.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
        tokio::fs::write(p, out.as_bytes()).await?;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(category: &str, title: &str, detail: Option<&str>, status: &str) -> ActivityEntry {
        ActivityEntry {
            id: "id".into(),
            category: category.into(),
            session_id: None,
            title: title.into(),
            detail: detail.map(|d| d.into()),
            status: status.into(),
            created_at: "2026-01-02T03:04:05.000Z".into(),
        }
    }

    #[test]
    fn plain_fields_are_not_quoted() {
        assert_eq!(csv_field("tunnel"), "tunnel");
        assert_eq!(csv_field(""), "");
        assert_eq!(csv_field("no special chars"), "no special chars");
    }

    #[test]
    fn fields_with_separators_are_quoted() {
        assert_eq!(csv_field("a,b"), "\"a,b\"");
        assert_eq!(csv_field("line1\nline2"), "\"line1\nline2\"");
        assert_eq!(csv_field("carriage\rreturn"), "\"carriage\rreturn\"");
    }

    #[test]
    fn embedded_quotes_are_doubled() {
        assert_eq!(csv_field("say \"hi\""), "\"say \"\"hi\"\"\"");
        // Comma and quote together.
        assert_eq!(csv_field("a,\"b\""), "\"a,\"\"b\"\"\"");
    }

    #[test]
    fn csv_has_header_and_crlf_rows() {
        let csv = activity_to_csv(&[row("tunnel", "Tunnel started", Some("127.0.0.1:5432"), "ok")]);
        let mut lines = csv.split("\r\n");
        assert_eq!(lines.next().unwrap(), "time,category,title,detail,status,session");
        assert_eq!(lines.next().unwrap(), "2026-01-02T03:04:05.000Z,tunnel,Tunnel started,127.0.0.1:5432,ok,");
        // Trailing CRLF produces a final empty element.
        assert_eq!(lines.next().unwrap(), "");
    }

    #[test]
    fn csv_escapes_detail_with_comma_and_newline() {
        let csv = activity_to_csv(&[row("macro", "Ran \"deploy\"", Some("3 ok, 1 failed\nretry"), "warn")]);
        let data = csv.split("\r\n").nth(1).unwrap();
        assert_eq!(data, "2026-01-02T03:04:05.000Z,macro,\"Ran \"\"deploy\"\"\",\"3 ok, 1 failed\nretry\",warn,");
    }

    #[test]
    fn empty_rows_still_emit_header() {
        assert_eq!(activity_to_csv(&[]), "time,category,title,detail,status,session\r\n");
    }
}
