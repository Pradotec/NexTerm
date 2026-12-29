//! Generic S3-compatible object-storage engine: one client per explorer tab.
//!
//! Modelled on the SFTP ([`crate::sftp`]) and FTP ([`crate::ftp`]) engines so the
//! same dual-pane explorer, editor and transfer queue can drive it. It talks to
//! AWS S3 **or** any S3-compatible service (MinIO, Cloudflare R2, Backblaze B2,
//! Wasabi, DigitalOcean Spaces, Scaleway, Ceph…) through a configurable
//! endpoint and path-style addressing.
//!
//! Object storage is mapped onto the explorer's file model:
//! * The root (`/`) lists buckets as folders. With a default bucket configured,
//!   the tab opens at that bucket's root instead.
//! * Inside a bucket, `/`-delimited key prefixes are folders and objects are
//!   files. Listing uses `ListObjectsV2` with delimiter `/`.
//! * Folders are a convention: a "folder" is either a common prefix or a
//!   zero-byte `prefix/` marker object. `mkdir` writes such a marker.
//! * S3 has no Unix permissions or ownership, so those columns are empty and
//!   `chmod` is rejected with a clear message.
//!
//! Security:
//! * The client is built from **explicit** credentials only (access key id +
//!   secret). AWS environment variables, shared profiles and instance metadata
//!   are never consulted, so this works for any provider with just the keys the
//!   user enters. Secrets are resolved from the vault by the caller and are
//!   never logged.
//! * Object keys are validated to reject `.`/`..` segments and NUL bytes.

use std::time::Duration;

use s3::creds::Credentials;
use s3::region::Region;
use s3::serde_types::Part;
use s3::Bucket;

use crate::error::{AppError, AppResult};
use crate::filesystem::{DirListing, EntryKind, FileEntry, MAX_ENTRIES};
use crate::sftp::{rparent, SftpInfo};

/// Hard cap on the number of objects walked for a recursive delete/copy/rename.
const MAX_WALK: usize = 200_000;
/// Objects requested per `ListObjectsV2` page.
const PAGE_SIZE: usize = 1000;

/// Objects at or below this size are uploaded with a single `PUT`; larger ones
/// use a multipart upload (so uploads are no longer capped at the 5 GiB
/// single-PUT limit and a failed part can be retried without resending the
/// whole object).
pub const S3_MULTIPART_THRESHOLD: u64 = 8 * 1024 * 1024;
/// Target multipart part size. Grown automatically for very large objects so the
/// part count stays within S3's hard 10 000-part limit.
pub const S3_PART_SIZE: u64 = 8 * 1024 * 1024;
/// S3's hard limit on the number of parts in a single multipart upload.
const S3_MAX_PARTS: u64 = 10_000;

/// A completed multipart part: its 1-based number and the ETag S3 returned.
/// Collected across parts and handed back on completion.
#[derive(Debug, Clone)]
pub struct S3Part {
    pub part_number: u32,
    pub etag: String,
}

/// One planned multipart part: its 1-based number and the byte range to read
/// from the local source. Produced by the pure [`plan_parts`] planner.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PartSpec {
    pub part_number: u32,
    pub offset: u64,
    pub len: u64,
}

/// Chooses a part size for an object of `size` bytes: the `base` size, grown just
/// enough that the object splits into at most [`S3_MAX_PARTS`] parts. The result
/// is always `>= base` and `>= 1`. Pure (no I/O), so it is unit-tested directly.
pub fn choose_part_size(size: u64, base: u64) -> u64 {
    let base = base.max(1);
    // The smallest part size that keeps the count within the cap.
    let needed = size.div_ceil(S3_MAX_PARTS.max(1));
    base.max(needed)
}

/// Pure part planner: splits `size` bytes into consecutive parts of `part_size`
/// (the final part holds whatever remains). Part numbers are 1-based and
/// contiguous, the ranges tile `[0, size)` exactly with no gaps or overlaps, and
/// a zero-length object yields no parts. No I/O, so it is unit-tested directly.
pub fn plan_parts(size: u64, part_size: u64) -> Vec<PartSpec> {
    let part_size = part_size.max(1);
    let mut parts = Vec::new();
    let mut offset = 0u64;
    let mut n: u32 = 1;
    while offset < size {
        let len = part_size.min(size - offset);
        parts.push(PartSpec { part_number: n, offset, len });
        offset += len;
        n += 1;
    }
    parts
}

/// An open S3-compatible connection. There is no persistent socket: each call
/// builds a short-lived [`Bucket`] client from the stored configuration.
pub struct S3Conn {
    pub id: String,
    pub session_id: String,
    pub title: String,
    pub home: String,
    credentials: Credentials,
    region: Region,
    path_style: bool,
    timeout: Duration,
}

impl S3Conn {
    /// Builds a client from explicit credentials. `endpoint` empty targets AWS
    /// S3 (the region alone picks the host); otherwise it is the custom service
    /// URL (a scheme is added when missing). `default_bucket` empty opens at the
    /// root (a bucket listing).
    #[allow(clippy::too_many_arguments)]
    pub fn open(
        id: String,
        session_id: String,
        title: String,
        endpoint: Option<&str>,
        region: Option<&str>,
        default_bucket: Option<&str>,
        path_style: bool,
        access_key: &str,
        secret_key: &str,
        timeout: Duration,
    ) -> AppResult<Self> {
        if access_key.is_empty() {
            return Err(AppError::Validation("an S3 access key id is required".into()));
        }
        let credentials = Credentials::new(Some(access_key), Some(secret_key), None, None, None)
            .map_err(|e| AppError::S3(format!("invalid S3 credentials: {e}")))?;

        let region_name = region.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("us-east-1").to_string();
        let region = match endpoint.map(str::trim).filter(|s| !s.is_empty()) {
            Some(ep) => {
                let endpoint = if ep.starts_with("http://") || ep.starts_with("https://") {
                    ep.to_string()
                } else {
                    format!("https://{ep}")
                };
                Region::Custom { region: region_name, endpoint }
            }
            None => region_name
                .parse::<Region>()
                .map_err(|e| AppError::S3(format!("invalid S3 region '{region_name}': {e}")))?,
        };

        let bucket = default_bucket.map(str::trim).filter(|s| !s.is_empty());
        let home = match bucket {
            Some(b) => format!("/{b}"),
            None => "/".into(),
        };

        Ok(Self { id, session_id, title, home, credentials, region, path_style, timeout })
    }

    /// A short-lived client bound to one bucket.
    fn bucket(&self, name: &str) -> AppResult<Box<Bucket>> {
        if name.is_empty() || name.contains('/') {
            return Err(AppError::Validation(format!("invalid bucket name '{name}'")));
        }
        let mut b = Bucket::new(name, self.region.clone(), self.credentials.clone())?;
        if self.path_style {
            b = b.with_path_style();
        }
        b = b.with_request_timeout(self.timeout)?;
        Ok(b)
    }

    pub fn info(&self) -> SftpInfo {
        SftpInfo {
            id: self.id.clone(),
            session_id: self.session_id.clone(),
            title: self.title.clone(),
            home: self.home.clone(),
            protocol: "s3".into(),
        }
    }

    pub async fn close(&self) {
        // Nothing to close: each operation uses a short-lived HTTP client.
    }

    pub async fn list(&self, path: &str) -> AppResult<DirListing> {
        let (bucket, key) = split_path(path);
        let Some(bucket) = bucket else {
            // Root: list buckets as folders.
            let resp = Bucket::list_buckets(self.region.clone(), self.credentials.clone()).await?;
            let mut entries: Vec<FileEntry> =
                resp.bucket_names().take(MAX_ENTRIES).map(|name| dir_entry(name.clone(), format!("/{name}"))).collect();
            entries.sort_by(|a, b| a.name.cmp(&b.name));
            return Ok(DirListing { parent: None, path: "/".into(), entries });
        };

        let bk = self.bucket(&bucket)?;
        let prefix = key_prefix(&key);
        let mut entries = Vec::new();
        let mut token = None;
        'pages: loop {
            let (page, _) = bk.list_page(prefix.clone(), Some("/".into()), token, None, Some(PAGE_SIZE)).await?;
            for cp in page.common_prefixes.clone().unwrap_or_default() {
                let name = leaf(&cp.prefix);
                if name.is_empty() {
                    continue;
                }
                entries.push(dir_entry(name, format!("/{bucket}/{}", cp.prefix.trim_end_matches('/'))));
                if entries.len() >= MAX_ENTRIES {
                    break 'pages;
                }
            }
            for obj in &page.contents {
                // Skip the folder marker for the current directory itself.
                if obj.key == prefix || obj.key.ends_with('/') {
                    continue;
                }
                let name = leaf(&obj.key);
                entries.push(file_entry(
                    name,
                    format!("/{bucket}/{}", obj.key),
                    obj.size,
                    parse_time(&obj.last_modified),
                ));
                if entries.len() >= MAX_ENTRIES {
                    break 'pages;
                }
            }
            token = page.next_continuation_token.clone();
            if token.is_none() || !page.is_truncated {
                break;
            }
        }
        Ok(DirListing { parent: rparent(path), path: norm(path), entries })
    }

    pub async fn stat(&self, path: &str) -> AppResult<FileEntry> {
        let (bucket, key) = split_path(path);
        let Some(bucket) = bucket else {
            return Ok(dir_entry("/".into(), "/".into()));
        };
        if key.is_empty() {
            // A bucket is a top-level folder.
            return Ok(dir_entry(bucket.clone(), format!("/{bucket}")));
        }
        let bk = self.bucket(&bucket)?;
        if let Ok((head, status)) = bk.head_object(&key).await {
            if status < 300 {
                let size = head.content_length.unwrap_or(0).max(0) as u64;
                let modified = head.last_modified.as_deref().and_then(parse_time);
                return Ok(file_entry(leaf(&key), norm(path), size, modified));
            }
        }
        // Not an object: it may be a folder (a common prefix).
        if self.prefix_has_children(&bk, &key).await? {
            Ok(dir_entry(leaf(&key), norm(path)))
        } else {
            Err(AppError::NotFound(format!("no such object: {path}")))
        }
    }

    pub async fn exists(&self, path: &str) -> bool {
        self.stat(path).await.is_ok()
    }

    pub async fn mkdir(&self, dir: &str, name: &str) -> AppResult<FileEntry> {
        validate_name(name)?;
        let path = join(dir, name);
        let (bucket, key) = split_path(&path);
        let bucket = bucket.ok_or_else(|| AppError::Validation("cannot create a folder at the root".into()))?;
        let bk = self.bucket(&bucket)?;
        let marker = format!("{key}/");
        if self.exists(&path).await {
            return Err(AppError::Conflict(format!("'{name}' already exists")));
        }
        bk.put_object(&marker, &[]).await?;
        Ok(dir_entry(name.to_string(), norm(&path)))
    }

    pub async fn create_file(&self, dir: &str, name: &str) -> AppResult<FileEntry> {
        validate_name(name)?;
        let path = join(dir, name);
        let (bucket, key) = split_path(&path);
        let bucket = bucket.ok_or_else(|| AppError::Validation("cannot create a file at the root".into()))?;
        let bk = self.bucket(&bucket)?;
        if self.exists(&path).await {
            return Err(AppError::Conflict(format!("'{name}' already exists")));
        }
        bk.put_object(&key, &[]).await?;
        self.stat(&path).await
    }

    pub async fn rename(&self, path: &str, new_dir: Option<&str>, new_name: &str) -> AppResult<FileEntry> {
        validate_name(new_name)?;
        let dir = match new_dir {
            Some(d) => d.to_string(),
            None => rparent(path).ok_or_else(|| AppError::Validation("cannot rename the root".into()))?,
        };
        let dst = join(&dir, new_name);
        self.copy_or_move(path, &dst, true).await
    }

    pub async fn copy(&self, path: &str, dest_dir: &str) -> AppResult<FileEntry> {
        let dst = join(dest_dir, &leaf(&norm(path)));
        self.copy_or_move(path, &dst, false).await
    }

    /// Server-side copy (and, when `remove_src`, a delete) of a file or a whole
    /// folder prefix, within a single bucket.
    async fn copy_or_move(&self, src: &str, dst: &str, remove_src: bool) -> AppResult<FileEntry> {
        let (sbucket, skey) = split_path(src);
        let (dbucket, dkey) = split_path(dst);
        let sbucket = sbucket.ok_or_else(|| AppError::Validation("cannot copy the root".into()))?;
        let dbucket = dbucket.ok_or_else(|| AppError::Validation("invalid destination".into()))?;
        if sbucket != dbucket {
            return Err(AppError::Validation("copying between buckets is not supported".into()));
        }
        if skey.is_empty() {
            return Err(AppError::Validation("cannot copy a whole bucket".into()));
        }
        if dkey == skey || dst.starts_with(&format!("{}/", norm(src))) {
            return Err(AppError::Validation("cannot copy a folder into itself".into()));
        }
        if self.exists(dst).await {
            return Err(AppError::Conflict(format!("'{}' already exists", leaf(dst))));
        }
        let bk = self.bucket(&sbucket)?;

        // A plain object copies directly; a folder copies every key under it.
        let is_file = matches!(bk.head_object(&skey).await, Ok((_, s)) if s < 300);
        if is_file {
            bk.copy_object_internal(&skey, &dkey).await?;
            if remove_src {
                bk.delete_object(&skey).await?;
            }
        } else {
            let src_prefix = format!("{skey}/");
            let dst_prefix = format!("{dkey}/");
            let keys = self.walk_keys(&bk, &src_prefix).await?;
            if keys.is_empty() {
                return Err(AppError::NotFound(format!("no such object: {src}")));
            }
            for k in &keys {
                let rel = k.strip_prefix(&src_prefix).unwrap_or(k);
                bk.copy_object_internal(k, format!("{dst_prefix}{rel}")).await?;
            }
            if remove_src {
                for k in &keys {
                    bk.delete_object(k).await?;
                }
            }
        }
        self.stat(dst).await
    }

    pub async fn remove(&self, path: &str) -> AppResult<u64> {
        let (bucket, key) = split_path(path);
        let bucket = bucket.ok_or_else(|| AppError::Validation("refusing to delete the root".into()))?;
        if key.is_empty() {
            return Err(AppError::Validation("deleting a whole bucket is not supported".into()));
        }
        let bk = self.bucket(&bucket)?;
        let mut keys: Vec<String> = Vec::new();
        if matches!(bk.head_object(&key).await, Ok((_, s)) if s < 300) {
            keys.push(key.clone());
        }
        // Everything under the folder prefix (recursively) plus its marker.
        for k in self.walk_keys(&bk, &format!("{key}/")).await? {
            if !keys.contains(&k) {
                keys.push(k);
            }
        }
        if keys.is_empty() {
            return Err(AppError::NotFound(format!("no such object: {path}")));
        }
        for k in &keys {
            bk.delete_object(k).await?;
        }
        Ok(keys.len() as u64)
    }

    /// S3 has no Unix permission model.
    pub async fn chmod(&self, _path: &str, _mode: u32, _recursive: bool) -> AppResult<()> {
        Err(AppError::Validation("S3 objects have no Unix permissions to change".into()))
    }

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
        let (bucket, key) = split_path(path);
        let bucket = bucket.ok_or_else(|| AppError::Validation("invalid path".into()))?;
        let bk = self.bucket(&bucket)?;
        let resp = bk.get_object(&key).await?;
        let data = resp.to_vec();
        if data.len() as u64 > max {
            return Err(AppError::Validation("file is too large to edit".into()));
        }
        Ok((data, entry))
    }

    pub async fn write_text(&self, path: &str, data: &[u8]) -> AppResult<FileEntry> {
        let (bucket, key) = split_path(path);
        let bucket = bucket.ok_or_else(|| AppError::Validation("invalid path".into()))?;
        if key.is_empty() {
            return Err(AppError::Validation("invalid object key".into()));
        }
        let bk = self.bucket(&bucket)?;
        bk.put_object(&key, data).await?;
        self.stat(path).await
    }

    /// Creates a folder marker at an absolute path (used by the transfer engine
    /// when it recreates a directory tree).
    pub async fn create_dir(&self, path: &str) -> AppResult<()> {
        let (bucket, key) = split_path(path);
        let bucket = bucket.ok_or_else(|| AppError::Validation("invalid path".into()))?;
        if key.is_empty() {
            return Ok(()); // the bucket itself is the "directory"
        }
        let bk = self.bucket(&bucket)?;
        bk.put_object(format!("{key}/"), &[]).await?;
        Ok(())
    }

    /// Streams an object's body for download (used by the transfer engine).
    pub async fn get_object_stream(&self, path: &str) -> AppResult<s3::request::ResponseDataStream> {
        let (bucket, key) = split_path(path);
        let bucket = bucket.ok_or_else(|| AppError::Validation("invalid path".into()))?;
        if key.is_empty() {
            return Err(AppError::Validation("invalid object key".into()));
        }
        let bk = self.bucket(&bucket)?;
        Ok(bk.get_object_stream(&key).await?)
    }

    /// Uploads an object from a reader (used by the transfer engine). The object
    /// is created atomically, appearing only once the upload completes.
    pub async fn put_object_stream<R: tokio::io::AsyncRead + Unpin + ?Sized>(
        &self,
        path: &str,
        reader: &mut R,
    ) -> AppResult<()> {
        let (bucket, key) = split_path(path);
        let bucket = bucket.ok_or_else(|| AppError::Validation("invalid destination".into()))?;
        if key.is_empty() {
            return Err(AppError::Validation("invalid object key".into()));
        }
        let bk = self.bucket(&bucket)?;
        bk.put_object_stream(reader, &key).await?;
        Ok(())
    }

    /// Uploads a whole small object in a single `PUT` from an in-memory buffer
    /// (used by the transfer engine for objects at or below
    /// [`S3_MULTIPART_THRESHOLD`], so the read side can be bandwidth-throttled).
    pub async fn put_object_bytes(&self, path: &str, data: &[u8]) -> AppResult<()> {
        let (bucket, key) = split_path(path);
        let bucket = bucket.ok_or_else(|| AppError::Validation("invalid destination".into()))?;
        if key.is_empty() {
            return Err(AppError::Validation("invalid object key".into()));
        }
        let bk = self.bucket(&bucket)?;
        bk.put_object(&key, data).await?;
        Ok(())
    }

    /// Starts a multipart upload and returns its upload id. The object does not
    /// appear until [`complete_multipart`](Self::complete_multipart); call
    /// [`abort_multipart`](Self::abort_multipart) to clean up a failed/cancelled
    /// upload.
    pub async fn initiate_multipart(&self, path: &str, content_type: &str) -> AppResult<String> {
        let (bucket, key) = split_path(path);
        let bucket = bucket.ok_or_else(|| AppError::Validation("invalid destination".into()))?;
        if key.is_empty() {
            return Err(AppError::Validation("invalid object key".into()));
        }
        let bk = self.bucket(&bucket)?;
        let resp = bk.initiate_multipart_upload(&key, content_type).await?;
        Ok(resp.upload_id)
    }

    /// Uploads one part of an in-progress multipart upload and returns its ETag.
    /// Parts may be uploaded in any order; S3 assembles them by part number on
    /// completion. The buffer is taken by value so the caller can retry with a
    /// fresh clone.
    pub async fn upload_part(&self, path: &str, upload_id: &str, part_number: u32, data: Vec<u8>) -> AppResult<S3Part> {
        let (bucket, key) = split_path(path);
        let bucket = bucket.ok_or_else(|| AppError::Validation("invalid destination".into()))?;
        let bk = self.bucket(&bucket)?;
        let part = bk.put_multipart_chunk(data, &key, part_number, upload_id, "application/octet-stream").await?;
        Ok(S3Part { part_number: part.part_number, etag: part.etag })
    }

    /// Completes a multipart upload, assembling the given parts into the final
    /// object (which appears atomically only now).
    pub async fn complete_multipart(&self, path: &str, upload_id: &str, parts: Vec<S3Part>) -> AppResult<()> {
        let (bucket, key) = split_path(path);
        let bucket = bucket.ok_or_else(|| AppError::Validation("invalid destination".into()))?;
        let bk = self.bucket(&bucket)?;
        let mut parts: Vec<Part> =
            parts.into_iter().map(|p| Part { part_number: p.part_number, etag: p.etag }).collect();
        parts.sort_by_key(|p| p.part_number);
        bk.complete_multipart_upload(&key, upload_id, parts).await?;
        Ok(())
    }

    /// Whether a multipart upload with `upload_id` is still in progress for the
    /// object at `path`. Used to decide whether a persisted resume record can be
    /// reused: an upload id that S3 no longer lists (completed, aborted, or
    /// expired — i.e. `NoSuchUpload`) returns `false` so the caller starts fresh.
    ///
    /// rust-s3 0.39 exposes `ListMultipartUploads` but not `ListParts`, so this
    /// checks for the upload's liveness; the individual parts' ETags are the ones
    /// NexTerm itself recorded on each successful `upload_part`, and S3 re-verifies
    /// every part server-side on completion.
    pub async fn multipart_upload_exists(&self, path: &str, upload_id: &str) -> AppResult<bool> {
        let (bucket, key) = split_path(path);
        let bucket = bucket.ok_or_else(|| AppError::Validation("invalid destination".into()))?;
        if key.is_empty() {
            return Ok(false);
        }
        let bk = self.bucket(&bucket)?;
        // Prefix-filter to our key, then match the exact key + upload id.
        let pages = bk.list_multiparts_uploads(Some(&key), None).await?;
        Ok(pages.iter().any(|page| page.uploads.iter().any(|u| u.id == upload_id && u.key == key)))
    }

    /// Best-effort abort of an in-progress multipart upload, freeing any parts
    /// S3 has stored. Used after a failure or cancellation; errors are ignored.
    pub async fn abort_multipart(&self, path: &str, upload_id: &str) {
        let (bucket, key) = split_path(path);
        if let Some(bucket) = bucket {
            if let Ok(bk) = self.bucket(&bucket) {
                let _ = bk.abort_upload(&key, upload_id).await;
            }
        }
    }

    /// Best-effort delete of a partially uploaded object after a cancellation.
    pub async fn delete_quiet(&self, path: &str) {
        let (bucket, key) = split_path(path);
        if let (Some(bucket), false) = (bucket, key.is_empty()) {
            if let Ok(bk) = self.bucket(&bucket) {
                let _ = bk.delete_object(&key).await;
            }
        }
    }

    async fn prefix_has_children(&self, bk: &Bucket, key: &str) -> AppResult<bool> {
        let prefix = format!("{key}/");
        let (page, _) = bk.list_page(prefix, Some("/".into()), None, None, Some(1)).await?;
        Ok(!page.contents.is_empty() || page.common_prefixes.map(|c| !c.is_empty()).unwrap_or(false))
    }

    /// Every object key under `prefix` (no delimiter: a full recursive walk).
    async fn walk_keys(&self, bk: &Bucket, prefix: &str) -> AppResult<Vec<String>> {
        let mut keys = Vec::new();
        let mut token = None;
        loop {
            let (page, _) = bk.list_page(prefix.to_string(), None, token, None, Some(PAGE_SIZE)).await?;
            for obj in &page.contents {
                keys.push(obj.key.clone());
                if keys.len() >= MAX_WALK {
                    return Err(AppError::Validation("too many objects under this prefix".into()));
                }
            }
            token = page.next_continuation_token.clone();
            if token.is_none() || !page.is_truncated {
                break;
            }
        }
        Ok(keys)
    }
}

// --------------------------------------------------------------- helpers ---

/// Splits an explorer path (`/bucket/key…`) into `(bucket, key)`; the key has
/// no leading slash. Returns `(None, "")` for the root.
fn split_path(path: &str) -> (Option<String>, String) {
    let p = path.trim_start_matches('/');
    if p.is_empty() {
        return (None, String::new());
    }
    match p.split_once('/') {
        Some((b, rest)) => (Some(b.to_string()), rest.trim_end_matches('/').to_string()),
        None => (Some(p.to_string()), String::new()),
    }
}

/// The `ListObjectsV2` prefix for a key: empty for a bucket root, else the key
/// with a single trailing slash.
fn key_prefix(key: &str) -> String {
    if key.is_empty() {
        String::new()
    } else {
        format!("{}/", key.trim_end_matches('/'))
    }
}

/// The last non-empty path component of a key or path.
fn leaf(s: &str) -> String {
    s.trim_end_matches('/').rsplit('/').next().unwrap_or_default().to_string()
}

/// Normalizes a path: a leading slash, no trailing slash (except the root).
fn norm(path: &str) -> String {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        "/".into()
    } else if let Some(stripped) = trimmed.strip_prefix('/') {
        format!("/{stripped}")
    } else {
        format!("/{trimmed}")
    }
}

/// Joins a validated single-component `name` onto `dir`.
fn join(dir: &str, name: &str) -> String {
    let base = norm(dir);
    if base == "/" {
        format!("/{name}")
    } else {
        format!("{base}/{name}")
    }
}

/// Validates a new file/folder name (one path component).
fn validate_name(name: &str) -> AppResult<()> {
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\0') {
        return Err(AppError::Validation(format!("invalid name '{name}'")));
    }
    Ok(())
}

/// Parses an S3 timestamp (ISO-8601 from listings, or an HTTP date from a HEAD)
/// into epoch seconds.
fn parse_time(s: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(s)
        .or_else(|_| chrono::DateTime::parse_from_rfc2822(s))
        .ok()
        .map(|d| d.timestamp())
}

fn dir_entry(name: String, path: String) -> FileEntry {
    FileEntry {
        hidden: name.starts_with('.'),
        readonly: false,
        target_is_dir: false,
        name,
        path,
        kind: EntryKind::Dir,
        size: 0,
        modified: None,
        permissions: None,
        owner: None,
        group: None,
    }
}

fn file_entry(name: String, path: String, size: u64, modified: Option<i64>) -> FileEntry {
    FileEntry {
        hidden: name.starts_with('.'),
        readonly: false,
        target_is_dir: false,
        name,
        path,
        kind: EntryKind::File,
        size,
        modified,
        permissions: None,
        owner: None,
        group: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_splitting() {
        assert_eq!(split_path("/"), (None, String::new()));
        assert_eq!(split_path("/bucket"), (Some("bucket".into()), String::new()));
        assert_eq!(split_path("/bucket/"), (Some("bucket".into()), String::new()));
        assert_eq!(split_path("/bucket/a/b"), (Some("bucket".into()), "a/b".into()));
        assert_eq!(split_path("/bucket/a/b/"), (Some("bucket".into()), "a/b".into()));
    }

    #[test]
    fn prefixes_and_leaves() {
        assert_eq!(key_prefix(""), "");
        assert_eq!(key_prefix("a/b"), "a/b/");
        assert_eq!(key_prefix("a/b/"), "a/b/");
        assert_eq!(leaf("a/b/c.txt"), "c.txt");
        assert_eq!(leaf("folder/sub/"), "sub");
        assert_eq!(leaf("/bucket"), "bucket");
    }

    #[test]
    fn path_normalization_and_join() {
        assert_eq!(norm("/bucket/a/"), "/bucket/a");
        assert_eq!(norm("/"), "/");
        assert_eq!(norm(""), "/");
        assert_eq!(join("/", "bucket"), "/bucket");
        assert_eq!(join("/bucket/dir", "file.txt"), "/bucket/dir/file.txt");
    }

    #[test]
    fn names_are_validated() {
        assert!(validate_name("file.txt").is_ok());
        for bad in ["", ".", "..", "a/b", "a\0b"] {
            assert!(validate_name(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn timestamps_parse() {
        assert!(parse_time("2023-06-04T20:13:37.837Z").is_some());
        assert!(parse_time("not a date").is_none());
    }

    #[test]
    fn part_planner_tiles_exactly_with_a_short_last_part() {
        // 20 MiB object, 8 MiB parts -> 8 + 8 + 4.
        let ps = 8 * 1024 * 1024;
        let parts = plan_parts(20 * 1024 * 1024, ps);
        assert_eq!(parts.len(), 3);
        assert_eq!(parts[0], PartSpec { part_number: 1, offset: 0, len: ps });
        assert_eq!(parts[1], PartSpec { part_number: 2, offset: ps, len: ps });
        assert_eq!(parts[2], PartSpec { part_number: 3, offset: 2 * ps, len: 4 * 1024 * 1024 });
        // Part numbers are contiguous from 1, and the ranges tile [0, size).
        let size = 20 * 1024 * 1024;
        let mut next = 0u64;
        for (i, p) in parts.iter().enumerate() {
            assert_eq!(p.part_number as usize, i + 1);
            assert_eq!(p.offset, next);
            next += p.len;
        }
        assert_eq!(next, size);
    }

    #[test]
    fn part_planner_exact_multiple_has_no_trailing_empty_part() {
        let ps = 8 * 1024 * 1024;
        let parts = plan_parts(16 * 1024 * 1024, ps);
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[1], PartSpec { part_number: 2, offset: ps, len: ps });
    }

    #[test]
    fn part_planner_single_and_empty() {
        let ps = 8 * 1024 * 1024;
        // Smaller than one part -> a single short part.
        let one = plan_parts(100, ps);
        assert_eq!(one, vec![PartSpec { part_number: 1, offset: 0, len: 100 }]);
        // Empty object -> no parts at all.
        assert!(plan_parts(0, ps).is_empty());
    }

    #[test]
    fn choose_part_size_grows_to_respect_the_part_cap() {
        let base = 8 * 1024 * 1024;
        // A small object keeps the base part size.
        assert_eq!(choose_part_size(100 * 1024 * 1024, base), base);
        // 10 000 parts at 8 MiB = 80 GiB: still the base.
        assert_eq!(choose_part_size(S3_MAX_PARTS * base, base), base);
        // Just over the cap grows the part size so the count fits.
        let big = S3_MAX_PARTS * base + 1;
        let ps = choose_part_size(big, base);
        assert!(ps > base);
        assert!(big.div_ceil(ps) <= S3_MAX_PARTS, "part count must fit S3's cap");
        // The planner then never emits more than the cap for that size.
        assert!(plan_parts(big, ps).len() as u64 <= S3_MAX_PARTS);
    }
}
