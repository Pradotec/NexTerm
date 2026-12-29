//! Crash/restart resume for S3 multipart uploads.
//!
//! When a multipart upload starts, a small JSON record is written describing the
//! upload: the server-side `upload_id`, the chosen part size, the identity of the
//! local source file (path + size + mtime), the remote destination, and the parts
//! that have finished (their number + ETag). The record is rewritten (atomically)
//! after every part completes, so an upload interrupted by an app restart — or a
//! crash — can be picked up where it left off instead of re-sending every part.
//!
//! Records live in a single directory (see [`ResumeStore`]) so the set can be
//! pruned; a corrupt or partial record is always treated as "no record" and never
//! panics. Nothing here logs secrets: only sizes, times, ETags and the object
//! path are stored, never credentials.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::s3::PartSpec;

/// On-disk schema version. A record written by a different version is treated as
/// no record (and pruned), so the format can change without ever mis-reading an
/// old file.
pub const RECORD_VERSION: u32 = 1;

/// Identity of the local source file. Size + mtime (epoch seconds) is the same
/// cheap "did it change?" check the directory-sync planner already trusts; if
/// either differs the stored upload is abandoned and a fresh one is started.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileMeta {
    pub size: u64,
    /// Modification time in Unix seconds, when the filesystem reports one.
    pub mtime: Option<i64>,
}

impl FileMeta {
    /// Best-effort identity of a local file. If it cannot be stat'd, returns a
    /// value that will not match any real record (so resume falls back to a fresh
    /// upload rather than reusing a possibly-stale one).
    pub async fn of(path: &str) -> Self {
        use std::time::UNIX_EPOCH;
        match tokio::fs::metadata(path).await {
            Ok(m) => {
                let mtime =
                    m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64);
                FileMeta { size: m.len(), mtime }
            }
            Err(_) => FileMeta { size: u64::MAX, mtime: None },
        }
    }
}

/// One part that finished uploading: its 1-based number and the ETag S3 returned.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompletedPart {
    pub part_number: u32,
    pub etag: String,
}

/// A persisted in-progress multipart upload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResumeRecord {
    pub version: u32,
    /// Remote destination, `"/bucket/key"` (carries both the bucket and the key).
    pub dst: String,
    /// Absolute path of the local source file.
    pub source: String,
    pub file: FileMeta,
    pub upload_id: String,
    pub part_size: u64,
    pub total_size: u64,
    pub parts: Vec<CompletedPart>,
    /// Unix seconds when the record was first written (for age-based cleanup).
    pub created_at: i64,
}

impl ResumeRecord {
    pub fn new(dst: &str, source: &str, file: &FileMeta, upload_id: &str, part_size: u64, total_size: u64) -> Self {
        Self {
            version: RECORD_VERSION,
            dst: dst.to_string(),
            source: source.to_string(),
            file: file.clone(),
            upload_id: upload_id.to_string(),
            part_size,
            total_size,
            parts: Vec::new(),
            created_at: chrono::Utc::now().timestamp(),
        }
    }
}

/// Pure: the parts of `plan` that still need uploading, given the parts already
/// done. A plan part counts as done only when a completed part with the same
/// 1-based number exists; plan order is preserved. No I/O, so it is unit-tested
/// directly.
pub fn parts_to_upload(plan: &[PartSpec], done: &[CompletedPart]) -> Vec<PartSpec> {
    use std::collections::HashSet;
    let done_nums: HashSet<u32> = done.iter().map(|p| p.part_number).collect();
    plan.iter().filter(|p| !done_nums.contains(&p.part_number)).copied().collect()
}

/// Pure: whether a stored record may be resumed for the current source file. The
/// upload id and completed parts are reused only when the schema matches and the
/// local file still has the same identity (size + mtime). Callers additionally
/// confirm the part layout (part size / total) and that the upload id is still
/// live on the server before resuming. No I/O, so it is unit-tested directly.
pub fn resume_is_valid(record: &ResumeRecord, meta: &FileMeta) -> bool {
    record.version == RECORD_VERSION && record.file == *meta
}

/// Pure: whether a record should be pruned — it is unparseable (decided by the
/// caller, which passes records it could read), its source file is gone, or it is
/// older than `max_age_secs`. No I/O, so it is unit-tested directly.
pub fn is_stale(record: &ResumeRecord, now: i64, max_age_secs: i64, source_exists: bool) -> bool {
    !source_exists || now.saturating_sub(record.created_at) > max_age_secs
}

/// How long an untouched resume record is kept before cleanup discards it.
pub const MAX_RECORD_AGE_SECS: i64 = 7 * 24 * 60 * 60;

/// A directory of resume records. Each record is one JSON file named by a hash of
/// `(dst, source)`, so a given upload maps to a stable file and distinct uploads
/// never collide.
#[derive(Clone)]
pub struct ResumeStore {
    dir: PathBuf,
}

impl ResumeStore {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    /// Stable file name for one upload: `<sha256(dst \0 source)>.json`.
    fn record_path(&self, dst: &str, source: &str) -> PathBuf {
        use sha2::{Digest, Sha256};
        let mut h = Sha256::new();
        h.update(dst.as_bytes());
        h.update([0]);
        h.update(source.as_bytes());
        self.dir.join(format!("{}.json", super::hex_encode(&h.finalize())))
    }

    /// Loads a record if present and parseable. A corrupt/partial file is treated
    /// as no record and removed best-effort — never an error, never a panic.
    pub async fn load(&self, dst: &str, source: &str) -> Option<ResumeRecord> {
        let path = self.record_path(dst, source);
        let bytes = tokio::fs::read(&path).await.ok()?;
        match serde_json::from_slice::<ResumeRecord>(&bytes) {
            Ok(rec) => Some(rec),
            Err(_) => {
                let _ = tokio::fs::remove_file(&path).await;
                None
            }
        }
    }

    /// Atomically persists a record (temp file + rename). Best-effort: a failure
    /// to persist must never fail the upload itself, so callers ignore the error.
    pub async fn save(&self, record: &ResumeRecord) -> std::io::Result<()> {
        tokio::fs::create_dir_all(&self.dir).await?;
        let data = serde_json::to_vec(record).map_err(std::io::Error::other)?;
        let tmp = self.dir.join(format!(".{}.tmp", crate::models::new_id()));
        tokio::fs::write(&tmp, &data).await?;
        let path = self.record_path(&record.dst, &record.source);
        match tokio::fs::rename(&tmp, &path).await {
            Ok(()) => Ok(()),
            Err(e) => {
                let _ = tokio::fs::remove_file(&tmp).await;
                Err(e)
            }
        }
    }

    /// Removes the record for one upload (if any). Best-effort.
    pub async fn delete(&self, dst: &str, source: &str) {
        let _ = tokio::fs::remove_file(self.record_path(dst, source)).await;
    }

    /// Prunes stale records: unparseable files, records whose source file no
    /// longer exists, and records older than `max_age_secs`. Best-effort; any I/O
    /// error on a single entry is ignored so cleanup never fails a transfer.
    pub async fn cleanup(&self, max_age_secs: i64) {
        let now = chrono::Utc::now().timestamp();
        let mut rd = match tokio::fs::read_dir(&self.dir).await {
            Ok(rd) => rd,
            Err(_) => return, // no directory yet: nothing to prune
        };
        while let Ok(Some(entry)) = rd.next_entry().await {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let drop = match tokio::fs::read(&path).await {
                Ok(bytes) => match serde_json::from_slice::<ResumeRecord>(&bytes) {
                    Ok(rec) => {
                        let exists = tokio::fs::metadata(&rec.source).await.is_ok();
                        is_stale(&rec, now, max_age_secs, exists)
                    }
                    Err(_) => true, // unparseable
                },
                Err(_) => false, // could not read it this time: leave it
            };
            if drop {
                let _ = tokio::fs::remove_file(&path).await;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(n: u32, offset: u64, len: u64) -> PartSpec {
        PartSpec { part_number: n, offset, len }
    }

    fn done(n: u32) -> CompletedPart {
        CompletedPart { part_number: n, etag: format!("etag-{n}") }
    }

    #[test]
    fn parts_to_upload_skips_done_keeps_missing_in_order() {
        let plan = vec![spec(1, 0, 10), spec(2, 10, 10), spec(3, 20, 10), spec(4, 30, 5)];
        // Parts 1 and 3 are already done (out of order on purpose).
        let completed = vec![done(3), done(1)];
        let todo = parts_to_upload(&plan, &completed);
        let nums: Vec<u32> = todo.iter().map(|p| p.part_number).collect();
        assert_eq!(nums, vec![2, 4], "only missing parts, in plan order");
        // Nothing done -> the whole plan, unchanged.
        assert_eq!(parts_to_upload(&plan, &[]), plan);
        // Everything done -> nothing to do.
        let all: Vec<CompletedPart> = plan.iter().map(|p| done(p.part_number)).collect();
        assert!(parts_to_upload(&plan, &all).is_empty());
    }

    fn record(size: u64, mtime: Option<i64>) -> ResumeRecord {
        ResumeRecord::new("/bucket/key", "/tmp/src.bin", &FileMeta { size, mtime }, "uid-1", 8, 100)
    }

    #[test]
    fn resume_is_valid_requires_matching_identity_and_version() {
        let rec = record(100, Some(1000));
        // Same size + mtime -> valid.
        assert!(resume_is_valid(&rec, &FileMeta { size: 100, mtime: Some(1000) }));
        // Size changed -> invalid.
        assert!(!resume_is_valid(&rec, &FileMeta { size: 101, mtime: Some(1000) }));
        // Mtime changed -> invalid.
        assert!(!resume_is_valid(&rec, &FileMeta { size: 100, mtime: Some(2000) }));
        // Missing mtime where one was stored -> invalid.
        assert!(!resume_is_valid(&rec, &FileMeta { size: 100, mtime: None }));
        // A record from another schema version is never resumed.
        let mut old = record(100, Some(1000));
        old.version = RECORD_VERSION + 1;
        assert!(!resume_is_valid(&old, &FileMeta { size: 100, mtime: Some(1000) }));
    }

    #[test]
    fn is_stale_selects_old_or_orphaned_records() {
        let now = 1_000_000i64;
        let max_age = 100i64;
        let fresh = {
            let mut r = record(10, Some(1));
            r.created_at = now - 10;
            r
        };
        let old = {
            let mut r = record(10, Some(1));
            r.created_at = now - 1000;
            r
        };
        // Fresh + source present -> keep.
        assert!(!is_stale(&fresh, now, max_age, true));
        // Fresh but source gone -> prune.
        assert!(is_stale(&fresh, now, max_age, false));
        // Old even though source present -> prune.
        assert!(is_stale(&old, now, max_age, true));
    }

    #[tokio::test]
    async fn store_round_trip_and_atomic_delete() {
        let tmp = tempfile::tempdir().unwrap();
        let store = ResumeStore::new(tmp.path().join("s3-resume"));
        let mut rec = ResumeRecord::new("/b/k", "/tmp/a.bin", &FileMeta { size: 5, mtime: Some(7) }, "uid", 8, 5);
        rec.parts.push(CompletedPart { part_number: 1, etag: "e1".into() });

        assert!(store.load("/b/k", "/tmp/a.bin").await.is_none(), "nothing stored yet");
        store.save(&rec).await.unwrap();
        let got = store.load("/b/k", "/tmp/a.bin").await.unwrap();
        assert_eq!(got, rec);
        // A different destination for the same source is a different record.
        assert!(store.load("/b/other", "/tmp/a.bin").await.is_none());

        store.delete("/b/k", "/tmp/a.bin").await;
        assert!(store.load("/b/k", "/tmp/a.bin").await.is_none(), "deleted");
    }

    #[tokio::test]
    async fn store_tolerates_a_corrupt_record() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("s3-resume");
        let store = ResumeStore::new(dir.clone());
        tokio::fs::create_dir_all(&dir).await.unwrap();
        // Write garbage at the exact path a record would use.
        let path = store.record_path("/b/k", "/tmp/a.bin");
        tokio::fs::write(&path, b"{ this is not valid json").await.unwrap();
        // Treated as no record, and the corrupt file is removed.
        assert!(store.load("/b/k", "/tmp/a.bin").await.is_none());
        assert!(!path.exists(), "corrupt file is cleaned up");
    }

    #[tokio::test]
    async fn cleanup_prunes_old_unparseable_and_orphaned() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("s3-resume");
        let store = ResumeStore::new(dir.clone());

        // A real, present source file -> its record must survive.
        let src = tmp.path().join("present.bin");
        tokio::fs::write(&src, b"hi").await.unwrap();
        let src_str = src.to_string_lossy().into_owned();
        let keep = ResumeRecord::new("/b/keep", &src_str, &FileMeta { size: 2, mtime: Some(1) }, "uid", 8, 2);
        store.save(&keep).await.unwrap();

        // An orphaned record (source does not exist).
        let orphan =
            ResumeRecord::new("/b/orphan", "/no/such/file.bin", &FileMeta { size: 1, mtime: Some(1) }, "u", 8, 1);
        store.save(&orphan).await.unwrap();

        // An old record whose source happens to exist.
        let mut old = ResumeRecord::new("/b/old", &src_str, &FileMeta { size: 2, mtime: Some(1) }, "u", 8, 2);
        old.created_at = chrono::Utc::now().timestamp() - (MAX_RECORD_AGE_SECS + 10);
        store.save(&old).await.unwrap();

        // A corrupt file.
        tokio::fs::write(dir.join("corrupt.json"), b"nope").await.unwrap();

        store.cleanup(MAX_RECORD_AGE_SECS).await;

        assert!(store.load("/b/keep", &src_str).await.is_some(), "fresh + present source kept");
        assert!(store.load("/b/orphan", "/no/such/file.bin").await.is_none(), "orphan pruned");
        assert!(store.load("/b/old", &src_str).await.is_none(), "old pruned");
        assert!(!dir.join("corrupt.json").exists(), "corrupt pruned");
    }
}
