//! SFTP engine: one SFTP subsystem per explorer tab, on its own
//! authenticated SSH connection (host keys verified like terminals).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use russh_sftp::client::fs::Metadata;
use russh_sftp::client::SftpSession;
use russh_sftp::protocol::{FileAttributes, FileType, OpenFlags};
use serde::Serialize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::error::{AppError, AppResult};
use crate::filesystem::{DirListing, EntryKind, FileEntry, MAX_ENTRIES};
use crate::ssh::SshHandle;

/// Validates a remote file name (one component) and joins it onto `dir`.
pub fn rjoin(dir: &str, name: &str) -> AppResult<String> {
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\0') {
        return Err(AppError::Validation(format!("invalid remote file name '{name}'")));
    }
    Ok(if dir.ends_with('/') { format!("{dir}{name}") } else { format!("{dir}/{name}") })
}

pub fn rparent(path: &str) -> Option<String> {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    match trimmed.rfind('/') {
        Some(0) => Some("/".into()),
        Some(i) => Some(trimmed[..i].to_string()),
        None => None,
    }
}

pub fn rname(path: &str) -> String {
    path.trim_end_matches('/').rsplit('/').next().unwrap_or_default().to_string()
}

pub fn validate_remote_path(path: &str) -> AppResult<()> {
    if path.is_empty() || path.contains('\0') {
        return Err(AppError::Validation("invalid remote path".into()));
    }
    Ok(())
}

pub struct SftpConn {
    pub id: String,
    pub session_id: String,
    pub title: String,
    pub sftp: SftpSession,
    pub home: String,
    handle: Arc<SshHandle>,
    /// ProxyJump chain handles kept alive for the connection's lifetime (hop 1
    /// … last). Empty for a direct connection or a shared (borrowed) one.
    jumps: Vec<SshHandle>,
    /// False when the connection belongs to a terminal: closing the browser
    /// then closes only the SFTP channel, not the terminal's connection.
    owns_connection: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpInfo {
    pub id: String,
    pub session_id: String,
    pub title: String,
    pub home: String,
    /// "sftp" or "ftp": lets the explorer header name the protocol in use.
    pub protocol: String,
}

impl SftpConn {
    pub async fn open(
        id: String,
        session_id: String,
        title: String,
        handle: SshHandle,
        jumps: Vec<SshHandle>,
    ) -> AppResult<Self> {
        Self::open_on(id, session_id, title, Arc::new(handle), jumps, true).await
    }

    /// Opens an SFTP channel on a terminal's existing SSH connection.
    pub async fn open_shared(id: String, session_id: String, title: String, handle: Arc<SshHandle>) -> AppResult<Self> {
        Self::open_on(id, session_id, title, handle, Vec::new(), false).await
    }

    async fn open_on(
        id: String,
        session_id: String,
        title: String,
        handle: Arc<SshHandle>,
        jumps: Vec<SshHandle>,
        owns_connection: bool,
    ) -> AppResult<Self> {
        let channel = handle.channel_open_session().await.map_err(|e| AppError::Ssh(e.to_string()))?;
        channel
            .request_subsystem(true, "sftp")
            .await
            .map_err(|e| AppError::Sftp(format!("the server refused the SFTP subsystem: {e}")))?;
        let cfg = russh_sftp::client::Config { request_timeout_secs: 30, ..Default::default() };
        let sftp = SftpSession::new_with_config(channel.into_stream(), cfg).await?;
        let home = sftp.canonicalize(".").await.unwrap_or_else(|_| "/".into());
        Ok(Self { id, session_id, title, sftp, home, handle, jumps, owns_connection })
    }

    pub fn owns_connection(&self) -> bool {
        self.owns_connection
    }

    pub fn info(&self) -> SftpInfo {
        SftpInfo {
            id: self.id.clone(),
            session_id: self.session_id.clone(),
            title: self.title.clone(),
            home: self.home.clone(),
            protocol: "sftp".into(),
        }
    }

    pub async fn close(&self) {
        let _ = self.sftp.close().await;
        if !self.owns_connection {
            return;
        }
        let _ = self.handle.disconnect(russh::Disconnect::ByApplication, "", "en").await;
        for j in self.jumps.iter().rev() {
            let _ = j.disconnect(russh::Disconnect::ByApplication, "", "en").await;
        }
    }

    fn to_entry(&self, name: String, path: String, meta: &Metadata, target: Option<&Metadata>) -> FileEntry {
        let kind = match meta.file_type() {
            FileType::Dir => EntryKind::Dir,
            FileType::File => EntryKind::File,
            FileType::Symlink => EntryKind::Symlink,
            FileType::Other => EntryKind::Other,
        };
        let size = match (kind, target) {
            (EntryKind::Symlink, Some(t)) => t.size.unwrap_or(0),
            (EntryKind::Dir, _) => 0,
            _ => meta.size.unwrap_or(0),
        };
        let perms = meta.permissions.map(|p| p & 0o7777);
        FileEntry {
            hidden: name.starts_with('.'),
            readonly: perms.is_some_and(|p| p & 0o200 == 0),
            target_is_dir: target.is_some_and(|t| t.file_type() == FileType::Dir),
            name,
            path,
            kind,
            size,
            modified: meta.mtime.map(|m| m as i64),
            permissions: perms,
            owner: meta.user.clone().or(meta.uid.map(|u| u.to_string())),
            group: meta.group.clone().or(meta.gid.map(|g| g.to_string())),
        }
    }

    pub async fn list(&self, path: &str) -> AppResult<DirListing> {
        validate_remote_path(path)?;
        let dir = self.sftp.canonicalize(path).await?;
        let mut entries = Vec::new();
        for item in self.sftp.read_dir(dir.clone()).await? {
            let name = item.file_name();
            if name == "." || name == ".." {
                continue;
            }
            let path = rjoin(&dir, &name).unwrap_or_else(|_| format!("{dir}/{name}"));
            let meta = item.metadata();
            let target =
                if meta.file_type() == FileType::Symlink { self.sftp.metadata(path.clone()).await.ok() } else { None };
            entries.push(self.to_entry(name, path, &meta, target.as_ref()));
            if entries.len() >= MAX_ENTRIES {
                break;
            }
        }
        Ok(DirListing { parent: rparent(&dir), path: dir, entries })
    }

    pub async fn stat(&self, path: &str) -> AppResult<FileEntry> {
        validate_remote_path(path)?;
        let meta = self.sftp.symlink_metadata(path).await?;
        let target = if meta.file_type() == FileType::Symlink { self.sftp.metadata(path).await.ok() } else { None };
        Ok(self.to_entry(rname(path), path.to_string(), &meta, target.as_ref()))
    }

    pub async fn exists(&self, path: &str) -> bool {
        self.sftp.symlink_metadata(path).await.is_ok()
    }

    pub async fn mkdir(&self, dir: &str, name: &str) -> AppResult<FileEntry> {
        let p = rjoin(dir, name)?;
        if self.exists(&p).await {
            return Err(AppError::Conflict(format!("'{name}' already exists")));
        }
        self.sftp.create_dir(p.clone()).await?;
        self.stat(&p).await
    }

    pub async fn create_file(&self, dir: &str, name: &str) -> AppResult<FileEntry> {
        let p = rjoin(dir, name)?;
        // EXCLUDE: fails if the file exists — never truncates.
        let f = self
            .sftp
            .open_with_flags(p.clone(), OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE)
            .await
            .map_err(|e| AppError::Conflict(format!("cannot create '{name}' (it may already exist): {e}")))?;
        let _ = f.close().await;
        self.stat(&p).await
    }

    pub async fn rename(&self, path: &str, new_dir: Option<&str>, new_name: &str) -> AppResult<FileEntry> {
        validate_remote_path(path)?;
        let dir = match new_dir {
            Some(d) => d.to_string(),
            None => rparent(path).ok_or_else(|| AppError::Validation("cannot rename the root".into()))?,
        };
        let dst = rjoin(&dir, new_name)?;
        if self.exists(&dst).await {
            return Err(AppError::Conflict(format!("'{new_name}' already exists")));
        }
        if dst.starts_with(&format!("{}/", path.trim_end_matches('/'))) {
            return Err(AppError::Validation("cannot move a folder into itself".into()));
        }
        self.sftp.rename(path, dst.clone()).await?;
        self.stat(&dst).await
    }

    /// Deletes a file, or a directory tree (symlinks are removed, not followed).
    pub async fn remove(&self, path: &str) -> AppResult<u64> {
        validate_remote_path(path)?;
        if path.trim_end_matches('/').is_empty() {
            return Err(AppError::Validation("refusing to delete the remote root".into()));
        }
        let mut count = 0u64;
        self.remove_tree(path.to_string(), &mut count).await?;
        Ok(count)
    }

    fn remove_tree<'a>(
        &'a self,
        path: String,
        count: &'a mut u64,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = AppResult<()>> + Send + 'a>> {
        Box::pin(async move {
            let meta = self.sftp.symlink_metadata(path.clone()).await?;
            if meta.file_type() == FileType::Dir {
                for item in self.sftp.read_dir(path.clone()).await? {
                    let name = item.file_name();
                    if name == "." || name == ".." {
                        continue;
                    }
                    self.remove_tree(rjoin(&path, &name)?, count).await?;
                }
                self.sftp.remove_dir(path).await?;
            } else {
                self.sftp.remove_file(path).await?;
            }
            *count += 1;
            Ok(())
        })
    }

    pub async fn chmod(&self, path: &str, mode: u32, recursive: bool) -> AppResult<()> {
        validate_remote_path(path)?;
        let attrs = FileAttributes { permissions: Some(mode & 0o7777), ..Default::default() };
        self.sftp.set_metadata(path, attrs.clone()).await?;
        if recursive && self.sftp.symlink_metadata(path).await?.file_type() == FileType::Dir {
            for item in self.sftp.read_dir(path).await? {
                let name = item.file_name();
                if name == "." || name == ".." || item.metadata().file_type() == FileType::Symlink {
                    continue;
                }
                Box::pin(self.chmod(&rjoin(path, &name)?, mode, true)).await?;
            }
        }
        Ok(())
    }

    /// Server-side copy (streamed through the client: SFTP v3 has no copy op).
    pub async fn copy(&self, path: &str, dest_dir: &str) -> AppResult<FileEntry> {
        validate_remote_path(path)?;
        let dst = rjoin(dest_dir, &rname(path))?;
        if self.exists(&dst).await {
            return Err(AppError::Conflict(format!("'{}' already exists", rname(path))));
        }
        if dst.starts_with(&format!("{}/", path.trim_end_matches('/'))) {
            return Err(AppError::Validation("cannot copy a folder into itself".into()));
        }
        self.copy_tree(path.to_string(), dst.clone()).await?;
        self.stat(&dst).await
    }

    fn copy_tree<'a>(
        &'a self,
        src: String,
        dst: String,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = AppResult<()>> + Send + 'a>> {
        Box::pin(async move {
            let meta = self.sftp.symlink_metadata(src.clone()).await?;
            match meta.file_type() {
                FileType::Dir => {
                    self.sftp.create_dir(dst.clone()).await?;
                    for item in self.sftp.read_dir(src.clone()).await? {
                        let name = item.file_name();
                        if name == "." || name == ".." {
                            continue;
                        }
                        self.copy_tree(rjoin(&src, &name)?, rjoin(&dst, &name)?).await?;
                    }
                }
                FileType::File => {
                    let mut r = self.sftp.open(src).await?;
                    let mut w = self
                        .sftp
                        .open_with_flags(dst.clone(), OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE)
                        .await?;
                    tokio::io::copy(&mut r, &mut w).await?;
                    w.shutdown().await?;
                    if let Some(p) = meta.permissions {
                        let _ = self
                            .sftp
                            .set_metadata(dst, FileAttributes { permissions: Some(p & 0o7777), ..Default::default() })
                            .await;
                    }
                }
                _ => {}
            }
            Ok(())
        })
    }

    /// Copies a remote file to a new local file (fails if it exists), at most
    /// `max` bytes. Used to stage files dragged out to the OS file manager.
    pub async fn fetch_to(&self, path: &str, dest: &std::path::Path, max: u64) -> AppResult<u64> {
        let mut f = self.sftp.open(path).await?;
        let mut out = tokio::fs::OpenOptions::new().write(true).create_new(true).open(dest).await?;
        let n = tokio::io::copy(&mut (&mut f).take(max + 1), &mut out).await?;
        if n > max {
            drop(out);
            let _ = tokio::fs::remove_file(dest).await;
            return Err(AppError::Validation("the file grew past the drag-out limit".into()));
        }
        out.sync_all().await?;
        Ok(n)
    }

    /// Reads a text file for the editor.
    pub async fn read_text(&self, path: &str, max: u64) -> AppResult<(Vec<u8>, FileEntry)> {
        let entry = self.stat(path).await?;
        if entry.kind == EntryKind::Dir {
            return Err(AppError::Validation("cannot edit a directory".into()));
        }
        if entry.size > max {
            return Err(AppError::Validation(format!(
                "file is too large to edit ({} bytes, limit {} bytes)",
                entry.size, max
            )));
        }
        let mut f = self.sftp.open(path).await?;
        let mut buf = Vec::with_capacity(entry.size as usize);
        (&mut f).take(max + 1).read_to_end(&mut buf).await?;
        if buf.len() as u64 > max {
            return Err(AppError::Validation("file is too large to edit".into()));
        }
        Ok((buf, entry))
    }

    /// Writes the editor buffer in place (keeps the file's owner and mode).
    pub async fn write_text(&self, path: &str, data: &[u8]) -> AppResult<FileEntry> {
        validate_remote_path(path)?;
        let mut f = self.sftp.open_with_flags(path, OpenFlags::CREATE | OpenFlags::TRUNCATE | OpenFlags::WRITE).await?;
        f.write_all(data).await?;
        f.shutdown().await?;
        self.stat(path).await
    }

    /// Computes the SHA-256 of a remote file as lowercase hex.
    ///
    /// Prefers running `sha256sum` (then `shasum -a 256`) over the connection's
    /// SSH channel — the server hashes its own copy, so only the digest crosses
    /// the wire. When neither tool is available (or the exec channel is
    /// unusable), it falls back to streaming the file back over SFTP and hashing
    /// it locally, which is correct but re-reads the whole file.
    pub async fn remote_sha256(&self, path: &str) -> AppResult<String> {
        validate_remote_path(path)?;
        let quoted = shell_single_quote(path);
        for tool in ["sha256sum", "shasum -a 256"] {
            let cmd = format!("{tool} -- {quoted}");
            // Non-zero exit (tool missing, permission denied) or an exec error
            // just falls through to the next tool, then the read-back fallback.
            if let Ok((Some(0), out)) = crate::ssh::exec(&self.handle, &cmd, 8192).await {
                if let Some(hash) = crate::transfer::parse_sha256sum(&out) {
                    return Ok(hash);
                }
            }
        }
        self.remote_sha256_readback(path).await
    }

    /// Fallback remote hash: reads the file back over SFTP and hashes it here.
    async fn remote_sha256_readback(&self, path: &str) -> AppResult<String> {
        use sha2::{Digest, Sha256};
        let mut f = self.sftp.open(path).await?;
        let mut hasher = Sha256::new();
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            let n = f.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
        }
        Ok(crate::transfer::hex_encode(&hasher.finalize()))
    }
}

/// Wraps a string in POSIX single quotes, safe to pass as one shell word
/// (every embedded `'` becomes `'\''`). Used to build remote hashing commands.
pub fn shell_single_quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('\'');
    for ch in s.chars() {
        if ch == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(ch);
        }
    }
    out.push('\'');
    out
}

/// An open remote-filesystem connection: SFTP (over SSH), FTP/FTPS, or an
/// S3-compatible object store. All expose the same command surface so the
/// explorer, editor and transfer queue drive them identically.
pub enum RemoteConn {
    Sftp(Arc<SftpConn>),
    Ftp(Arc<crate::ftp::FtpConn>),
    S3(Arc<crate::s3::S3Conn>),
}

impl RemoteConn {
    pub fn id(&self) -> &str {
        match self {
            RemoteConn::Sftp(c) => &c.id,
            RemoteConn::Ftp(c) => &c.id,
            RemoteConn::S3(c) => &c.id,
        }
    }

    pub fn session_id(&self) -> &str {
        match self {
            RemoteConn::Sftp(c) => &c.session_id,
            RemoteConn::Ftp(c) => &c.session_id,
            RemoteConn::S3(c) => &c.session_id,
        }
    }

    pub fn info(&self) -> SftpInfo {
        match self {
            RemoteConn::Sftp(c) => c.info(),
            RemoteConn::Ftp(c) => c.info(),
            RemoteConn::S3(c) => c.info(),
        }
    }

    pub fn owns_connection(&self) -> bool {
        match self {
            RemoteConn::Sftp(c) => c.owns_connection(),
            RemoteConn::Ftp(_) | RemoteConn::S3(_) => true,
        }
    }

    pub async fn close(&self) {
        match self {
            RemoteConn::Sftp(c) => c.close().await,
            RemoteConn::Ftp(c) => c.close().await,
            RemoteConn::S3(c) => c.close().await,
        }
    }

    pub async fn list(&self, path: &str) -> AppResult<DirListing> {
        match self {
            RemoteConn::Sftp(c) => c.list(path).await,
            RemoteConn::Ftp(c) => c.list(path).await,
            RemoteConn::S3(c) => c.list(path).await,
        }
    }

    pub async fn stat(&self, path: &str) -> AppResult<FileEntry> {
        match self {
            RemoteConn::Sftp(c) => c.stat(path).await,
            RemoteConn::Ftp(c) => c.stat(path).await,
            RemoteConn::S3(c) => c.stat(path).await,
        }
    }

    pub async fn exists(&self, path: &str) -> bool {
        match self {
            RemoteConn::Sftp(c) => c.exists(path).await,
            RemoteConn::Ftp(c) => c.exists(path).await,
            RemoteConn::S3(c) => c.exists(path).await,
        }
    }

    pub async fn mkdir(&self, dir: &str, name: &str) -> AppResult<FileEntry> {
        match self {
            RemoteConn::Sftp(c) => c.mkdir(dir, name).await,
            RemoteConn::Ftp(c) => c.mkdir(dir, name).await,
            RemoteConn::S3(c) => c.mkdir(dir, name).await,
        }
    }

    pub async fn create_file(&self, dir: &str, name: &str) -> AppResult<FileEntry> {
        match self {
            RemoteConn::Sftp(c) => c.create_file(dir, name).await,
            RemoteConn::Ftp(c) => c.create_file(dir, name).await,
            RemoteConn::S3(c) => c.create_file(dir, name).await,
        }
    }

    pub async fn rename(&self, path: &str, new_dir: Option<&str>, new_name: &str) -> AppResult<FileEntry> {
        match self {
            RemoteConn::Sftp(c) => c.rename(path, new_dir, new_name).await,
            RemoteConn::Ftp(c) => c.rename(path, new_dir, new_name).await,
            RemoteConn::S3(c) => c.rename(path, new_dir, new_name).await,
        }
    }

    pub async fn remove(&self, path: &str) -> AppResult<u64> {
        match self {
            RemoteConn::Sftp(c) => c.remove(path).await,
            RemoteConn::Ftp(c) => c.remove(path).await,
            RemoteConn::S3(c) => c.remove(path).await,
        }
    }

    pub async fn copy(&self, path: &str, dest_dir: &str) -> AppResult<FileEntry> {
        match self {
            RemoteConn::Sftp(c) => c.copy(path, dest_dir).await,
            RemoteConn::Ftp(c) => c.copy(path, dest_dir).await,
            RemoteConn::S3(c) => c.copy(path, dest_dir).await,
        }
    }

    pub async fn chmod(&self, path: &str, mode: u32, recursive: bool) -> AppResult<()> {
        match self {
            RemoteConn::Sftp(c) => c.chmod(path, mode, recursive).await,
            RemoteConn::Ftp(c) => c.chmod(path, mode, recursive).await,
            RemoteConn::S3(c) => c.chmod(path, mode, recursive).await,
        }
    }

    pub async fn read_text(&self, path: &str, max: u64) -> AppResult<(Vec<u8>, FileEntry)> {
        match self {
            RemoteConn::Sftp(c) => c.read_text(path, max).await,
            RemoteConn::Ftp(c) => c.read_text(path, max).await,
            RemoteConn::S3(c) => c.read_text(path, max).await,
        }
    }

    pub async fn write_text(&self, path: &str, data: &[u8]) -> AppResult<FileEntry> {
        match self {
            RemoteConn::Sftp(c) => c.write_text(path, data).await,
            RemoteConn::Ftp(c) => c.write_text(path, data).await,
            RemoteConn::S3(c) => c.write_text(path, data).await,
        }
    }

    /// Creates a directory at an absolute remote path (used by the transfer
    /// engine, which checks for existence first).
    pub async fn create_dir(&self, path: &str) -> AppResult<()> {
        match self {
            RemoteConn::Sftp(c) => Ok(c.sftp.create_dir(path).await?),
            RemoteConn::Ftp(c) => c.mkdir_abs(path).await,
            RemoteConn::S3(c) => c.create_dir(path).await,
        }
    }
}

/// Registry of open remote-filesystem connections (SFTP and FTP).
#[derive(Clone, Default)]
pub struct SftpManager {
    inner: Arc<Mutex<HashMap<String, Arc<RemoteConn>>>>,
}

impl SftpManager {
    pub fn insert(&self, conn: RemoteConn) -> Arc<RemoteConn> {
        let conn = Arc::new(conn);
        self.inner.lock().unwrap().insert(conn.id().to_string(), conn.clone());
        conn
    }

    pub fn get(&self, id: &str) -> AppResult<Arc<RemoteConn>> {
        self.inner
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or_else(|| AppError::NotFound("the file connection is closed — reconnect the tab".into()))
    }

    pub fn remove(&self, id: &str) -> Option<Arc<RemoteConn>> {
        self.inner.lock().unwrap().remove(id)
    }

    pub fn list(&self) -> Vec<SftpInfo> {
        self.inner.lock().unwrap().values().map(|c| c.info()).collect()
    }

    pub fn drain(&self) -> Vec<Arc<RemoteConn>> {
        self.inner.lock().unwrap().drain().map(|(_, v)| v).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_paths() {
        assert_eq!(rjoin("/home/u", "a").unwrap(), "/home/u/a");
        assert_eq!(rjoin("/", "etc").unwrap(), "/etc");
        assert!(rjoin("/x", "../etc").is_err());
        assert!(rjoin("/x", "a/b").is_err());
        assert!(rjoin("/x", "..").is_err());
        assert_eq!(rparent("/home/u/a").as_deref(), Some("/home/u"));
        assert_eq!(rparent("/home").as_deref(), Some("/"));
        assert_eq!(rparent("/"), None);
        assert_eq!(rname("/home/u/file.txt"), "file.txt");
    }

    #[test]
    fn shell_quoting_is_safe() {
        assert_eq!(shell_single_quote("/tmp/a.txt"), "'/tmp/a.txt'");
        assert_eq!(shell_single_quote("a b"), "'a b'");
        // A single quote is closed, escaped, and reopened.
        assert_eq!(shell_single_quote("it's"), "'it'\\''s'");
        // No shell metacharacter can escape the quotes.
        assert_eq!(shell_single_quote("a;rm -rf /"), "'a;rm -rf /'");
        assert_eq!(shell_single_quote("$(whoami)"), "'$(whoami)'");
    }
}
