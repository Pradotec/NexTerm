//! Local filesystem access for the dual-pane explorer.
//!
//! Every path received from the frontend must be absolute; new names are
//! validated as single path components so they can never escape the
//! directory they are created in.

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::security::validation::validate_file_name;

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum EntryKind {
    File,
    Dir,
    Symlink,
    Other,
}

/// A file or directory, local or remote. Shared by both explorer panes.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub kind: EntryKind,
    /// For symlinks: whether the target is a directory.
    pub target_is_dir: bool,
    pub size: u64,
    /// Seconds since the Unix epoch.
    pub modified: Option<i64>,
    /// Unix permission bits (lower 12 bits) where available.
    pub permissions: Option<u32>,
    pub owner: Option<String>,
    pub group: Option<String>,
    pub hidden: bool,
    pub readonly: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirListing {
    pub path: String,
    pub parent: Option<String>,
    pub entries: Vec<FileEntry>,
}

/// Maximum entries returned for one directory (protects the UI and IPC).
pub const MAX_ENTRIES: usize = 50_000;

pub fn require_absolute(path: &str) -> AppResult<PathBuf> {
    if path.contains('\0') {
        return Err(AppError::Validation("path contains a NUL byte".into()));
    }
    let p = PathBuf::from(path);
    if !p.is_absolute() {
        return Err(AppError::Validation(format!("'{path}' is not an absolute path")));
    }
    Ok(p)
}

/// Joins a validated single-component `name` onto `dir`.
pub fn child(dir: &Path, name: &str) -> AppResult<PathBuf> {
    validate_file_name(name)?;
    Ok(dir.join(name))
}

fn is_hidden(name: &str, _meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
        if _meta.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0 {
            return true;
        }
    }
    name.starts_with('.')
}

pub fn entry_from_path(path: &Path) -> AppResult<FileEntry> {
    let lmeta = std::fs::symlink_metadata(path)?;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.display().to_string());
    Ok(to_entry(name, path, &lmeta))
}

fn to_entry(name: String, path: &Path, lmeta: &std::fs::Metadata) -> FileEntry {
    let ft = lmeta.file_type();
    let (kind, target_is_dir, size) = if ft.is_symlink() {
        let target = std::fs::metadata(path).ok();
        (EntryKind::Symlink, target.as_ref().is_some_and(|m| m.is_dir()), target.map(|m| m.len()).unwrap_or(0))
    } else if ft.is_dir() {
        (EntryKind::Dir, false, 0)
    } else if ft.is_file() {
        (EntryKind::File, false, lmeta.len())
    } else {
        (EntryKind::Other, false, 0)
    };
    let modified = lmeta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64);
    #[cfg(unix)]
    let (permissions, owner, group) = {
        use std::os::unix::fs::MetadataExt;
        (Some(lmeta.mode() & 0o7777), Some(lmeta.uid().to_string()), Some(lmeta.gid().to_string()))
    };
    #[cfg(not(unix))]
    let (permissions, owner, group) = (None, None, None);
    FileEntry {
        hidden: is_hidden(&name, lmeta),
        readonly: lmeta.permissions().readonly(),
        name,
        path: path.to_string_lossy().into_owned(),
        kind,
        target_is_dir,
        size,
        modified,
        permissions,
        owner,
        group,
    }
}

pub fn list_dir(path: &str) -> AppResult<DirListing> {
    let dir = require_absolute(path)?;
    let mut entries = Vec::new();
    for item in std::fs::read_dir(&dir)? {
        let Ok(item) = item else { continue };
        let Ok(meta) = std::fs::symlink_metadata(item.path()) else { continue };
        entries.push(to_entry(item.file_name().to_string_lossy().into_owned(), &item.path(), &meta));
        if entries.len() >= MAX_ENTRIES {
            break;
        }
    }
    Ok(DirListing {
        path: dir.to_string_lossy().into_owned(),
        parent: dir.parent().map(|p| p.to_string_lossy().into_owned()),
        entries,
    })
}

/// Shortcut locations shown in the local pane (home, drives, root).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub name: String,
    pub path: String,
}

pub fn places() -> Vec<Place> {
    let mut out = Vec::new();
    let home = std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).ok();
    if let Some(h) = &home {
        out.push(Place { name: "Home".into(), path: h.clone() });
        for sub in ["Desktop", "Documents", "Downloads"] {
            let p = Path::new(h).join(sub);
            if p.is_dir() {
                out.push(Place { name: sub.into(), path: p.to_string_lossy().into_owned() });
            }
        }
    }
    #[cfg(windows)]
    for letter in b'A'..=b'Z' {
        let root = format!("{}:\\", letter as char);
        if Path::new(&root).exists() {
            out.push(Place { name: format!("{}:", letter as char), path: root });
        }
    }
    #[cfg(not(windows))]
    out.push(Place { name: "/".into(), path: "/".into() });
    out
}

pub fn home_dir() -> String {
    std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).unwrap_or_else(|_| "/".into())
}

pub fn make_dir(dir: &str, name: &str) -> AppResult<FileEntry> {
    let p = child(&require_absolute(dir)?, name)?;
    std::fs::create_dir(&p)?;
    entry_from_path(&p)
}

pub fn create_file(dir: &str, name: &str) -> AppResult<FileEntry> {
    let p = child(&require_absolute(dir)?, name)?;
    // create_new: never truncate an existing file.
    std::fs::OpenOptions::new().write(true).create_new(true).open(&p).map_err(|e| {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            AppError::Conflict(format!("'{name}' already exists"))
        } else {
            e.into()
        }
    })?;
    entry_from_path(&p)
}

/// Renames within the same directory, or moves when `new_dir` is given.
/// Refuses to overwrite an existing destination.
pub fn rename(path: &str, new_dir: Option<&str>, new_name: &str) -> AppResult<FileEntry> {
    let src = require_absolute(path)?;
    let dir = match new_dir {
        Some(d) => require_absolute(d)?,
        None => src.parent().ok_or_else(|| AppError::Validation("cannot rename a root".into()))?.to_path_buf(),
    };
    let dst = child(&dir, new_name)?;
    if dst.exists() {
        return Err(AppError::Conflict(format!("'{new_name}' already exists")));
    }
    if dst.starts_with(&src) {
        return Err(AppError::Validation("cannot move a folder into itself".into()));
    }
    std::fs::rename(&src, &dst)?;
    entry_from_path(&dst)
}

pub fn remove(path: &str) -> AppResult<()> {
    let p = require_absolute(path)?;
    if p.parent().is_none() {
        return Err(AppError::Validation("refusing to delete a filesystem root".into()));
    }
    let meta = std::fs::symlink_metadata(&p)?;
    if meta.is_dir() {
        std::fs::remove_dir_all(&p)?;
    } else {
        std::fs::remove_file(&p)?;
    }
    Ok(())
}

/// Copies a file or directory tree into `dest_dir` (no overwrite).
pub fn copy(path: &str, dest_dir: &str) -> AppResult<FileEntry> {
    let src = require_absolute(path)?;
    let name = src.file_name().ok_or_else(|| AppError::Validation("cannot copy a root".into()))?;
    let dst = require_absolute(dest_dir)?.join(name);
    if dst.exists() {
        return Err(AppError::Conflict(format!("'{}' already exists", name.to_string_lossy())));
    }
    if dst.starts_with(&src) {
        return Err(AppError::Validation("cannot copy a folder into itself".into()));
    }
    copy_tree(&src, &dst)?;
    entry_from_path(&dst)
}

fn copy_tree(src: &Path, dst: &Path) -> AppResult<()> {
    let meta = std::fs::symlink_metadata(src)?;
    if meta.is_dir() {
        std::fs::create_dir(dst)?;
        for item in std::fs::read_dir(src)? {
            let item = item?;
            copy_tree(&item.path(), &dst.join(item.file_name()))?;
        }
    } else if meta.file_type().is_symlink() {
        // Symlinks are not followed (avoids copying unexpected trees).
        return Ok(());
    } else {
        std::fs::copy(src, dst)?;
    }
    Ok(())
}

#[cfg(unix)]
pub fn chmod(path: &str, mode: u32) -> AppResult<()> {
    use std::os::unix::fs::PermissionsExt;
    let p = require_absolute(path)?;
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(mode & 0o7777))?;
    Ok(())
}

#[cfg(not(unix))]
pub fn chmod(path: &str, mode: u32) -> AppResult<()> {
    // Windows only has the read-only attribute.
    let p = require_absolute(path)?;
    let mut perms = std::fs::metadata(&p)?.permissions();
    perms.set_readonly(mode & 0o200 == 0);
    std::fs::set_permissions(&p, perms)?;
    Ok(())
}

/// Text files opened in the editor are limited in size.
pub const MAX_EDIT_BYTES: u64 = 10 * 1024 * 1024;

pub fn looks_binary(data: &[u8]) -> bool {
    data.iter().take(8192).any(|b| *b == 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_relative_and_traversal_names() {
        assert!(require_absolute("relative/path").is_err());
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path().to_str().unwrap();
        assert!(make_dir(d, "../escape").is_err());
        assert!(create_file(d, "a/b").is_err());
        assert!(create_file(d, "..").is_err());
    }

    #[test]
    fn create_rename_copy_remove() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path().to_str().unwrap();
        let f = create_file(d, "a.txt").unwrap();
        assert_eq!(f.kind, EntryKind::File);
        // Never overwrite.
        assert!(matches!(create_file(d, "a.txt"), Err(AppError::Conflict(_))));
        let sub = make_dir(d, "sub").unwrap();
        std::fs::write(Path::new(&sub.path).join("x"), b"hi").unwrap();
        let copied = copy(&sub.path, d);
        assert!(matches!(copied, Err(AppError::Conflict(_))));
        assert!(copy(&sub.path, &sub.path).is_err(), "copy into itself");
        let moved = rename(&f.path, Some(&sub.path), "b.txt").unwrap();
        assert!(moved.path.ends_with("b.txt"));
        let listing = list_dir(&sub.path).unwrap();
        assert_eq!(listing.entries.len(), 2);
        remove(&sub.path).unwrap();
        assert!(!Path::new(&sub.path).exists());
    }

    #[test]
    fn binary_detection() {
        assert!(looks_binary(b"abc\0def"));
        assert!(!looks_binary("héllo\nworld".as_bytes()));
    }
}
