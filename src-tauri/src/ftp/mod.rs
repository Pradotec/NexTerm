//! FTP / FTPS engine: one control connection per explorer tab.
//!
//! Modelled on the SFTP engine ([`crate::sftp`]) so the same file-explorer and
//! transfer UI can drive it. FTP has a single, stateful control connection and
//! no concept of concurrent commands, so every operation locks the connection;
//! transfers therefore run one at a time per tab (and block browsing while they
//! run) — a protocol limitation, not a bug.
//!
//! Security:
//! * Passwords are never stored here. They are resolved from the credential
//!   vault by the caller (see `sftp_open`) and only held for the login.
//! * Plain FTP is unencrypted; the frontend warns the user before connecting.
//!   Explicit FTPS (`AUTH TLS`) is the secure option and verifies the server
//!   certificate with the platform trust store (same stack as the rest of the
//!   app). Implicit FTPS is not used.
//! * Remote paths are validated and joined with the shared SFTP path helpers to
//!   prevent traversal; nothing is ever passed to a shell.

use std::str::FromStr;
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};

use suppaftp::list::{File as FtpFile, PosixPexQuery};
use suppaftp::tokio::{AsyncRustlsConnector, AsyncRustlsFtpStream};
use suppaftp::types::FileType as FtpFileType;
use suppaftp::Mode;
use tokio::io::AsyncReadExt;
use tokio::sync::Mutex;

use crate::error::{AppError, AppResult};
use crate::filesystem::{DirListing, EntryKind, FileEntry, MAX_ENTRIES};
use crate::sftp::{rjoin, rname, rparent, validate_remote_path, SftpInfo};

/// The concrete suppaftp stream type (tokio + rustls). Named so the transfer
/// module can drive raw put/retr streams over the shared connection.
pub type FtpStream = AsyncRustlsFtpStream;

/// Builds a rustls TLS connector that verifies the server certificate against
/// the platform trust store (the same verifier the network tools use).
fn tls_connector() -> AppResult<AsyncRustlsConnector> {
    crate::network::tls::ensure_provider();
    let provider = Arc::new(crate::network::tls::ring_provider());
    let verifier = rustls_platform_verifier::Verifier::new(provider.clone())
        .map_err(|e| AppError::Ftp(format!("could not initialize certificate verification: {e}")))?;
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| AppError::Ftp(format!("TLS setup failed: {e}")))?
        .dangerous() // the custom verifier below performs real platform verification
        .with_custom_certificate_verifier(Arc::new(verifier))
        .with_no_client_auth();
    Ok(AsyncRustlsConnector::from(tokio_rustls::TlsConnector::from(Arc::new(config))))
}

pub struct FtpConn {
    pub id: String,
    pub session_id: String,
    pub title: String,
    pub home: String,
    stream: Arc<Mutex<FtpStream>>,
}

impl FtpConn {
    /// Connects, optionally upgrades to TLS (explicit FTPS), logs in and selects
    /// binary transfer + passive mode. `username`/`password` empty means an
    /// anonymous login.
    #[allow(clippy::too_many_arguments)]
    pub async fn open(
        id: String,
        session_id: String,
        title: String,
        host: &str,
        port: u16,
        username: Option<&str>,
        password: Option<&str>,
        ftps: bool,
        timeout: Duration,
    ) -> AppResult<Self> {
        let connect = AsyncRustlsFtpStream::connect((host, port));
        let mut ftp = tokio::time::timeout(timeout, connect)
            .await
            .map_err(|_| AppError::Ftp(format!("timed out connecting to {host}:{port}")))??;

        if ftps {
            ftp = ftp.into_secure(tls_connector()?, host).await?;
        }

        let user = username.filter(|u| !u.is_empty()).unwrap_or("anonymous");
        // Anonymous servers conventionally accept any password; never send a real one.
        let pass = password.filter(|_| username.is_some_and(|u| !u.is_empty())).unwrap_or("anonymous@");
        ftp.login(user, pass).await?;

        ftp.set_mode(Mode::Passive);
        ftp.transfer_type(FtpFileType::Binary).await?;
        let home = ftp.pwd().await.unwrap_or_else(|_| "/".into());

        Ok(Self { id, session_id, title, home, stream: Arc::new(Mutex::new(ftp)) })
    }

    /// The shared control connection, for the transfer engine's raw streams.
    pub fn raw(&self) -> Arc<Mutex<FtpStream>> {
        self.stream.clone()
    }

    pub fn info(&self) -> SftpInfo {
        SftpInfo {
            id: self.id.clone(),
            session_id: self.session_id.clone(),
            title: self.title.clone(),
            home: self.home.clone(),
            protocol: "ftp".into(),
        }
    }

    pub async fn close(&self) {
        let _ = self.stream.lock().await.quit().await;
    }

    fn to_entry(&self, dir: &str, f: &FtpFile) -> FileEntry {
        let name = f.name().to_string();
        let path = rjoin(dir, &name).unwrap_or_else(|_| format!("{}/{name}", dir.trim_end_matches('/')));
        let kind = if f.is_symlink() {
            EntryKind::Symlink
        } else if f.is_directory() {
            EntryKind::Dir
        } else {
            EntryKind::File
        };
        let mode = pex_to_mode(f);
        FileEntry {
            hidden: name.starts_with('.'),
            readonly: mode & 0o200 == 0,
            target_is_dir: false, // FTP LIST does not resolve a symlink's target
            size: if kind == EntryKind::Dir { 0 } else { f.size() as u64 },
            modified: f.modified().duration_since(UNIX_EPOCH).ok().map(|d| d.as_secs() as i64),
            permissions: Some(mode),
            owner: f.uid().map(|u| u.to_string()),
            group: f.gid().map(|g| g.to_string()),
            name,
            path,
            kind,
        }
    }

    pub async fn list(&self, path: &str) -> AppResult<DirListing> {
        validate_remote_path(path)?;
        let lines;
        let dir;
        {
            let mut s = self.stream.lock().await;
            s.cwd(path).await?;
            dir = s.pwd().await?;
            lines = s.list(None).await?;
        }
        let mut entries = Vec::new();
        for line in &lines {
            let Ok(f) = FtpFile::from_str(line) else { continue };
            let name = f.name();
            if name.is_empty() || name == "." || name == ".." {
                continue;
            }
            entries.push(self.to_entry(&dir, &f));
            if entries.len() >= MAX_ENTRIES {
                break;
            }
        }
        Ok(DirListing { parent: rparent(&dir), path: dir, entries })
    }

    pub async fn stat(&self, path: &str) -> AppResult<FileEntry> {
        validate_remote_path(path)?;
        let trimmed = path.trim_end_matches('/');
        let name = rname(path);
        match rparent(path) {
            // Root (or a top-level name whose parent is the root).
            _ if trimmed.is_empty() => Ok(root_entry()),
            Some(parent) => self
                .list(&parent)
                .await?
                .entries
                .into_iter()
                .find(|e| e.name == name)
                .ok_or_else(|| AppError::NotFound(format!("no such file: {path}"))),
            None => Ok(root_entry()),
        }
    }

    pub async fn exists(&self, path: &str) -> bool {
        if path.trim_end_matches('/').is_empty() {
            return true;
        }
        let mut s = self.stream.lock().await;
        // A file answers SIZE; a directory answers CWD. Restore the working dir.
        if s.size(path).await.is_ok() {
            return true;
        }
        let current = s.pwd().await.ok();
        let is_dir = s.cwd(path).await.is_ok();
        if let Some(c) = current {
            let _ = s.cwd(&c).await;
        }
        is_dir
    }

    pub async fn mkdir(&self, dir: &str, name: &str) -> AppResult<FileEntry> {
        let p = rjoin(dir, name)?;
        if self.exists(&p).await {
            return Err(AppError::Conflict(format!("'{name}' already exists")));
        }
        self.stream.lock().await.mkdir(&p).await?;
        self.stat(&p).await
    }

    /// Creates a directory at an absolute remote path (no existence check).
    pub async fn mkdir_abs(&self, path: &str) -> AppResult<()> {
        validate_remote_path(path)?;
        self.stream.lock().await.mkdir(path).await?;
        Ok(())
    }

    pub async fn create_file(&self, dir: &str, name: &str) -> AppResult<FileEntry> {
        let p = rjoin(dir, name)?;
        if self.exists(&p).await {
            return Err(AppError::Conflict(format!("'{name}' already exists")));
        }
        self.stream.lock().await.put_file(&p, &mut tokio::io::empty()).await?;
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
        self.stream.lock().await.rename(path, &dst).await?;
        self.stat(&dst).await
    }

    /// Deletes a file, or a directory tree depth-first.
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
            let entry = self.stat(&path).await?;
            if entry.kind == EntryKind::Dir {
                for child in self.list(&path).await?.entries {
                    self.remove_tree(child.path, count).await?;
                }
                self.stream.lock().await.rmdir(&path).await?;
            } else {
                self.stream.lock().await.rm(&path).await?;
            }
            *count += 1;
            Ok(())
        })
    }

    /// Best-effort `SITE CHMOD`. Many FTP servers do not support it.
    pub async fn chmod(&self, path: &str, mode: u32, recursive: bool) -> AppResult<()> {
        validate_remote_path(path)?;
        {
            let mut s = self.stream.lock().await;
            s.site(format!("CHMOD {:03o} {path}", mode & 0o777)).await.map_err(|e| {
                AppError::Ftp(format!("the server does not support changing permissions over FTP: {e}"))
            })?;
        }
        if recursive && self.stat(path).await?.kind == EntryKind::Dir {
            for child in self.list(path).await?.entries {
                if child.kind != EntryKind::Symlink {
                    Box::pin(self.chmod(&child.path, mode, true)).await?;
                }
            }
        }
        Ok(())
    }

    /// FTP has no server-side copy operation.
    pub async fn copy(&self, _path: &str, _dest_dir: &str) -> AppResult<FileEntry> {
        Err(AppError::Validation(
            "copying files on the server is not supported over FTP — download the file, then upload it".into(),
        ))
    }

    /// Reads a text file for the editor (bounded).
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
        let mut s = self.stream.lock().await;
        let mut stream = s.retr_as_stream(path).await?;
        let mut buf = Vec::with_capacity(entry.size as usize);
        let read = (&mut stream).take(max + 1).read_to_end(&mut buf).await;
        let finished = stream.finish().await;
        read?;
        finished?;
        if buf.len() as u64 > max {
            return Err(AppError::Validation("file is too large to edit".into()));
        }
        Ok((buf, entry))
    }

    /// Writes the editor buffer, replacing the file.
    pub async fn write_text(&self, path: &str, data: &[u8]) -> AppResult<FileEntry> {
        validate_remote_path(path)?;
        self.stream.lock().await.put_file(path, &mut &data[..]).await?;
        self.stat(path).await
    }
}

/// A synthetic entry for the FTP root (which no listing contains).
fn root_entry() -> FileEntry {
    FileEntry {
        name: "/".into(),
        path: "/".into(),
        kind: EntryKind::Dir,
        size: 0,
        modified: None,
        permissions: Some(0o755),
        owner: None,
        group: None,
        hidden: false,
        readonly: false,
        target_is_dir: false,
    }
}

/// Reconstructs a Unix mode from a parsed listing's rwx bits.
fn pex_to_mode(f: &FtpFile) -> u32 {
    let mut mode = 0u32;
    for (q, shift) in [(PosixPexQuery::Owner, 6), (PosixPexQuery::Group, 3), (PosixPexQuery::Others, 0)] {
        if f.can_read(q) {
            mode |= 0o4 << shift;
        }
        if f.can_write(q) {
            mode |= 0o2 << shift;
        }
        if f.can_execute(q) {
            mode |= 0o1 << shift;
        }
    }
    mode
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mode_from_listing() {
        let f = FtpFile::from_str("-rw-r--r-- 1 owner group 1024 Nov 10 12:00 notes.txt").unwrap();
        assert_eq!(pex_to_mode(&f), 0o644);
        let d = FtpFile::from_str("drwxr-xr-x 2 owner group 4096 Nov 10 12:00 data").unwrap();
        assert_eq!(pex_to_mode(&d), 0o755);
        assert!(d.is_directory());
    }

    #[test]
    fn root_is_a_directory() {
        let r = root_entry();
        assert_eq!(r.kind, EntryKind::Dir);
        assert_eq!(r.path, "/");
    }
}
