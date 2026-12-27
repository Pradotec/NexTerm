//! Transfer manager: queued uploads/downloads between the local machine and
//! an SFTP connection, with progress, pause, resume, cancel and retry.
//!
//! Files are written to `<name>.nxpart` and renamed into place once
//! complete, so an interrupted transfer never leaves a truncated file under
//! the real name, and a retry can resume from the partial file.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use russh_sftp::protocol::OpenFlags;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeekExt, AsyncWriteExt, ReadBuf};
use tokio::sync::{watch, Semaphore};

use crate::database::Db;
use crate::error::{AppError, AppResult};
use crate::filesystem::EntryKind;
use crate::ftp::FtpConn;
use crate::s3::S3Conn;
use crate::sftp::{rjoin, rname, RemoteConn, SftpConn};

pub const PART_SUFFIX: &str = ".nxpart";
const CHUNK: usize = 256 * 1024;
const MAX_CONCURRENT: usize = 3;
const MAX_ITEMS: usize = 200_000;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Upload,
    Download,
}

/// What to do when the destination already exists. Never silent: the
/// frontend asks the user, then submits the chosen policy.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ConflictPolicy {
    Replace,
    Skip,
    Rename,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TransferStatus {
    Queued,
    Running,
    Paused,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferInfo {
    pub id: String,
    pub sftp_id: String,
    pub session_id: String,
    pub direction: Direction,
    pub name: String,
    pub source: String,
    pub destination: String,
    pub total_bytes: u64,
    pub transferred_bytes: u64,
    pub files_total: u64,
    pub files_done: u64,
    pub files_skipped: u64,
    pub current_file: Option<String>,
    pub status: TransferStatus,
    pub error: Option<String>,
    /// Bytes per second (smoothed).
    pub speed: f64,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Control {
    Run,
    Pause,
    Cancel,
}

#[derive(Debug, Clone)]
struct Item {
    src: String,
    dst: String,
    is_dir: bool,
    size: u64,
}

struct Job {
    info: TransferInfo,
    ctl: watch::Sender<Control>,
    conn: Arc<RemoteConn>,
    policy: ConflictPolicy,
    plan: Option<Vec<Item>>,
    /// Index of the first item not yet completed (for retry/resume).
    next: usize,
}

#[derive(Clone)]
pub struct TransferManager {
    jobs: Arc<Mutex<HashMap<String, Job>>>,
    order: Arc<Mutex<Vec<String>>>,
    subscriber: Arc<Mutex<Option<Channel<TransferInfo>>>>,
    slots: Arc<Semaphore>,
    db: Option<Db>,
}

impl TransferManager {
    pub fn new(db: Option<Db>) -> Self {
        Self {
            jobs: Default::default(),
            order: Default::default(),
            subscriber: Default::default(),
            slots: Arc::new(Semaphore::new(MAX_CONCURRENT)),
            db,
        }
    }

    pub fn subscribe(&self, channel: Channel<TransferInfo>) {
        *self.subscriber.lock().unwrap() = Some(channel);
    }

    fn emit(&self, info: &TransferInfo) {
        if let Some(ch) = self.subscriber.lock().unwrap().as_ref() {
            let _ = ch.send(info.clone());
        }
    }

    pub fn list(&self) -> Vec<TransferInfo> {
        let jobs = self.jobs.lock().unwrap();
        self.order.lock().unwrap().iter().filter_map(|id| jobs.get(id).map(|j| j.info.clone())).collect()
    }

    fn update(&self, id: &str, f: impl FnOnce(&mut TransferInfo)) -> Option<TransferInfo> {
        let info = {
            let mut jobs = self.jobs.lock().unwrap();
            let job = jobs.get_mut(id)?;
            f(&mut job.info);
            job.info.clone()
        };
        self.emit(&info);
        Some(info)
    }

    /// Queues one transfer per source. Returns the new transfer ids.
    pub fn enqueue(
        &self,
        conn: Arc<RemoteConn>,
        direction: Direction,
        sources: Vec<String>,
        dest_dir: String,
        policy: ConflictPolicy,
    ) -> AppResult<Vec<String>> {
        if sources.is_empty() {
            return Err(AppError::Validation("nothing to transfer".into()));
        }
        let mut ids = Vec::new();
        for src in sources {
            let name = match direction {
                Direction::Upload => Path::new(&src)
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .ok_or_else(|| AppError::Validation(format!("cannot upload '{src}'")))?,
                Direction::Download => rname(&src),
            };
            crate::security::validation::validate_file_name(&name)?;
            let destination = match direction {
                Direction::Upload => rjoin(&dest_dir, &name)?,
                Direction::Download => {
                    crate::filesystem::require_absolute(&dest_dir)?.join(&name).to_string_lossy().into_owned()
                }
            };
            let id = crate::models::new_id();
            let (ctl, _) = watch::channel(Control::Run);
            let info = TransferInfo {
                id: id.clone(),
                sftp_id: conn.id().to_string(),
                session_id: conn.session_id().to_string(),
                direction,
                name,
                source: src,
                destination,
                total_bytes: 0,
                transferred_bytes: 0,
                files_total: 0,
                files_done: 0,
                files_skipped: 0,
                current_file: None,
                status: TransferStatus::Queued,
                error: None,
                speed: 0.0,
                started_at: None,
                finished_at: None,
            };
            self.emit(&info);
            self.jobs
                .lock()
                .unwrap()
                .insert(id.clone(), Job { info, ctl, conn: conn.clone(), policy, plan: None, next: 0 });
            self.order.lock().unwrap().push(id.clone());
            self.spawn(id.clone(), false);
            ids.push(id);
        }
        Ok(ids)
    }

    fn spawn(&self, id: String, resume: bool) {
        let me = self.clone();
        tauri::async_runtime::spawn(async move {
            let _permit = me.slots.clone().acquire_owned().await;
            // Cancelled while queued?
            let ctl = match me.jobs.lock().unwrap().get(&id) {
                Some(j) => j.ctl.subscribe(),
                None => return,
            };
            if *ctl.borrow() == Control::Cancel {
                return;
            }
            me.update(&id, |i| {
                i.status = TransferStatus::Running;
                i.error = None;
                i.started_at.get_or_insert_with(|| chrono::Utc::now().to_rfc3339());
            });
            let result = me.run(&id, ctl, resume).await;
            let info = me.update(&id, |i| {
                i.finished_at = Some(chrono::Utc::now().to_rfc3339());
                i.current_file = None;
                i.speed = 0.0;
                match &result {
                    Ok(()) => i.status = TransferStatus::Completed,
                    Err(AppError::Cancelled) => i.status = TransferStatus::Cancelled,
                    Err(e) => {
                        i.status = TransferStatus::Failed;
                        i.error = Some(e.to_string());
                    }
                }
            });
            if let (Some(db), Some(info)) = (&me.db, info) {
                let _ = db.record_transfer(&info).await;
            }
        });
    }

    async fn run(&self, id: &str, mut ctl: watch::Receiver<Control>, resume: bool) -> AppResult<()> {
        let (conn, direction, source, destination, policy, plan, start) = {
            let jobs = self.jobs.lock().unwrap();
            let j = jobs.get(id).ok_or(AppError::Cancelled)?;
            (
                j.conn.clone(),
                j.info.direction,
                j.info.source.clone(),
                j.info.destination.clone(),
                j.policy,
                j.plan.clone(),
                j.next,
            )
        };
        let ep = Endpoints { conn: conn.clone(), direction };
        let plan = match plan {
            Some(p) => p,
            None => {
                let dst = ep.resolve_root_destination(&destination, policy).await?;
                if dst != destination {
                    self.update(id, |i| i.destination = dst.clone());
                }
                let p = ep.plan(&source, &dst).await?;
                let total: u64 = p.iter().map(|i| i.size).sum();
                let files = p.iter().filter(|i| !i.is_dir).count() as u64;
                self.update(id, |i| {
                    i.total_bytes = total;
                    i.files_total = files;
                });
                if let Some(j) = self.jobs.lock().unwrap().get_mut(id) {
                    j.plan = Some(p.clone());
                }
                p
            }
        };

        let mut meter = Meter::new();
        for (idx, item) in plan.iter().enumerate().skip(start) {
            check_control(&mut ctl).await?;
            if item.is_dir {
                ep.ensure_dir(&item.dst).await?;
            } else {
                self.update(id, |i| i.current_file = Some(item.src.clone()));
                let exists = ep.dst_exists(&item.dst).await;
                let target = if exists {
                    match policy {
                        ConflictPolicy::Skip => {
                            self.update(id, |i| {
                                i.files_skipped += 1;
                                i.transferred_bytes += item.size;
                            });
                            self.set_next(id, idx + 1);
                            continue;
                        }
                        ConflictPolicy::Rename => Some(ep.free_name(&item.dst).await?),
                        ConflictPolicy::Replace => None,
                    }
                } else {
                    None
                };
                let dst = target.unwrap_or_else(|| item.dst.clone());
                let resume_this = resume && idx == start;
                let me = self.clone();
                let tid = id.to_string();
                let base = self.jobs.lock().unwrap().get(id).map(|j| j.info.transferred_bytes).unwrap_or(0);
                ep.copy_file(&item.src, &dst, item.size, resume_this, &mut ctl, |done, delta| {
                    let speed = meter.add(delta);
                    if meter.should_emit() {
                        me.update(&tid, |i| {
                            i.transferred_bytes = base + done;
                            i.speed = speed;
                        });
                    }
                })
                .await?;
                self.update(id, |i| {
                    i.files_done += 1;
                    i.transferred_bytes = base + item.size;
                });
            }
            self.set_next(id, idx + 1);
        }
        Ok(())
    }

    fn set_next(&self, id: &str, next: usize) {
        if let Some(j) = self.jobs.lock().unwrap().get_mut(id) {
            j.next = next;
        }
    }

    fn send_control(&self, id: &str, c: Control) -> AppResult<()> {
        let jobs = self.jobs.lock().unwrap();
        let j = jobs.get(id).ok_or_else(|| AppError::NotFound("transfer".into()))?;
        let _ = j.ctl.send(c);
        Ok(())
    }

    pub fn pause(&self, id: &str) -> AppResult<()> {
        self.send_control(id, Control::Pause)?;
        self.update(id, |i| {
            if i.status == TransferStatus::Running || i.status == TransferStatus::Queued {
                i.status = TransferStatus::Paused;
                i.speed = 0.0;
            }
        });
        Ok(())
    }

    pub fn resume(&self, id: &str) -> AppResult<()> {
        self.send_control(id, Control::Run)?;
        self.update(id, |i| {
            if i.status == TransferStatus::Paused {
                i.status = TransferStatus::Running;
            }
        });
        Ok(())
    }

    pub fn cancel(&self, id: &str) -> AppResult<()> {
        self.send_control(id, Control::Cancel)?;
        self.update(id, |i| {
            if matches!(i.status, TransferStatus::Queued | TransferStatus::Paused) {
                i.status = TransferStatus::Cancelled;
            }
        });
        Ok(())
    }

    /// Restarts a failed/cancelled transfer from the first unfinished file,
    /// resuming that file from its partial copy when possible.
    pub fn retry(&self, id: &str) -> AppResult<()> {
        {
            let mut jobs = self.jobs.lock().unwrap();
            let j = jobs.get_mut(id).ok_or_else(|| AppError::NotFound("transfer".into()))?;
            if !matches!(j.info.status, TransferStatus::Failed | TransferStatus::Cancelled) {
                return Err(AppError::Validation("only failed or cancelled transfers can be retried".into()));
            }
            let (ctl, _) = watch::channel(Control::Run);
            j.ctl = ctl;
            j.info.status = TransferStatus::Queued;
            j.info.error = None;
            j.info.finished_at = None;
        }
        if let Some(info) = self.jobs.lock().unwrap().get(id).map(|j| j.info.clone()) {
            self.emit(&info);
        }
        self.spawn(id.to_string(), true);
        Ok(())
    }

    /// Removes finished transfers from the list.
    pub fn clear_finished(&self) {
        let mut jobs = self.jobs.lock().unwrap();
        jobs.retain(|_, j| {
            !matches!(j.info.status, TransferStatus::Completed | TransferStatus::Cancelled | TransferStatus::Failed)
        });
        self.order.lock().unwrap().retain(|id| jobs.contains_key(id));
    }

    /// Cancels every transfer using a closing SFTP connection.
    pub fn cancel_for(&self, sftp_id: &str) {
        let jobs = self.jobs.lock().unwrap();
        for j in jobs.values().filter(|j| j.info.sftp_id == sftp_id) {
            let _ = j.ctl.send(Control::Cancel);
        }
    }
}

async fn check_control(ctl: &mut watch::Receiver<Control>) -> AppResult<()> {
    loop {
        let c = *ctl.borrow();
        match c {
            Control::Run => return Ok(()),
            Control::Cancel => return Err(AppError::Cancelled),
            Control::Pause => {
                if ctl.changed().await.is_err() {
                    return Err(AppError::Cancelled);
                }
            }
        }
    }
}

struct Meter {
    window_start: Instant,
    window_bytes: u64,
    speed: f64,
    last_emit: Instant,
}

impl Meter {
    fn new() -> Self {
        let now = Instant::now();
        Self { window_start: now, window_bytes: 0, speed: 0.0, last_emit: now - Duration::from_secs(1) }
    }
    fn add(&mut self, bytes: u64) -> f64 {
        self.window_bytes += bytes;
        let el = self.window_start.elapsed().as_secs_f64();
        if el >= 0.5 {
            let inst = self.window_bytes as f64 / el;
            self.speed = if self.speed == 0.0 { inst } else { self.speed * 0.6 + inst * 0.4 };
            self.window_start = Instant::now();
            self.window_bytes = 0;
        }
        self.speed
    }
    fn should_emit(&mut self) -> bool {
        if self.last_emit.elapsed() >= Duration::from_millis(150) {
            self.last_emit = Instant::now();
            true
        } else {
            false
        }
    }
}

/// Picks "name (1).ext", "name (2).ext", … until free.
pub fn numbered_name(name: &str, n: u32) -> String {
    match name.rfind('.') {
        Some(i) if i > 0 => format!("{} ({n}){}", &name[..i], &name[i..]),
        _ => format!("{name} ({n})"),
    }
}

struct Endpoints {
    conn: Arc<RemoteConn>,
    direction: Direction,
}

impl Endpoints {
    async fn dst_exists(&self, dst: &str) -> bool {
        match self.direction {
            Direction::Upload => self.conn.exists(dst).await,
            Direction::Download => tokio::fs::symlink_metadata(dst).await.is_ok(),
        }
    }

    async fn free_name(&self, dst: &str) -> AppResult<String> {
        let (dir, name) = match self.direction {
            Direction::Upload => (crate::sftp::rparent(dst).unwrap_or_else(|| "/".into()), rname(dst)),
            Direction::Download => {
                let p = PathBuf::from(dst);
                (
                    p.parent().map(|x| x.to_string_lossy().into_owned()).unwrap_or_default(),
                    p.file_name().map(|x| x.to_string_lossy().into_owned()).unwrap_or_default(),
                )
            }
        };
        for n in 1..10_000 {
            let candidate = numbered_name(&name, n);
            let full = match self.direction {
                Direction::Upload => rjoin(&dir, &candidate)?,
                Direction::Download => Path::new(&dir).join(&candidate).to_string_lossy().into_owned(),
            };
            if !self.dst_exists(&full).await {
                return Ok(full);
            }
        }
        Err(AppError::Conflict("could not find a free file name".into()))
    }

    /// With the rename policy, a conflicting top-level item gets a new name;
    /// with replace/skip, directories are merged and files handled per item.
    async fn resolve_root_destination(&self, dst: &str, policy: ConflictPolicy) -> AppResult<String> {
        if policy == ConflictPolicy::Rename && self.dst_exists(dst).await {
            return self.free_name(dst).await;
        }
        Ok(dst.to_string())
    }

    async fn ensure_dir(&self, dst: &str) -> AppResult<()> {
        match self.direction {
            Direction::Upload => {
                if !self.conn.exists(dst).await {
                    self.conn.create_dir(dst).await?;
                }
            }
            Direction::Download => {
                if tokio::fs::metadata(dst).await.map(|m| m.is_dir()).unwrap_or(false) {
                    return Ok(());
                }
                tokio::fs::create_dir(dst).await?;
            }
        }
        Ok(())
    }

    /// Walks the source and returns directories (first) and files to copy.
    async fn plan(&self, src: &str, dst: &str) -> AppResult<Vec<Item>> {
        let mut out = Vec::new();
        let mut stack = vec![(src.to_string(), dst.to_string())];
        while let Some((s, d)) = stack.pop() {
            if out.len() > MAX_ITEMS {
                return Err(AppError::Validation("too many files in one transfer".into()));
            }
            match self.direction {
                Direction::Upload => {
                    let meta = tokio::fs::symlink_metadata(&s).await?;
                    if meta.is_dir() {
                        out.push(Item { src: s.clone(), dst: d.clone(), is_dir: true, size: 0 });
                        let mut rd = tokio::fs::read_dir(&s).await?;
                        while let Some(e) = rd.next_entry().await? {
                            let name = e.file_name().to_string_lossy().into_owned();
                            stack.push((e.path().to_string_lossy().into_owned(), rjoin(&d, &name)?));
                        }
                    } else if meta.is_file() {
                        out.push(Item { src: s, dst: d, is_dir: false, size: meta.len() });
                    }
                    // Symlinks and special files are not followed.
                }
                Direction::Download => {
                    // Uses the protocol-agnostic stat/list surface so the same
                    // walk drives SFTP and FTP. Symlinks/other are not followed.
                    let entry = self.conn.stat(&s).await?;
                    match entry.kind {
                        EntryKind::Dir => {
                            out.push(Item { src: s.clone(), dst: d.clone(), is_dir: true, size: 0 });
                            for child in self.conn.list(&s).await?.entries {
                                if child.name == "." || child.name == ".." {
                                    continue;
                                }
                                crate::security::validation::validate_file_name(&child.name)?;
                                stack
                                    .push((child.path, Path::new(&d).join(&child.name).to_string_lossy().into_owned()));
                            }
                        }
                        EntryKind::File => out.push(Item { src: s, dst: d, is_dir: false, size: entry.size }),
                        _ => {}
                    }
                }
            }
        }
        // Parents before children.
        out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then(a.dst.len().cmp(&b.dst.len())));
        Ok(out)
    }

    async fn copy_file(
        &self,
        src: &str,
        dst: &str,
        size: u64,
        resume: bool,
        ctl: &mut watch::Receiver<Control>,
        progress: impl FnMut(u64, u64),
    ) -> AppResult<()> {
        match &*self.conn {
            RemoteConn::Sftp(conn) => self.copy_file_sftp(conn, src, dst, size, resume, ctl, progress).await,
            RemoteConn::Ftp(conn) => self.copy_file_ftp(conn, src, dst, ctl, progress).await,
            RemoteConn::S3(conn) => self.copy_file_s3(conn, src, dst, ctl, progress).await,
        }
    }

    /// SFTP copy with `.nxpart` staging and resume (append / REST).
    #[allow(clippy::too_many_arguments)]
    async fn copy_file_sftp(
        &self,
        conn: &Arc<SftpConn>,
        src: &str,
        dst: &str,
        size: u64,
        resume: bool,
        ctl: &mut watch::Receiver<Control>,
        mut progress: impl FnMut(u64, u64),
    ) -> AppResult<()> {
        let part = format!("{dst}{PART_SUFFIX}");
        let mut buf = vec![0u8; CHUNK];
        match self.direction {
            Direction::Upload => {
                let sftp = &conn.sftp;
                let offset = if resume {
                    sftp.metadata(part.clone()).await.ok().and_then(|m| m.size).filter(|s| *s <= size).unwrap_or(0)
                } else {
                    0
                };
                let mut r = tokio::fs::File::open(src).await?;
                r.seek(std::io::SeekFrom::Start(offset)).await?;
                let flags = if offset > 0 {
                    OpenFlags::WRITE | OpenFlags::APPEND
                } else {
                    OpenFlags::CREATE | OpenFlags::TRUNCATE | OpenFlags::WRITE
                };
                let mut w = sftp.open_with_flags(part.clone(), flags).await?;
                if offset > 0 {
                    w.seek(std::io::SeekFrom::Start(offset)).await?;
                }
                let mut done = offset;
                progress(done, 0);
                loop {
                    if let Err(e) = check_control(ctl).await {
                        let _ = w.shutdown().await;
                        if matches!(e, AppError::Cancelled) {
                            let _ = sftp.remove_file(part.clone()).await;
                        }
                        return Err(e);
                    }
                    let n = r.read(&mut buf).await?;
                    if n == 0 {
                        break;
                    }
                    w.write_all(&buf[..n]).await?;
                    done += n as u64;
                    progress(done, n as u64);
                }
                w.shutdown().await?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    if let Ok(m) = tokio::fs::metadata(src).await {
                        let attrs = russh_sftp::protocol::FileAttributes {
                            permissions: Some(m.permissions().mode() & 0o777),
                            ..Default::default()
                        };
                        let _ = sftp.set_metadata(part.clone(), attrs).await;
                    }
                }
                // Atomic replace when supported, otherwise remove then rename.
                if !sftp.posix_rename(part.clone(), dst).await.unwrap_or(false) {
                    if conn.exists(dst).await {
                        sftp.remove_file(dst).await?;
                    }
                    sftp.rename(part, dst).await?;
                }
            }
            Direction::Download => {
                let sftp = &conn.sftp;
                let offset = if resume {
                    tokio::fs::metadata(&part).await.ok().map(|m| m.len()).filter(|s| *s <= size).unwrap_or(0)
                } else {
                    0
                };
                let mut r = sftp.open(src).await?;
                if offset > 0 {
                    r.seek(std::io::SeekFrom::Start(offset)).await?;
                }
                let mut w = if offset > 0 {
                    tokio::fs::OpenOptions::new().append(true).open(&part).await?
                } else {
                    tokio::fs::File::create(&part).await?
                };
                let mut done = offset;
                progress(done, 0);
                loop {
                    if let Err(e) = check_control(ctl).await {
                        drop(w);
                        if matches!(e, AppError::Cancelled) {
                            let _ = tokio::fs::remove_file(&part).await;
                        }
                        return Err(e);
                    }
                    let n = r.read(&mut buf).await?;
                    if n == 0 {
                        break;
                    }
                    w.write_all(&buf[..n]).await?;
                    done += n as u64;
                    progress(done, n as u64);
                }
                w.flush().await?;
                w.sync_all().await?;
                drop(w);
                // rename() replaces on Unix; on Windows the target must go first.
                if tokio::fs::symlink_metadata(dst).await.is_ok() {
                    tokio::fs::remove_file(dst).await?;
                }
                tokio::fs::rename(&part, dst).await?;
            }
        }
        Ok(())
    }

    /// FTP copy. One data transfer at a time over the shared control
    /// connection, which is held for the whole copy. No resume (FTP `REST` is
    /// not used here); an interrupted transfer restarts from the beginning. The
    /// remote side still stages to `.nxpart` and renames into place.
    async fn copy_file_ftp(
        &self,
        conn: &Arc<FtpConn>,
        src: &str,
        dst: &str,
        ctl: &mut watch::Receiver<Control>,
        mut progress: impl FnMut(u64, u64),
    ) -> AppResult<()> {
        let mut buf = vec![0u8; CHUNK];
        let stream = conn.raw();
        let mut ftp = stream.lock().await;
        match self.direction {
            Direction::Upload => {
                let part = format!("{dst}{PART_SUFFIX}");
                let mut r = tokio::fs::File::open(src).await?;
                let mut data = ftp.put_with_stream(&part).await?;
                let mut done = 0u64;
                progress(0, 0);
                loop {
                    if let Err(e) = check_control(ctl).await {
                        let _ = ftp.abort(data).await;
                        if matches!(e, AppError::Cancelled) {
                            let _ = ftp.rm(&part).await;
                        }
                        return Err(e);
                    }
                    let n = r.read(&mut buf).await?;
                    if n == 0 {
                        break;
                    }
                    data.write_all(&buf[..n]).await?;
                    done += n as u64;
                    progress(done, n as u64);
                }
                data.finish().await?;
                // Move into place: drop any previous file first (ignored if absent).
                let _ = ftp.rm(dst).await;
                ftp.rename(part.as_str(), dst).await?;
            }
            Direction::Download => {
                let part = format!("{dst}{PART_SUFFIX}");
                let mut data = ftp.retr_as_stream(src).await?;
                let mut w = tokio::fs::File::create(&part).await?;
                let mut done = 0u64;
                progress(0, 0);
                loop {
                    if let Err(e) = check_control(ctl).await {
                        let _ = ftp.abort(data).await;
                        drop(w);
                        if matches!(e, AppError::Cancelled) {
                            let _ = tokio::fs::remove_file(&part).await;
                        }
                        return Err(e);
                    }
                    let n = data.read(&mut buf).await?;
                    if n == 0 {
                        break;
                    }
                    w.write_all(&buf[..n]).await?;
                    done += n as u64;
                    progress(done, n as u64);
                }
                data.finish().await?;
                w.flush().await?;
                w.sync_all().await?;
                drop(w);
                if tokio::fs::symlink_metadata(dst).await.is_ok() {
                    tokio::fs::remove_file(dst).await?;
                }
                tokio::fs::rename(&part, dst).await?;
            }
        }
        Ok(())
    }

    /// S3 copy. Uploads stream straight to the object (which appears atomically
    /// only once complete, so no `.nxpart` is needed); downloads stage to
    /// `.nxpart` and rename into place. S3 PUT has no resume, so a retried
    /// upload restarts from the beginning; pausing mid-upload is not possible
    /// (the check runs between read chunks, which S3 drives internally), so a
    /// pause takes effect only once the current object finishes.
    async fn copy_file_s3(
        &self,
        conn: &Arc<S3Conn>,
        src: &str,
        dst: &str,
        ctl: &mut watch::Receiver<Control>,
        mut progress: impl FnMut(u64, u64),
    ) -> AppResult<()> {
        match self.direction {
            Direction::Upload => {
                check_control(ctl).await?;
                let file = tokio::fs::File::open(src).await?;
                progress(0, 0);
                let mut reader = ProgressReader { inner: file, ctl: ctl.clone(), done: 0, progress: &mut progress };
                if let Err(e) = conn.put_object_stream(dst, &mut reader).await {
                    if *ctl.borrow() == Control::Cancel {
                        conn.delete_quiet(dst).await;
                        return Err(AppError::Cancelled);
                    }
                    return Err(e);
                }
            }
            Direction::Download => {
                use futures_util::StreamExt;
                let part = format!("{dst}{PART_SUFFIX}");
                let mut stream = conn.get_object_stream(src).await?;
                let mut w = tokio::fs::File::create(&part).await?;
                let mut done = 0u64;
                progress(0, 0);
                loop {
                    if let Err(e) = check_control(ctl).await {
                        drop(w);
                        if matches!(e, AppError::Cancelled) {
                            let _ = tokio::fs::remove_file(&part).await;
                        }
                        return Err(e);
                    }
                    match stream.next().await {
                        Some(Ok(chunk)) => {
                            w.write_all(&chunk).await?;
                            done += chunk.len() as u64;
                            progress(done, chunk.len() as u64);
                        }
                        Some(Err(e)) => {
                            drop(w);
                            let _ = tokio::fs::remove_file(&part).await;
                            return Err(e.into());
                        }
                        None => break,
                    }
                }
                w.flush().await?;
                w.sync_all().await?;
                drop(w);
                if tokio::fs::symlink_metadata(dst).await.is_ok() {
                    tokio::fs::remove_file(dst).await?;
                }
                tokio::fs::rename(&part, dst).await?;
            }
        }
        Ok(())
    }
}

/// Wraps a reader so an S3 upload reports progress and aborts on cancellation.
/// The cancel check is synchronous (no `await`), so it fits S3's internally
/// driven multipart read loop.
struct ProgressReader<R, F> {
    inner: R,
    ctl: watch::Receiver<Control>,
    progress: F,
    done: u64,
}

impl<R: AsyncRead + Unpin, F: FnMut(u64, u64) + Unpin> AsyncRead for ProgressReader<R, F> {
    fn poll_read(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        let this = self.get_mut();
        if *this.ctl.borrow() == Control::Cancel {
            return Poll::Ready(Err(std::io::Error::other("transfer cancelled")));
        }
        let before = buf.filled().len();
        match Pin::new(&mut this.inner).poll_read(cx, buf) {
            Poll::Ready(Ok(())) => {
                let n = (buf.filled().len() - before) as u64;
                if n > 0 {
                    this.done += n;
                    (this.progress)(this.done, n);
                }
                Poll::Ready(Ok(()))
            }
            other => other,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbered_names() {
        assert_eq!(numbered_name("a.txt", 1), "a (1).txt");
        assert_eq!(numbered_name("archive.tar.gz", 2), "archive.tar (2).gz");
        assert_eq!(numbered_name("Makefile", 3), "Makefile (3)");
        assert_eq!(numbered_name(".bashrc", 1), ".bashrc (1)");
    }
}
