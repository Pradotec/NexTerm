//! Transfer manager: queued uploads/downloads between the local machine and
//! an SFTP connection, with progress, pause, resume, cancel and retry.
//!
//! Files are written to `<name>.nxpart` and renamed into place once
//! complete, so an interrupted transfer never leaves a truncated file under
//! the real name, and a retry can resume from the partial file.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use russh_sftp::protocol::OpenFlags;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::sync::watch;

use crate::database::Db;
use crate::error::{AppError, AppResult};
use crate::filesystem::EntryKind;
use crate::ftp::FtpConn;
use crate::s3::S3Conn;
use crate::sftp::{rjoin, rname, RemoteConn, SftpConn};

mod gate;
mod ratelimit;
mod resume;

use gate::ConcurrencyGate;
use ratelimit::RateLimiter;
use resume::{ResumeStore, MAX_RECORD_AGE_SECS};

pub const PART_SUFFIX: &str = ".nxpart";
const CHUNK: usize = 256 * 1024;
/// Default number of copy jobs run at once when `transfer.maxConcurrent` is
/// unset. Overridable at runtime; see [`MIN_CONCURRENT`]/[`MAX_CONCURRENT_LIMIT`].
const MAX_CONCURRENT: usize = 3;
/// Clamp bounds for the configurable concurrency setting.
const MIN_CONCURRENT: u64 = 1;
const MAX_CONCURRENT_LIMIT: u64 = 16;
const MAX_ITEMS: usize = 200_000;
/// How many times one S3 multipart part is retried before the upload fails.
const S3_PART_MAX_RETRIES: u32 = 3;
/// Base backoff between S3 part retries (doubled each attempt).
const S3_RETRY_BASE_DELAY_MS: u64 = 500;

/// Reads `transfer.maxConcurrent` from a settings map, clamped to
/// `[MIN_CONCURRENT, MAX_CONCURRENT_LIMIT]`, defaulting to [`MAX_CONCURRENT`].
fn concurrency_from_settings(settings: &HashMap<String, serde_json::Value>) -> usize {
    settings
        .get("transfer.maxConcurrent")
        .and_then(|v| v.as_u64())
        .unwrap_or(MAX_CONCURRENT as u64)
        .clamp(MIN_CONCURRENT, MAX_CONCURRENT_LIMIT) as usize
}

/// Reads `transfer.maxBytesPerSec` (aggregate bandwidth cap in bytes/second)
/// from a settings map; `0` or unset means unlimited.
fn bandwidth_from_settings(settings: &HashMap<String, serde_json::Value>) -> u64 {
    settings.get("transfer.maxBytesPerSec").and_then(|v| v.as_u64()).unwrap_or(0)
}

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
    /// Integrity verification (SHA-256) was requested. Only honoured over SFTP.
    pub verify: bool,
    /// Verification result: `Some(true)` every transferred file matched,
    /// `Some(false)` a mismatch was found (the transfer is marked failed),
    /// `None` not verified (not requested, not yet run, or not an SFTP transfer).
    pub verified: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Control {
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
    /// Verify each file's SHA-256 after it is copied (SFTP only).
    verify: bool,
}

#[derive(Clone)]
pub struct TransferManager {
    jobs: Arc<Mutex<HashMap<String, Job>>>,
    order: Arc<Mutex<Vec<String>>>,
    subscriber: Arc<Mutex<Option<Channel<TransferInfo>>>>,
    /// Admission control for how many copy jobs run at once. Limit is refreshed
    /// from `transfer.maxConcurrent` as each job is scheduled.
    gate: Arc<ConcurrencyGate>,
    /// Shared bandwidth limiter across every active transfer. Rate is refreshed
    /// from `transfer.maxBytesPerSec` as each job is scheduled; `0` = unlimited.
    limiter: Arc<RateLimiter>,
    db: Option<Db>,
    /// Directory where S3 multipart resume records are persisted, set once from
    /// the app data dir by the command layer (see [`set_resume_dir`]). Until it is
    /// set, S3 multipart uploads run without cross-restart resume (safe default).
    ///
    /// [`set_resume_dir`]: TransferManager::set_resume_dir
    resume_dir: Arc<std::sync::OnceLock<PathBuf>>,
}

impl TransferManager {
    pub fn new(db: Option<Db>) -> Self {
        Self {
            jobs: Default::default(),
            order: Default::default(),
            subscriber: Default::default(),
            gate: Arc::new(ConcurrencyGate::new(MAX_CONCURRENT)),
            limiter: Arc::new(RateLimiter::new()),
            db,
            resume_dir: Default::default(),
        }
    }

    /// Points the S3 multipart resume store at a directory under the app data dir.
    /// Called from the command layer (which holds the data dir) rather than wired
    /// at construction, so the transfer layer never reaches into app setup. The
    /// first call wins and kicks off a one-off prune of stale records; later calls
    /// with the same path are harmless no-ops.
    pub fn set_resume_dir(&self, dir: PathBuf) {
        if self.resume_dir.set(dir).is_ok() {
            if let Some(store) = self.resume_store() {
                tauri::async_runtime::spawn(async move {
                    store.cleanup(MAX_RECORD_AGE_SECS).await;
                });
            }
        }
    }

    /// The resume store for the configured directory, or `None` until one is set.
    fn resume_store(&self) -> Option<Arc<ResumeStore>> {
        self.resume_dir.get().map(|dir| Arc::new(ResumeStore::new(dir.clone())))
    }

    /// Re-reads the concurrency and bandwidth settings and applies them to the
    /// shared gate and limiter. Called before each job is admitted, so changing a
    /// setting affects newly scheduled jobs (and, for concurrency, parked
    /// waiters when the limit is raised) while in-flight jobs continue untouched.
    async fn refresh_limits(&self) {
        let Some(db) = &self.db else { return };
        if let Ok(settings) = db.get_settings().await {
            self.gate.set_limit(concurrency_from_settings(&settings));
            self.limiter.set_rate(bandwidth_from_settings(&settings));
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
        verify: bool,
    ) -> AppResult<Vec<String>> {
        if sources.is_empty() {
            return Err(AppError::Validation("nothing to transfer".into()));
        }
        // Verification needs SHA-256 of the remote file; only the SFTP path can
        // do that (remote exec or read-back), so it is silently off elsewhere.
        let verify = verify && matches!(&*conn, RemoteConn::Sftp(_));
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
                verify,
                verified: None,
            };
            self.emit(&info);
            self.jobs
                .lock()
                .unwrap()
                .insert(id.clone(), Job { info, ctl, conn: conn.clone(), policy, plan: None, next: 0, verify });
            self.order.lock().unwrap().push(id.clone());
            self.spawn(id.clone(), false);
            ids.push(id);
        }
        Ok(ids)
    }

    fn spawn(&self, id: String, resume: bool) {
        let me = self.clone();
        tauri::async_runtime::spawn(async move {
            // Pick up the latest concurrency/bandwidth settings before queuing
            // for a slot, so a job scheduled after a settings change honours it.
            me.refresh_limits().await;
            let _permit = me.gate.acquire().await;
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
                        // A checksum mismatch is the one failure that records a
                        // definite "not verified"; other failures leave it unknown.
                        if i.verify && e.to_string().contains("checksum") {
                            i.verified = Some(false);
                        }
                    }
                }
            });
            if let (Some(db), Some(info)) = (&me.db, info) {
                let _ = db.record_transfer(&info).await;
                // Audit trail: record finished transfers (metadata only — never
                // file contents). Queued/paused/running are not terminal states.
                match info.status {
                    TransferStatus::Completed | TransferStatus::Failed => {
                        let verb = match info.direction {
                            Direction::Upload => "Uploaded",
                            Direction::Download => "Downloaded",
                        };
                        let status = if info.status == TransferStatus::Completed { "ok" } else { "error" };
                        let title = format!("{verb} {}", info.name);
                        let detail = match info.status {
                            TransferStatus::Completed => Some(format!("{} → {}", info.source, info.destination)),
                            _ => info.error.clone(),
                        };
                        let _ = db
                            .log_activity("transfer", Some(&info.session_id), &title, detail.as_deref(), status)
                            .await;
                    }
                    _ => {}
                }
            }
        });
    }

    async fn run(&self, id: &str, mut ctl: watch::Receiver<Control>, resume: bool) -> AppResult<()> {
        let (conn, direction, source, destination, policy, plan, start, verify) = {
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
                j.verify,
            )
        };
        let ep =
            Endpoints { conn: conn.clone(), direction, limiter: self.limiter.clone(), resume: self.resume_store() };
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
                // Verify integrity before counting the file done, so a mismatch
                // fails the transfer (the file is kept for inspection, not
                // deleted). Local/remote depend on direction.
                if verify {
                    self.update(id, |i| i.current_file = Some(format!("{} (verifying…)", item.src)));
                    let (local, remote) = match direction {
                        Direction::Upload => (item.src.clone(), dst.clone()),
                        Direction::Download => (dst.clone(), item.src.clone()),
                    };
                    ep.verify_file(&local, &remote, &mut ctl).await.map_err(|e| match e {
                        AppError::Cancelled => AppError::Cancelled,
                        other => AppError::Other(format!("checksum verification failed for '{}': {other}", item.src)),
                    })?;
                }
                self.update(id, |i| {
                    i.files_done += 1;
                    i.transferred_bytes = base + item.size;
                });
            }
            self.set_next(id, idx + 1);
        }
        if verify {
            self.update(id, |i| i.verified = Some(true));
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

    /// Computes a one-way sync plan (no changes) between a local and a remote
    /// directory, for the pre-sync confirmation. `direction` names which side is
    /// the source: Upload = local→remote, Download = remote→local.
    pub async fn sync_plan(
        &self,
        conn: Arc<RemoteConn>,
        direction: Direction,
        local_root: String,
        remote_root: String,
        mtime_tolerance: i64,
    ) -> AppResult<SyncSummary> {
        let (source, dest) = match direction {
            Direction::Upload => (
                walk_local(&crate::filesystem::require_absolute(&local_root)?).await?,
                walk_remote(&conn, &remote_root).await?,
            ),
            Direction::Download => (
                walk_remote(&conn, &remote_root).await?,
                walk_local(&crate::filesystem::require_absolute(&local_root)?).await?,
            ),
        };
        Ok(SyncSummary::from_plan(plan_sync(&source, &dest, mtime_tolerance)))
    }

    /// Runs a one-way sync: copies missing/changed files through a single
    /// transfer job (so progress/pause/cancel work), optionally deleting files
    /// that exist only on the destination. Deletion is opt-in and only ever
    /// touches files the walk saw as extraneous. Returns the driving transfer id
    /// plus counts.
    pub async fn sync_run(
        &self,
        conn: Arc<RemoteConn>,
        direction: Direction,
        local_root: String,
        remote_root: String,
        delete_extraneous: bool,
        mtime_tolerance: i64,
    ) -> AppResult<SyncRunResult> {
        let summary =
            self.sync_plan(conn.clone(), direction, local_root.clone(), remote_root.clone(), mtime_tolerance).await?;

        // Build the file plan (copies + updates) and the destination directories
        // they need.
        use std::collections::BTreeSet;
        let mut dir_rels: BTreeSet<String> = BTreeSet::new();
        let mut files: Vec<Item> = Vec::new();
        let mut total_bytes = 0u64;
        for it in &summary.items {
            if !matches!(it.action, SyncAction::Copy | SyncAction::Update) {
                continue;
            }
            for anc in ancestor_dirs(&it.rel) {
                dir_rels.insert(anc);
            }
            let (src, dst) = sync_paths(direction, &local_root, &remote_root, &it.rel)?;
            files.push(Item { src, dst, is_dir: false, size: it.size });
            total_bytes += it.size;
        }
        let files_total = files.len() as u64;

        // Delete extraneous files on the destination first (opt-in).
        let mut deleted = 0u64;
        if delete_extraneous {
            for it in &summary.items {
                if it.action != SyncAction::Extraneous {
                    continue;
                }
                let (_src, dst) = sync_paths(direction, &local_root, &remote_root, &it.rel)?;
                match direction {
                    Direction::Upload => conn.remove(&dst).await.map(|_| ())?,
                    Direction::Download => tokio::fs::remove_file(&dst).await?,
                }
                deleted += 1;
            }
        }

        let mut transfer_ids = Vec::new();
        if files_total > 0 {
            // Directories (parents first), then files.
            let mut plan: Vec<Item> = dir_rels
                .iter()
                .map(|rel| {
                    sync_paths(direction, &local_root, &remote_root, rel).map(|(src, dst)| Item {
                        src,
                        dst,
                        is_dir: true,
                        size: 0,
                    })
                })
                .collect::<AppResult<Vec<_>>>()?;
            plan.sort_by_key(|a| a.dst.len());
            plan.extend(files);

            let (source, destination) = match direction {
                Direction::Upload => (local_root.clone(), remote_root.clone()),
                Direction::Download => (remote_root.clone(), local_root.clone()),
            };
            transfer_ids.push(self.start_planned_job(
                conn,
                direction,
                source,
                destination,
                plan,
                total_bytes,
                files_total,
            ));
        }

        Ok(SyncRunResult { transfer_ids, deleted, to_copy: summary.to_copy, to_update: summary.to_update })
    }

    /// Computes a two-way sync plan (no changes) between a local and a remote
    /// directory, for the pre-sync confirmation and conflict review. Uses the
    /// pure [`plan_sync_bidi`] diff with no baseline (newer-wins, tie =
    /// conflict).
    pub async fn sync_plan_bidi(
        &self,
        conn: Arc<RemoteConn>,
        local_root: String,
        remote_root: String,
        mtime_tolerance: i64,
    ) -> AppResult<BidiSummary> {
        let local = walk_local(&crate::filesystem::require_absolute(&local_root)?).await?;
        let remote = walk_remote(&conn, &remote_root).await?;
        Ok(BidiSummary::from_plan(plan_sync_bidi(&local, &remote, None, mtime_tolerance)))
    }

    /// Runs a two-way sync: pushes local-only/newer files to the remote, pulls
    /// remote-only/newer files to the local side, and resolves each conflict per
    /// the caller's chosen [`ConflictResolution`] (defaulting to Skip for any
    /// conflict the caller did not resolve). **Never deletes anything** — a file
    /// missing on one side is copied there, and "keep both" copies each side's
    /// version to the other under a free name, so no data is lost. Copies run
    /// through the normal transfer queue (one upload job and/or one download job).
    pub async fn sync_run_bidi(
        &self,
        conn: Arc<RemoteConn>,
        local_root: String,
        remote_root: String,
        resolutions: HashMap<String, ConflictResolution>,
        mtime_tolerance: i64,
    ) -> AppResult<BidiRunResult> {
        use std::collections::BTreeSet;
        let local = walk_local(&crate::filesystem::require_absolute(&local_root)?).await?;
        let remote = walk_remote(&conn, &remote_root).await?;
        let plan = plan_sync_bidi(&local, &remote, None, mtime_tolerance);

        let mut up_files: Vec<Item> = Vec::new();
        let mut down_files: Vec<Item> = Vec::new();
        let mut up_dirs: BTreeSet<String> = BTreeSet::new();
        let mut down_dirs: BTreeSet<String> = BTreeSet::new();
        let (mut up_bytes, mut down_bytes) = (0u64, 0u64);
        let (mut pushed, mut pulled, mut conflicts, mut skipped) = (0u64, 0u64, 0u64, 0u64);

        // Endpoints used only to find a free name for "keep both" copies.
        let up_ep = Endpoints {
            conn: conn.clone(),
            direction: Direction::Upload,
            limiter: self.limiter.clone(),
            resume: self.resume_store(),
        };
        let down_ep = Endpoints {
            conn: conn.clone(),
            direction: Direction::Download,
            limiter: self.limiter.clone(),
            resume: self.resume_store(),
        };

        // Registers a local→remote copy of `rel` at `remote_dst` (its own name,
        // or a renamed one for keep-both), creating parent dirs on the remote.
        macro_rules! push_item {
            ($rel:expr, $dst:expr, $size:expr) => {{
                for anc in ancestor_dirs($rel) {
                    up_dirs.insert(anc);
                }
                up_files.push(Item { src: join_local(&local_root, $rel)?, dst: $dst, is_dir: false, size: $size });
                up_bytes += $size;
            }};
        }
        macro_rules! pull_item {
            ($rel:expr, $dst:expr, $size:expr) => {{
                for anc in ancestor_dirs($rel) {
                    down_dirs.insert(anc);
                }
                down_files.push(Item { src: join_remote(&remote_root, $rel)?, dst: $dst, is_dir: false, size: $size });
                down_bytes += $size;
            }};
        }

        for it in &plan {
            match it.action {
                BidiAction::Push => {
                    push_item!(&it.rel, join_remote(&remote_root, &it.rel)?, it.local_size.unwrap_or(0));
                    pushed += 1;
                }
                BidiAction::Pull => {
                    pull_item!(&it.rel, join_local(&local_root, &it.rel)?, it.remote_size.unwrap_or(0));
                    pulled += 1;
                }
                BidiAction::Skip => skipped += 1,
                BidiAction::Conflict => {
                    conflicts += 1;
                    match resolutions.get(&it.rel).copied().unwrap_or(ConflictResolution::Skip) {
                        ConflictResolution::Local => {
                            push_item!(&it.rel, join_remote(&remote_root, &it.rel)?, it.local_size.unwrap_or(0));
                        }
                        ConflictResolution::Remote => {
                            pull_item!(&it.rel, join_local(&local_root, &it.rel)?, it.remote_size.unwrap_or(0));
                        }
                        ConflictResolution::Both => {
                            // Keep both: the remote version lands next to the local
                            // one under a free name, and vice-versa. Nothing is
                            // overwritten, so neither side's data is lost.
                            let local_dst = down_ep.free_name(&join_local(&local_root, &it.rel)?).await?;
                            pull_item!(&it.rel, local_dst, it.remote_size.unwrap_or(0));
                            let remote_dst = up_ep.free_name(&join_remote(&remote_root, &it.rel)?).await?;
                            push_item!(&it.rel, remote_dst, it.local_size.unwrap_or(0));
                        }
                        ConflictResolution::Skip => {}
                    }
                }
            }
        }

        let mut transfer_ids = Vec::new();
        if !up_files.is_empty() {
            let mut plan: Vec<Item> = up_dirs
                .iter()
                .map(|rel| {
                    join_remote(&remote_root, rel).map(|dst| Item { src: String::new(), dst, is_dir: true, size: 0 })
                })
                .collect::<AppResult<Vec<_>>>()?;
            plan.sort_by_key(|a| a.dst.len());
            let files_total = up_files.len() as u64;
            plan.extend(up_files);
            transfer_ids.push(self.start_planned_job(
                conn.clone(),
                Direction::Upload,
                local_root.clone(),
                remote_root.clone(),
                plan,
                up_bytes,
                files_total,
            ));
        }
        if !down_files.is_empty() {
            let mut plan: Vec<Item> = down_dirs
                .iter()
                .map(|rel| {
                    join_local(&local_root, rel).map(|dst| Item { src: String::new(), dst, is_dir: true, size: 0 })
                })
                .collect::<AppResult<Vec<_>>>()?;
            plan.sort_by_key(|a| a.dst.len());
            let files_total = down_files.len() as u64;
            plan.extend(down_files);
            transfer_ids.push(self.start_planned_job(
                conn,
                Direction::Download,
                remote_root.clone(),
                local_root.clone(),
                plan,
                down_bytes,
                files_total,
            ));
        }

        Ok(BidiRunResult { transfer_ids, pushed, pulled, conflicts, skipped })
    }

    /// Starts a transfer job from a pre-built plan (used by sync). Conflicts are
    /// resolved with Replace so changed files are overwritten.
    #[allow(clippy::too_many_arguments)]
    fn start_planned_job(
        &self,
        conn: Arc<RemoteConn>,
        direction: Direction,
        source: String,
        destination: String,
        plan: Vec<Item>,
        total_bytes: u64,
        files_total: u64,
    ) -> String {
        let id = crate::models::new_id();
        let (ctl, _) = watch::channel(Control::Run);
        let name = match direction {
            Direction::Upload => format!("↑ {}", rname(&destination)),
            Direction::Download => {
                format!(
                    "↓ {}",
                    Path::new(&destination)
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_else(|| destination.clone())
                )
            }
        };
        let info = TransferInfo {
            id: id.clone(),
            sftp_id: conn.id().to_string(),
            session_id: conn.session_id().to_string(),
            direction,
            name,
            source,
            destination,
            total_bytes,
            transferred_bytes: 0,
            files_total,
            files_done: 0,
            files_skipped: 0,
            current_file: None,
            status: TransferStatus::Queued,
            error: None,
            speed: 0.0,
            started_at: None,
            finished_at: None,
            verify: false,
            verified: None,
        };
        self.emit(&info);
        self.jobs.lock().unwrap().insert(
            id.clone(),
            Job { info, ctl, conn, policy: ConflictPolicy::Replace, plan: Some(plan), next: 0, verify: false },
        );
        self.order.lock().unwrap().push(id.clone());
        self.spawn(id.clone(), false);
        id
    }
}

/// Streams a local file through SHA-256, returning lowercase hex. Cancellable
/// between chunks (so verifying a large file still responds to Cancel).
async fn hash_local_file(path: &str, ctl: &mut watch::Receiver<Control>) -> AppResult<String> {
    use sha2::{Digest, Sha256};
    let mut f = tokio::fs::File::open(path).await?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; CHUNK];
    loop {
        check_control(ctl).await?;
        let n = f.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex_encode(&hasher.finalize()))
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

/// Lowercase hex encoding of a byte slice (digests are small, no `hex` crate).
pub fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push(HEX[(b >> 4) as usize] as char);
        s.push(HEX[(b & 0x0f) as usize] as char);
    }
    s
}

/// Parses the first field of `sha256sum`/`shasum -a 256` output into a
/// lowercase 64-hex digest. The line looks like `<hex>  <path>` (two spaces for
/// binary mode, or a `*` marker); only the leading digest is trusted. Returns
/// `None` when the output is empty or the token is not a 64-char hex string.
pub fn parse_sha256sum(output: &str) -> Option<String> {
    let token = output.split_whitespace().next()?;
    // Some tools prefix the digest with `\` when the filename needs escaping.
    let token = token.strip_prefix('\\').unwrap_or(token);
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(token.to_ascii_lowercase())
}

/// Constant-ish comparison of two hex digests, case-insensitively.
pub fn checksums_match(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.eq_ignore_ascii_case(b)
}

// ------------------------------------------------------------- directory sync ---

/// What the sync planner decided for one path.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SyncAction {
    /// Missing on the destination.
    Copy,
    /// Present but a different size, or the source is newer.
    Update,
    /// Identical (same size, mtime within tolerance) — nothing to do.
    Skip,
    /// On the destination but not the source (candidate for deletion).
    Extraneous,
}

/// One file in a sync listing, keyed by its path relative to the sync root.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncEntry {
    pub rel: String,
    pub size: u64,
    /// Modification time in Unix seconds, when the endpoint reports one.
    pub mtime: Option<i64>,
}

/// A planned action for one relative path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPlanItem {
    pub rel: String,
    pub action: SyncAction,
    pub size: u64,
}

/// Pure one-way diff: compares two file listings by relative path and decides,
/// per file, whether it must be copied, updated, skipped, or is extraneous on
/// the destination. A file is updated when its size differs or the source is
/// newer than the destination by more than `mtime_tolerance` seconds (clock
/// skew / filesystem granularity). Entries are returned sorted by path so the
/// output is deterministic and easy to test.
pub fn plan_sync(source: &[SyncEntry], dest: &[SyncEntry], mtime_tolerance: i64) -> Vec<SyncPlanItem> {
    use std::collections::HashMap;
    let dest_by_rel: HashMap<&str, &SyncEntry> = dest.iter().map(|e| (e.rel.as_str(), e)).collect();
    let source_rels: std::collections::HashSet<&str> = source.iter().map(|e| e.rel.as_str()).collect();
    let mut out = Vec::new();
    for s in source {
        let action = match dest_by_rel.get(s.rel.as_str()) {
            None => SyncAction::Copy,
            Some(d) => {
                let size_differs = s.size != d.size;
                let newer = match (s.mtime, d.mtime) {
                    (Some(sm), Some(dm)) => sm > dm.saturating_add(mtime_tolerance),
                    // No mtime to compare: rely on size alone.
                    _ => false,
                };
                if size_differs || newer {
                    SyncAction::Update
                } else {
                    SyncAction::Skip
                }
            }
        };
        out.push(SyncPlanItem { rel: s.rel.clone(), action, size: s.size });
    }
    for d in dest {
        if !source_rels.contains(d.rel.as_str()) {
            out.push(SyncPlanItem { rel: d.rel.clone(), action: SyncAction::Extraneous, size: d.size });
        }
    }
    out.sort_by(|a, b| a.rel.cmp(&b.rel));
    out
}

/// Totals for a sync plan, shown in the pre-sync confirmation.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncSummary {
    pub to_copy: u64,
    pub to_update: u64,
    pub extraneous: u64,
    pub unchanged: u64,
    pub bytes: u64,
    pub items: Vec<SyncPlanItem>,
}

impl SyncSummary {
    fn from_plan(plan: Vec<SyncPlanItem>) -> Self {
        let mut s = SyncSummary::default();
        for it in &plan {
            match it.action {
                SyncAction::Copy => {
                    s.to_copy += 1;
                    s.bytes += it.size;
                }
                SyncAction::Update => {
                    s.to_update += 1;
                    s.bytes += it.size;
                }
                SyncAction::Skip => s.unchanged += 1,
                SyncAction::Extraneous => s.extraneous += 1,
            }
        }
        s.items = plan;
        s
    }
}

/// Outcome of running a directory sync.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncRunResult {
    /// Transfer id driving the copies/updates (empty when nothing to copy).
    pub transfer_ids: Vec<String>,
    pub deleted: u64,
    pub to_copy: u64,
    pub to_update: u64,
}

// ------------------------------------------------------ bidirectional sync ---

/// What a two-way sync decided for one path. **Never a delete:** two-way sync
/// only ever copies, so no file is lost on either side.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BidiAction {
    /// New or newer on the local side → copy local→remote.
    Push,
    /// New or newer on the remote side → copy remote→local.
    Pull,
    /// Both sides changed and the two differ → the user must resolve.
    Conflict,
    /// Already identical → nothing to do.
    Skip,
}

/// How the user chose to resolve one conflict.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConflictResolution {
    /// Keep the local version (push, overwriting the remote).
    Local,
    /// Keep the remote version (pull, overwriting the local).
    Remote,
    /// Keep both: copy each side's version to the other under a free name.
    Both,
    /// Leave the conflict untouched on both sides.
    Skip,
}

/// A planned two-way action for one relative path, with the size on each side
/// (for display and to size the copy).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BidiPlanItem {
    pub rel: String,
    pub action: BidiAction,
    pub local_size: Option<u64>,
    pub remote_size: Option<u64>,
}

/// Whether two entries differ in content, judged by size or by mtime beyond the
/// tolerance. With no mtime on one side, size alone decides.
fn entry_differs(a: &SyncEntry, b: &SyncEntry, tol: i64) -> bool {
    if a.size != b.size {
        return true;
    }
    match (a.mtime, b.mtime) {
        (Some(am), Some(bm)) => (am - bm).abs() > tol,
        _ => false,
    }
}

/// Pure two-way diff. Compares a `local` and a `remote` listing (by relative
/// path) and, when given, a `baseline` of the last known-synced state, and
/// decides per path whether to push (local→remote), pull (remote→local), flag a
/// conflict, or skip. **It never emits a delete** — a file present on only one
/// side is copied to the other — so two-way sync cannot lose data.
///
/// With a baseline, a side "changed" iff it differs from the baseline:
/// only-local changed → push; only-remote changed → pull; both changed (and the
/// two sides differ) → conflict; neither changed → skip.
///
/// Without a baseline, newer-wins by mtime: if one side is strictly newer (beyond
/// tolerance) it wins; if the two differ but neither is clearly newer (equal or
/// unknown mtimes) it is a conflict. Identical files always skip. Output is
/// sorted by relative path, so it is deterministic and easy to test.
pub fn plan_sync_bidi(
    local: &[SyncEntry],
    remote: &[SyncEntry],
    baseline: Option<&[SyncEntry]>,
    mtime_tolerance: i64,
) -> Vec<BidiPlanItem> {
    use std::collections::{BTreeSet, HashMap};
    let local_by: HashMap<&str, &SyncEntry> = local.iter().map(|e| (e.rel.as_str(), e)).collect();
    let remote_by: HashMap<&str, &SyncEntry> = remote.iter().map(|e| (e.rel.as_str(), e)).collect();
    let base_by: HashMap<&str, &SyncEntry> = baseline.into_iter().flatten().map(|e| (e.rel.as_str(), e)).collect();
    let rels: BTreeSet<&str> = local_by.keys().chain(remote_by.keys()).copied().collect();

    let mut out = Vec::new();
    for rel in rels {
        let l = local_by.get(rel).copied();
        let r = remote_by.get(rel).copied();
        let (action, local_size, remote_size) = match (l, r) {
            (Some(l), None) => (BidiAction::Push, Some(l.size), None),
            (None, Some(r)) => (BidiAction::Pull, None, Some(r.size)),
            (Some(l), Some(r)) => {
                let action = if !entry_differs(l, r, mtime_tolerance) {
                    BidiAction::Skip
                } else if let Some(b) = base_by.get(rel).copied() {
                    match (entry_differs(l, b, mtime_tolerance), entry_differs(r, b, mtime_tolerance)) {
                        (true, true) => BidiAction::Conflict,
                        (true, false) => BidiAction::Push,
                        (false, true) => BidiAction::Pull,
                        // The two differ yet neither moved vs the baseline: the
                        // baseline is stale, so refuse to pick a winner.
                        (false, false) => BidiAction::Conflict,
                    }
                } else {
                    match (l.mtime, r.mtime) {
                        (Some(lm), Some(rm)) if lm > rm.saturating_add(mtime_tolerance) => BidiAction::Push,
                        (Some(lm), Some(rm)) if rm > lm.saturating_add(mtime_tolerance) => BidiAction::Pull,
                        _ => BidiAction::Conflict,
                    }
                };
                (action, Some(l.size), Some(r.size))
            }
            (None, None) => continue, // impossible: rel came from one of the maps
        };
        out.push(BidiPlanItem { rel: rel.to_string(), action, local_size, remote_size });
    }
    out
}

/// Totals for a two-way sync plan, shown in the pre-sync confirmation.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BidiSummary {
    pub push: u64,
    pub pull: u64,
    pub conflicts: u64,
    pub unchanged: u64,
    pub bytes: u64,
    pub items: Vec<BidiPlanItem>,
}

impl BidiSummary {
    fn from_plan(plan: Vec<BidiPlanItem>) -> Self {
        let mut s = BidiSummary::default();
        for it in &plan {
            match it.action {
                BidiAction::Push => {
                    s.push += 1;
                    s.bytes += it.local_size.unwrap_or(0);
                }
                BidiAction::Pull => {
                    s.pull += 1;
                    s.bytes += it.remote_size.unwrap_or(0);
                }
                BidiAction::Conflict => s.conflicts += 1,
                BidiAction::Skip => s.unchanged += 1,
            }
        }
        s.items = plan;
        s
    }
}

/// Outcome of running a two-way sync.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BidiRunResult {
    pub transfer_ids: Vec<String>,
    pub pushed: u64,
    pub pulled: u64,
    pub conflicts: u64,
    pub skipped: u64,
}

const MAX_SYNC_DEPTH: usize = 64;

/// Every strict ancestor directory of a relative path, shallowest first.
/// `a/b/c.txt` → `["a", "a/b"]`.
fn ancestor_dirs(rel: &str) -> Vec<String> {
    let parts: Vec<&str> = rel.split('/').collect();
    (1..parts.len()).map(|i| parts[..i].join("/")).collect()
}

/// Joins a relative sync path onto a local root, rejecting any `.`/`..`/empty
/// component (the walk never produces these; this is defence in depth).
fn join_local(root: &str, rel: &str) -> AppResult<String> {
    let mut p = PathBuf::from(root);
    for part in rel.split('/') {
        if part.is_empty() || part == "." || part == ".." {
            return Err(AppError::Validation(format!("unsafe sync path '{rel}'")));
        }
        p.push(part);
    }
    Ok(p.to_string_lossy().into_owned())
}

/// Joins a relative sync path onto a remote root, component by component
/// (each is validated by `rjoin`).
fn join_remote(root: &str, rel: &str) -> AppResult<String> {
    let mut p = root.to_string();
    for part in rel.split('/') {
        p = rjoin(&p, part)?;
    }
    Ok(p)
}

/// Resolves a relative path to its (source, destination) absolute paths for the
/// given direction. Upload copies local→remote, Download remote→local.
fn sync_paths(direction: Direction, local_root: &str, remote_root: &str, rel: &str) -> AppResult<(String, String)> {
    let local = join_local(local_root, rel)?;
    let remote = join_remote(remote_root, rel)?;
    Ok(match direction {
        Direction::Upload => (local, remote),
        Direction::Download => (remote, local),
    })
}

/// Walks a local directory tree into relative file entries. Symlinks are not
/// followed (so there are no loops); depth and item count are capped.
async fn walk_local(root: &Path) -> AppResult<Vec<SyncEntry>> {
    use std::time::UNIX_EPOCH;
    let mut files = Vec::new();
    let mut stack = vec![(root.to_path_buf(), String::new(), 0usize)];
    while let Some((dir, prefix, depth)) = stack.pop() {
        if depth > MAX_SYNC_DEPTH {
            return Err(AppError::Validation("sync tree is too deep".into()));
        }
        let mut rd = tokio::fs::read_dir(&dir).await?;
        while let Some(e) = rd.next_entry().await? {
            if files.len() > MAX_ITEMS {
                return Err(AppError::Validation("too many files to sync".into()));
            }
            let meta = tokio::fs::symlink_metadata(e.path()).await?;
            if meta.file_type().is_symlink() {
                continue;
            }
            let name = e.file_name().to_string_lossy().into_owned();
            let rel = if prefix.is_empty() { name } else { format!("{prefix}/{name}") };
            if meta.is_dir() {
                stack.push((e.path(), rel, depth + 1));
            } else if meta.is_file() {
                let mtime =
                    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64);
                files.push(SyncEntry { rel, size: meta.len(), mtime });
            }
        }
    }
    Ok(files)
}

/// Walks a remote directory tree into relative file entries. Symlinks and other
/// special files are skipped; depth and item count are capped.
async fn walk_remote(conn: &RemoteConn, root: &str) -> AppResult<Vec<SyncEntry>> {
    let mut files = Vec::new();
    let mut stack = vec![(root.to_string(), String::new(), 0usize)];
    while let Some((dir, prefix, depth)) = stack.pop() {
        if depth > MAX_SYNC_DEPTH {
            return Err(AppError::Validation("sync tree is too deep".into()));
        }
        let listing = conn.list(&dir).await?;
        for child in listing.entries {
            if child.name == "." || child.name == ".." {
                continue;
            }
            if files.len() > MAX_ITEMS {
                return Err(AppError::Validation("too many files to sync".into()));
            }
            let rel = if prefix.is_empty() { child.name.clone() } else { format!("{prefix}/{}", child.name) };
            match child.kind {
                EntryKind::Dir => stack.push((child.path, rel, depth + 1)),
                EntryKind::File => files.push(SyncEntry { rel, size: child.size, mtime: child.modified }),
                // Symlinks and special files are not mirrored.
                _ => {}
            }
        }
    }
    Ok(files)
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
    /// Shared global bandwidth limiter (unlimited when the cap is 0).
    limiter: Arc<RateLimiter>,
    /// Persistence for S3 multipart resume, when configured (see
    /// [`TransferManager::set_resume_dir`]). `None` disables cross-restart resume.
    resume: Option<Arc<ResumeStore>>,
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

    /// Verifies that the local and remote copies of a file have the same
    /// SHA-256. Only meaningful over SFTP (the only endpoint that can hash the
    /// remote side); other endpoints return Ok without checking. The file is
    /// never deleted on mismatch — the caller fails the transfer and keeps it.
    async fn verify_file(&self, local: &str, remote: &str, ctl: &mut watch::Receiver<Control>) -> AppResult<()> {
        let RemoteConn::Sftp(conn) = &*self.conn else {
            return Ok(());
        };
        check_control(ctl).await?;
        let local_hash = hash_local_file(local, ctl).await?;
        check_control(ctl).await?;
        let remote_hash = conn.remote_sha256(remote).await?;
        if !checksums_match(&local_hash, &remote_hash) {
            return Err(AppError::Other(format!(
                "checksum mismatch (local {} ≠ remote {}) — the file was kept so it can be inspected",
                &local_hash[..local_hash.len().min(16)],
                &remote_hash[..remote_hash.len().min(16)]
            )));
        }
        Ok(())
    }

    /// Reads `len` bytes starting at `offset` from an open local file into a
    /// fresh buffer, throttled to the shared bandwidth cap (per [`CHUNK`]) and
    /// responsive to pause/cancel. Used to build S3 upload bodies so the read
    /// side — and therefore the overall S3 upload throughput — honours the cap.
    async fn read_range_throttled(
        &self,
        file: &mut tokio::fs::File,
        offset: u64,
        len: u64,
        ctl: &mut watch::Receiver<Control>,
    ) -> AppResult<Vec<u8>> {
        file.seek(std::io::SeekFrom::Start(offset)).await?;
        let mut buf = vec![0u8; len as usize];
        let mut read = 0usize;
        while read < buf.len() {
            check_control(ctl).await?;
            let want = CHUNK.min(buf.len() - read);
            let n = file.read(&mut buf[read..read + want]).await?;
            if n == 0 {
                break; // Source shorter than expected: send what we have.
            }
            read += n;
            // Throttle to the shared bandwidth cap (no-op when unlimited).
            self.limiter.acquire(n as u64, ctl).await?;
        }
        buf.truncate(read);
        Ok(buf)
    }

    /// Reads one multipart part from disk (throttled, cancellable) and uploads it,
    /// retrying a few times with exponential backoff on transient failure. The
    /// backoff waits are themselves cancellable. The caller aborts the whole
    /// multipart upload if this returns an error.
    async fn upload_s3_part(
        &self,
        conn: &Arc<S3Conn>,
        file: &mut tokio::fs::File,
        dst: &str,
        upload_id: &str,
        spec: &crate::s3::PartSpec,
        ctl: &mut watch::Receiver<Control>,
    ) -> AppResult<crate::s3::S3Part> {
        let buf = self.read_range_throttled(file, spec.offset, spec.len, ctl).await?;
        let mut attempt: u32 = 0;
        loop {
            check_control(ctl).await?;
            match conn.upload_part(dst, upload_id, spec.part_number, buf.clone()).await {
                Ok(part) => return Ok(part),
                Err(e) => {
                    attempt += 1;
                    if attempt >= S3_PART_MAX_RETRIES {
                        return Err(e);
                    }
                    // Exponential backoff, interrupted at once by pause/cancel.
                    let delay = Duration::from_millis(S3_RETRY_BASE_DELAY_MS << (attempt - 1));
                    tokio::select! {
                        _ = tokio::time::sleep(delay) => {}
                        changed = ctl.changed() => {
                            if changed.is_err() {
                                return Err(AppError::Cancelled);
                            }
                        }
                    }
                    if *ctl.borrow() == Control::Cancel {
                        return Err(AppError::Cancelled);
                    }
                }
            }
        }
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
                    // Throttle to the shared bandwidth cap (no-op when unlimited).
                    if let Err(e) = self.limiter.acquire(n as u64, ctl).await {
                        let _ = w.shutdown().await;
                        if matches!(e, AppError::Cancelled) {
                            let _ = sftp.remove_file(part.clone()).await;
                        }
                        return Err(e);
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
                    // Throttle to the shared bandwidth cap (no-op when unlimited).
                    if let Err(e) = self.limiter.acquire(n as u64, ctl).await {
                        drop(w);
                        if matches!(e, AppError::Cancelled) {
                            let _ = tokio::fs::remove_file(&part).await;
                        }
                        return Err(e);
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
                    // Throttle to the shared bandwidth cap (no-op when unlimited).
                    if let Err(e) = self.limiter.acquire(n as u64, ctl).await {
                        let _ = ftp.abort(data).await;
                        if matches!(e, AppError::Cancelled) {
                            let _ = ftp.rm(&part).await;
                        }
                        return Err(e);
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
                    // Throttle to the shared bandwidth cap (no-op when unlimited).
                    if let Err(e) = self.limiter.acquire(n as u64, ctl).await {
                        let _ = ftp.abort(data).await;
                        drop(w);
                        if matches!(e, AppError::Cancelled) {
                            let _ = tokio::fs::remove_file(&part).await;
                        }
                        return Err(e);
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

    /// Loads a resumable multipart upload for `(src, dst)`, if one can be reused.
    /// Returns `None` (and, best-effort, discards the stale record and aborts the
    /// orphaned remote upload) when there is no record, the schema/file identity or
    /// part layout no longer matches, or the upload id is no longer live on the
    /// server (`NoSuchUpload` / a list error). Never fails the transfer: a problem
    /// talking to the store or the server just means "start fresh".
    async fn load_resumable_record(
        &self,
        conn: &Arc<S3Conn>,
        src: &str,
        dst: &str,
        meta: &resume::FileMeta,
        part_size: u64,
        total_size: u64,
    ) -> Option<resume::ResumeRecord> {
        let store = self.resume.as_ref()?;
        let rec = store.load(dst, src).await?;
        // Schema + file identity, then the exact part layout we would plan now.
        if !resume::resume_is_valid(&rec, meta) || rec.part_size != part_size || rec.total_size != total_size {
            if !rec.upload_id.is_empty() {
                conn.abort_multipart(dst, &rec.upload_id).await;
            }
            store.delete(dst, src).await;
            return None;
        }
        // The upload must still be in progress on the server to reuse its parts.
        match conn.multipart_upload_exists(dst, &rec.upload_id).await {
            Ok(true) => Some(rec),
            _ => {
                conn.abort_multipart(dst, &rec.upload_id).await;
                store.delete(dst, src).await;
                None
            }
        }
    }

    /// Multipart S3 upload with cross-restart resume. Reuses a persisted upload id
    /// and its completed parts when one is valid (see [`load_resumable_record`]),
    /// uploads only the missing parts (throttled + retried), persists the record
    /// after every part, then completes and deletes the record. On explicit cancel
    /// the remote upload is aborted and the record deleted; on any other error the
    /// record and remote upload are left in place so a retry — or the next app
    /// launch — can resume from where this stopped.
    ///
    /// [`load_resumable_record`]: Endpoints::load_resumable_record
    #[allow(clippy::too_many_arguments)]
    async fn copy_file_s3_multipart(
        &self,
        conn: &Arc<S3Conn>,
        src: &str,
        dst: &str,
        size: u64,
        file: &mut tokio::fs::File,
        ctl: &mut watch::Receiver<Control>,
        progress: &mut impl FnMut(u64, u64),
    ) -> AppResult<()> {
        let part_size = crate::s3::choose_part_size(size, crate::s3::S3_PART_SIZE);
        let specs = crate::s3::plan_parts(size, part_size);
        let meta = resume::FileMeta::of(src).await;

        // Reuse a prior upload when possible, else start a fresh one.
        let resumed = self.load_resumable_record(conn, src, dst, &meta, part_size, size).await;
        let (upload_id, mut completed): (String, Vec<crate::s3::S3Part>) = match resumed {
            Some(rec) => {
                let parts = rec
                    .parts
                    .into_iter()
                    .map(|p| crate::s3::S3Part { part_number: p.part_number, etag: p.etag })
                    .collect();
                (rec.upload_id, parts)
            }
            None => (conn.initiate_multipart(dst, "application/octet-stream").await?, Vec::new()),
        };

        // Persist the (possibly fresh) record before uploading any new part, so a
        // crash right after this still leaves a resumable upload.
        let mut record = resume::ResumeRecord::new(dst, src, &meta, &upload_id, part_size, size);
        record.parts = completed
            .iter()
            .map(|p| resume::CompletedPart { part_number: p.part_number, etag: p.etag.clone() })
            .collect();
        if let Some(store) = &self.resume {
            let _ = store.save(&record).await;
        }

        // Count already-done bytes so progress reflects the resumed portion.
        let done_nums: std::collections::HashSet<u32> = completed.iter().map(|p| p.part_number).collect();
        let mut done: u64 = specs.iter().filter(|s| done_nums.contains(&s.part_number)).map(|s| s.len).sum();
        progress(done, 0);

        for spec in resume::parts_to_upload(&specs, &record.parts) {
            match self.upload_s3_part(conn, file, dst, &upload_id, &spec, ctl).await {
                Ok(part) => {
                    done += spec.len;
                    progress(done, spec.len);
                    record.parts.push(resume::CompletedPart { part_number: part.part_number, etag: part.etag.clone() });
                    completed.push(part);
                    // Persist incrementally (atomic temp+rename) after each part.
                    if let Some(store) = &self.resume {
                        let _ = store.save(&record).await;
                    }
                }
                Err(e) => {
                    // Explicit cancel always tears the remote upload down and
                    // forgets it. For any other error, keep the upload + record so
                    // a retry or the next app launch can resume — but only when a
                    // resume store is configured; with resume off, fall back to the
                    // previous behaviour and abort so no orphaned parts linger.
                    match &self.resume {
                        Some(store) if !matches!(e, AppError::Cancelled) => {
                            let _ = store; // record already persisted; leave it.
                        }
                        store => {
                            conn.abort_multipart(dst, &upload_id).await;
                            if let Some(store) = store {
                                store.delete(dst, src).await;
                            }
                        }
                    }
                    return Err(e);
                }
            }
        }

        // Completion failure: keep the record (and the remote upload) when resume
        // is on so it can be retried; otherwise abort to avoid orphaned parts.
        if let Err(e) = conn.complete_multipart(dst, &upload_id, completed).await {
            if self.resume.is_none() {
                conn.abort_multipart(dst, &upload_id).await;
            }
            return Err(e);
        }
        if let Some(store) = &self.resume {
            store.delete(dst, src).await;
        }
        Ok(())
    }

    /// S3 copy. Uploads appear atomically only once complete, so no `.nxpart` is
    /// needed; downloads stage to `.nxpart` and rename into place.
    ///
    /// Uploads larger than [`crate::s3::S3_MULTIPART_THRESHOLD`] use a multipart
    /// upload: the object is split into fixed-size parts (see
    /// [`crate::s3::plan_parts`]), each part is read from disk under the shared
    /// bandwidth cap and uploaded with a few retries on transient failure, then
    /// the parts are assembled on completion. Smaller objects are read fully
    /// (also throttled) and sent in a single `PUT`. Both paths therefore honour
    /// the global bandwidth limiter, which was previously bypassed on S3 upload.
    ///
    /// Pause/cancel are checked between parts and between the read chunks within a
    /// part, so they take effect promptly; on explicit cancel the multipart upload
    /// is aborted so no orphaned parts are left behind. When a resume store is
    /// configured, an in-progress multipart upload is recorded (upload id + part
    /// size + source identity + completed parts) and rewritten after each part, so
    /// an upload interrupted by an app restart resumes from its completed parts
    /// instead of re-sending the whole object; see [`copy_file_s3_multipart`]. The
    /// destination still only ever sees the final object (parts assemble on
    /// completion).
    ///
    /// [`copy_file_s3_multipart`]: Endpoints::copy_file_s3_multipart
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
                let size = tokio::fs::metadata(src).await?.len();
                let mut file = tokio::fs::File::open(src).await?;
                progress(0, 0);
                if size <= crate::s3::S3_MULTIPART_THRESHOLD {
                    // Small object: read it fully (throttled + cancellable), then
                    // one PUT.
                    let buf = self.read_range_throttled(&mut file, 0, size, ctl).await?;
                    if let Err(e) = conn.put_object_bytes(dst, &buf).await {
                        if *ctl.borrow() == Control::Cancel {
                            conn.delete_quiet(dst).await;
                            return Err(AppError::Cancelled);
                        }
                        return Err(e);
                    }
                    progress(size, size);
                } else {
                    self.copy_file_s3_multipart(conn, src, dst, size, &mut file, ctl, &mut progress).await?;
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
                            // Throttle to the shared bandwidth cap (no-op when unlimited).
                            if let Err(e) = self.limiter.acquire(chunk.len() as u64, ctl).await {
                                drop(w);
                                if matches!(e, AppError::Cancelled) {
                                    let _ = tokio::fs::remove_file(&part).await;
                                }
                                return Err(e);
                            }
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

    #[test]
    fn hex_encoding() {
        assert_eq!(hex_encode(&[0x00, 0x0f, 0xa0, 0xff]), "000fa0ff");
        assert_eq!(hex_encode(&[]), "");
    }

    #[test]
    fn parses_sha256sum_output() {
        let hex = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
        // GNU coreutils: "<hex>  <path>" (two spaces / text mode).
        assert_eq!(parse_sha256sum(&format!("{hex}  /etc/hostname\n")).as_deref(), Some(hex));
        // Binary-mode marker.
        assert_eq!(parse_sha256sum(&format!("{hex} *file.bin")).as_deref(), Some(hex));
        // BSD shasum, uppercase, leading spaces: normalised to lowercase.
        assert_eq!(parse_sha256sum(&format!("  {}  x", hex.to_uppercase())).as_deref(), Some(hex));
        // Escaped-filename form prefixes the line with a backslash.
        assert_eq!(parse_sha256sum(&format!("\\{hex}  weird\\nname")).as_deref(), Some(hex));
        // Rejected: empty, short, non-hex, error text.
        assert_eq!(parse_sha256sum(""), None);
        assert_eq!(parse_sha256sum("sha256sum: missing: No such file"), None);
        assert_eq!(parse_sha256sum("abc  file"), None);
        assert_eq!(parse_sha256sum(&format!("{}z  file", &hex[..63])), None);
    }

    #[test]
    fn checksum_comparison() {
        let a = "abc123";
        assert!(checksums_match(a, a));
        assert!(checksums_match("ABC123", "abc123"));
        assert!(!checksums_match("abc123", "abc124"));
        assert!(!checksums_match("abc", "abc123"));
    }

    #[test]
    fn ancestor_dir_list() {
        assert_eq!(ancestor_dirs("c.txt"), Vec::<String>::new());
        assert_eq!(ancestor_dirs("a/b/c.txt"), vec!["a".to_string(), "a/b".to_string()]);
    }

    fn entry(rel: &str, size: u64, mtime: i64) -> SyncEntry {
        SyncEntry { rel: rel.into(), size, mtime: Some(mtime) }
    }

    #[test]
    fn sync_plan_classifies_every_case() {
        let source = vec![
            entry("same.txt", 10, 1000),       // identical -> skip
            entry("bigger.txt", 20, 1000),     // size differs -> update
            entry("newer.txt", 10, 2000),      // source newer -> update
            entry("within_tol.txt", 10, 1001), // 1s newer, tol 2 -> skip
            entry("new.txt", 5, 1000),         // missing on dest -> copy
        ];
        let dest = vec![
            entry("same.txt", 10, 1000),
            entry("bigger.txt", 10, 1000),
            entry("newer.txt", 10, 1000),
            entry("within_tol.txt", 10, 1000),
            entry("gone.txt", 7, 1000), // only on dest -> extraneous
        ];
        let plan = plan_sync(&source, &dest, 2);
        let by = |rel: &str| plan.iter().find(|p| p.rel == rel).unwrap().action;
        assert_eq!(by("same.txt"), SyncAction::Skip);
        assert_eq!(by("bigger.txt"), SyncAction::Update);
        assert_eq!(by("newer.txt"), SyncAction::Update);
        assert_eq!(by("within_tol.txt"), SyncAction::Skip);
        assert_eq!(by("new.txt"), SyncAction::Copy);
        assert_eq!(by("gone.txt"), SyncAction::Extraneous);
        // Deterministic ordering by relative path.
        let rels: Vec<&str> = plan.iter().map(|p| p.rel.as_str()).collect();
        let mut sorted = rels.clone();
        sorted.sort();
        assert_eq!(rels, sorted);

        let summary = SyncSummary::from_plan(plan);
        assert_eq!((summary.to_copy, summary.to_update, summary.unchanged, summary.extraneous), (1, 2, 2, 1));
        assert_eq!(summary.bytes, 5 + 20 + 10); // copy + two updates
    }

    #[test]
    fn sync_plan_without_mtimes_uses_size_only() {
        let source = vec![SyncEntry { rel: "a".into(), size: 1, mtime: None }];
        let dest = vec![SyncEntry { rel: "a".into(), size: 1, mtime: None }];
        assert_eq!(plan_sync(&source, &dest, 2)[0].action, SyncAction::Skip);
        let dest2 = vec![SyncEntry { rel: "a".into(), size: 2, mtime: None }];
        assert_eq!(plan_sync(&source, &dest2, 2)[0].action, SyncAction::Update);
    }

    #[test]
    fn bidi_plan_with_baseline_covers_every_case() {
        // Baseline = last-synced state; both sides started equal to it.
        let baseline = vec![
            entry("only_local_changed.txt", 10, 1000),
            entry("only_remote_changed.txt", 10, 1000),
            entry("both_same.txt", 10, 1000),
            entry("both_changed.txt", 10, 1000),
            entry("identical.txt", 10, 1000),
        ];
        let local = vec![
            entry("only_local_changed.txt", 20, 2000),  // local moved → push
            entry("only_remote_changed.txt", 10, 1000), // unchanged
            entry("both_same.txt", 10, 1000),
            entry("both_changed.txt", 20, 2000), // both moved, differ → conflict
            entry("identical.txt", 10, 1000),
        ];
        let remote = vec![
            entry("only_local_changed.txt", 10, 1000),  // unchanged
            entry("only_remote_changed.txt", 30, 3000), // remote moved → pull
            entry("both_same.txt", 10, 1000),
            entry("both_changed.txt", 30, 3000), // both moved, differ → conflict
            entry("identical.txt", 10, 1000),
        ];
        let plan = plan_sync_bidi(&local, &remote, Some(&baseline), 2);
        let by = |rel: &str| plan.iter().find(|p| p.rel == rel).unwrap().action;
        assert_eq!(by("only_local_changed.txt"), BidiAction::Push);
        assert_eq!(by("only_remote_changed.txt"), BidiAction::Pull);
        assert_eq!(by("both_same.txt"), BidiAction::Skip);
        assert_eq!(by("both_changed.txt"), BidiAction::Conflict);
        assert_eq!(by("identical.txt"), BidiAction::Skip);
        // Deterministic ordering by relative path.
        let rels: Vec<&str> = plan.iter().map(|p| p.rel.as_str()).collect();
        let mut sorted = rels.clone();
        sorted.sort();
        assert_eq!(rels, sorted);

        let s = BidiSummary::from_plan(plan);
        assert_eq!((s.push, s.pull, s.conflicts, s.unchanged), (1, 1, 1, 2));
        assert_eq!(s.bytes, 20 + 30); // pushed local size + pulled remote size
    }

    #[test]
    fn bidi_plan_one_side_only_is_copied_never_deleted() {
        let local = vec![entry("local_only.txt", 5, 1000)];
        let remote = vec![entry("remote_only.txt", 7, 1000)];
        let plan = plan_sync_bidi(&local, &remote, None, 2);
        let by = |rel: &str| plan.iter().find(|p| p.rel == rel).unwrap().action;
        assert_eq!(by("local_only.txt"), BidiAction::Push);
        assert_eq!(by("remote_only.txt"), BidiAction::Pull);
        // No action is ever a delete.
        assert!(plan.iter().all(|p| p.action != BidiAction::Conflict));
    }

    #[test]
    fn bidi_plan_without_baseline_is_newer_wins_with_conflict_on_tie() {
        // Local strictly newer → push; remote strictly newer → pull.
        let local = vec![entry("a", 10, 2000), entry("b", 10, 1000), entry("c", 10, 1000)];
        let remote = vec![entry("a", 10, 1000), entry("b", 10, 2000), entry("c", 20, 1000)];
        let plan = plan_sync_bidi(&local, &remote, None, 2);
        let by = |rel: &str| plan.iter().find(|p| p.rel == rel).unwrap().action;
        assert_eq!(by("a"), BidiAction::Push);
        assert_eq!(by("b"), BidiAction::Pull);
        // Same mtime but different size → cannot pick a winner → conflict.
        assert_eq!(by("c"), BidiAction::Conflict);
    }

    #[test]
    fn bidi_plan_identical_always_skips() {
        let local = vec![entry("x", 42, 1234)];
        let remote = vec![entry("x", 42, 1234)];
        assert_eq!(plan_sync_bidi(&local, &remote, None, 2)[0].action, BidiAction::Skip);
    }
}
