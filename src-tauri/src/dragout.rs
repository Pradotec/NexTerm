//! Drag remote files out of NexTerm to the OS file manager.
//!
//! The files are first copied to a private staging folder (`drag_dir`), then
//! handed to the OS drag loop as ordinary files. Only files staged here can be
//! dragged: the frontend never names an arbitrary local path. Staged copies
//! are deleted shortly after the drag, and the folder is emptied at startup.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use crate::error::{AppError, AppResult};
use crate::filesystem::EntryKind;
use crate::sftp::{validate_remote_path, SftpConn};

pub const MAX_FILES: usize = 100;
pub const MAX_BYTES: u64 = 512 * 1024 * 1024;

/// A local file name for a remote one that every OS accepts (no separators,
/// no characters Windows refuses, no reserved device names).
pub fn local_file_name(remote: &str) -> String {
    let mut s: String =
        remote.chars().map(|c| if c.is_control() || r#"<>:"/\|?*"#.contains(c) { '_' } else { c }).collect();
    while s.ends_with('.') || s.ends_with(' ') {
        s.pop();
    }
    if s.is_empty() || s == "." || s == ".." {
        return "file".into();
    }
    let stem = s.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit());
    if reserved {
        s.insert(0, '_');
    }
    s
}

/// Makes `name` unique among `taken` with " (2)", " (3)"… before the extension.
fn unique(name: String, taken: &mut HashSet<String>) -> String {
    let key = |n: &str| n.to_lowercase();
    if taken.insert(key(&name)) {
        return name;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name.as_str(), ""),
    };
    for n in 2.. {
        let candidate = format!("{stem} ({n}){ext}");
        if taken.insert(key(&candidate)) {
            return candidate;
        }
    }
    unreachable!()
}

/// Validates the folder id handed back by the frontend.
pub fn stage_path(root: &Path, id: &str) -> AppResult<PathBuf> {
    if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(AppError::Validation("invalid drag id".into()));
    }
    Ok(root.join(id))
}

/// Copies the remote files into `root/<id>/` and returns the local paths.
/// Folders are refused (download them instead); limits are checked first.
pub async fn stage(conn: &SftpConn, root: &Path, id: &str, paths: &[String]) -> AppResult<Vec<PathBuf>> {
    if paths.is_empty() || paths.len() > MAX_FILES {
        return Err(AppError::Validation(format!("drag between 1 and {MAX_FILES} files")));
    }
    let mut entries = Vec::with_capacity(paths.len());
    let mut total = 0u64;
    for p in paths {
        validate_remote_path(p)?;
        let e = conn.stat(p).await?;
        let is_file = e.kind == EntryKind::File || (e.kind == EntryKind::Symlink && !e.target_is_dir);
        if !is_file {
            return Err(AppError::Validation(format!("'{}' is a folder: use Download for folders", e.name)));
        }
        total += e.size;
        entries.push(e);
    }
    if total > MAX_BYTES {
        return Err(AppError::Validation("too large to drag (over 512 MB): use Download instead".into()));
    }
    let dir = stage_path(root, id)?;
    std::fs::create_dir_all(&dir)?;
    let mut taken = HashSet::new();
    let mut out = Vec::with_capacity(entries.len());
    for e in &entries {
        let local = dir.join(unique(local_file_name(&e.name), &mut taken));
        if let Err(err) = conn.fetch_to(&e.path, &local, MAX_BYTES).await {
            let _ = std::fs::remove_dir_all(&dir);
            return Err(err);
        }
        out.push(local);
    }
    Ok(out)
}

/// Lists the staged files of a drag (the only files `start` may drag).
pub fn staged_files(root: &Path, id: &str) -> AppResult<Vec<PathBuf>> {
    let dir = stage_path(root, id)?;
    let mut files = Vec::new();
    for e in std::fs::read_dir(&dir).map_err(|_| AppError::NotFound("staged drag".into()))? {
        let e = e?;
        if e.file_type()?.is_file() {
            files.push(e.path());
        }
    }
    if files.is_empty() {
        return Err(AppError::NotFound("staged drag".into()));
    }
    files.sort();
    Ok(files)
}

/// Runs the OS drag loop for staged files. Windows only for now.
#[cfg(windows)]
pub fn os_drag(files: &[PathBuf]) -> AppResult<bool> {
    crate::dragout_win::drag_files(files).map_err(|e| AppError::Other(format!("could not start the drag: {e}")))
}

#[cfg(not(windows))]
pub fn os_drag(_files: &[PathBuf]) -> AppResult<bool> {
    Err(AppError::Validation("dragging files out is available on Windows: use Download".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_safe_everywhere() {
        assert_eq!(local_file_name("nginx.conf"), "nginx.conf");
        assert_eq!(local_file_name("a:b|c?.txt"), "a_b_c_.txt");
        assert_eq!(local_file_name("..\\..\\evil"), ".._.._evil");
        assert_eq!(local_file_name("CON"), "_CON");
        assert_eq!(local_file_name("com1.log"), "_com1.log");
        assert_eq!(local_file_name("console.log"), "console.log");
        assert_eq!(local_file_name("trailing. "), "trailing");
        assert_eq!(local_file_name(".."), "file");
        assert_eq!(local_file_name("tab\there"), "tab_here");
    }

    #[test]
    fn duplicates_get_a_number() {
        let mut t = HashSet::new();
        assert_eq!(unique("a.txt".into(), &mut t), "a.txt");
        assert_eq!(unique("A.txt".into(), &mut t), "A (2).txt");
        assert_eq!(unique("a.txt".into(), &mut t), "a (3).txt");
        assert_eq!(unique(".env".into(), &mut t), ".env");
        assert_eq!(unique(".env".into(), &mut t), ".env (2)");
    }

    #[test]
    fn stage_ids_cannot_escape() {
        let root = Path::new("/tmp/x");
        assert!(stage_path(root, "../etc").is_err());
        assert!(stage_path(root, "a/b").is_err());
        assert!(stage_path(root, "").is_err());
        assert_eq!(stage_path(root, "abc-123").unwrap(), root.join("abc-123"));
    }
}
