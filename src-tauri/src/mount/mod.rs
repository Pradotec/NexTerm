//! "Mount as drive": expose an SFTP or S3 session as a real virtual drive
//! (a drive letter on Windows, a mountpoint on macOS/Linux) that the OS file
//! explorer can browse, driven by the external `rclone` CLI.
//!
//! NexTerm does not re-implement a filesystem. It detects `rclone` and the OS
//! FUSE driver (WinFsp / macFUSE / Linux FUSE), then spawns `rclone mount` as a
//! tracked child process and kills/unmounts it on request and at exit. This is
//! modelled on the native-RDP launcher ([`crate::rdp::RdpManager`]).
//!
//! ## Secrets
//! `rclone` reads backend options from the command line **or** from environment
//! variables. Command-line arguments are visible to any user via `ps`, so every
//! secret (SFTP password, S3 secret key, key-file path) is passed to the child
//! through its **environment** instead, and never appears in `args` or in logs.
//! No on-disk `rclone.conf` is written (`RCLONE_CONFIG` points at the null
//! device), so secrets never touch a persisted config file either. The SFTP
//! password is stored by rclone in its reversible "obscured" form; we reproduce
//! that format in-process (see [`obscure`]) so the plaintext is never handed to
//! an `rclone obscure` subprocess (whose argv would leak it).
//!
//! Environment variables of a child are still readable via `/proc/<pid>/environ`
//! by the same user on Linux; this is the documented, deliberate trade-off that
//! the task calls for (keep secrets out of argv/`ps` and off disk).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::ipc::Channel;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::oneshot;

use crate::error::{AppError, AppResult};

// ----------------------------------------------------------- VFS options ---

/// Performance / cache tuning for the rclone VFS. Every field has a sensible
/// default; the frontend may override a few from settings. The string fields
/// use rclone's own size/duration syntax ("10G", "1h", "128M", "5s").
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VfsOptions {
    /// `--vfs-cache-mode`: off | minimal | writes | full. "full" gives the best
    /// behaviour for editing files in place (the task's "best cache/live").
    pub cache_mode: String,
    /// `--vfs-cache-max-size`, e.g. "10G".
    pub cache_max_size: String,
    /// `--vfs-cache-max-age`, e.g. "1h".
    pub cache_max_age: String,
    /// `--dir-cache-time`: how long directory listings stay cached. Benchmarking
    /// at ~26 ms RTT showed warm navigation/stat of many small files is ~16×
    /// faster at "5m" than the old "30s" default (2.5 s → 0.15 s for 300 files),
    /// because metadata round-trips are avoided; the cost is new files on the
    /// server take up to this long to appear.
    pub dir_cache_time: String,
    /// `--attr-timeout`: the kernel/FUSE attribute cache. rclone's default of 1 s
    /// forces a metadata round-trip on nearly every stat over a high-latency
    /// link; "5s" was the sweet spot in benchmarking (going higher gave no extra
    /// gain and stale attributes).
    pub attr_timeout: String,
    /// `--vfs-read-ahead`, e.g. "128M".
    pub read_ahead: String,
    /// `--buffer-size`, e.g. "32M".
    pub buffer_size: String,
    /// `--transfers`.
    pub transfers: u32,
    /// `--checkers`.
    pub checkers: u32,
    /// `--vfs-write-back`: how soon writes flush back to the remote ("5s" keeps
    /// it close to live without a round-trip on every byte).
    pub write_back: String,
}

impl Default for VfsOptions {
    fn default() -> Self {
        Self {
            cache_mode: "full".into(),
            cache_max_size: "10G".into(),
            cache_max_age: "1h".into(),
            dir_cache_time: "5m".into(),
            attr_timeout: "5s".into(),
            read_ahead: "128M".into(),
            buffer_size: "32M".into(),
            transfers: 8,
            checkers: 8,
            write_back: "5s".into(),
        }
    }
}

/// Overrides sent from the frontend. Any field left `None` keeps the default.
#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VfsOverrides {
    pub cache_mode: Option<String>,
    pub cache_max_size: Option<String>,
    pub cache_max_age: Option<String>,
    pub dir_cache_time: Option<String>,
    pub attr_timeout: Option<String>,
    pub read_ahead: Option<String>,
    pub buffer_size: Option<String>,
    pub transfers: Option<u32>,
    pub checkers: Option<u32>,
    pub write_back: Option<String>,
}

/// rclone size tokens ("10G", "128M", "512k", "0", "off") — a number with an
/// optional single unit suffix. Durations ("30s", "1h30m") are accepted too.
fn valid_rclone_quantity(s: &str) -> bool {
    let s = s.trim();
    if s.is_empty() || s.len() > 16 {
        return false;
    }
    if s.eq_ignore_ascii_case("off") {
        return true;
    }
    // Only digits, a decimal point, and letter unit suffixes (b/k/m/g/t, s/m/h/d).
    s.chars().all(|c| c.is_ascii_digit() || c == '.' || c.is_ascii_alphabetic())
        && s.chars().any(|c| c.is_ascii_digit())
}

impl VfsOptions {
    /// Applies validated overrides onto the defaults. Rejects malformed size or
    /// duration tokens and absurd counts, so nothing unchecked reaches rclone.
    pub fn with_overrides(mut self, o: &VfsOverrides) -> AppResult<Self> {
        fn set(field: &mut String, v: &Option<String>, what: &str) -> AppResult<()> {
            if let Some(v) = v {
                if !valid_rclone_quantity(v) {
                    return Err(AppError::Validation(format!("invalid {what} '{v}'")));
                }
                *field = v.trim().to_string();
            }
            Ok(())
        }
        if let Some(m) = &o.cache_mode {
            if !["off", "minimal", "writes", "full"].contains(&m.as_str()) {
                return Err(AppError::Validation(format!("invalid cache mode '{m}'")));
            }
            self.cache_mode = m.clone();
        }
        set(&mut self.cache_max_size, &o.cache_max_size, "cache size")?;
        set(&mut self.cache_max_age, &o.cache_max_age, "cache age")?;
        set(&mut self.dir_cache_time, &o.dir_cache_time, "dir cache time")?;
        set(&mut self.attr_timeout, &o.attr_timeout, "attr timeout")?;
        set(&mut self.read_ahead, &o.read_ahead, "read-ahead")?;
        set(&mut self.buffer_size, &o.buffer_size, "buffer size")?;
        set(&mut self.write_back, &o.write_back, "write-back")?;
        if let Some(t) = o.transfers {
            if !(1..=64).contains(&t) {
                return Err(AppError::Validation("transfers must be 1–64".into()));
            }
            self.transfers = t;
        }
        if let Some(c) = o.checkers {
            if !(1..=64).contains(&c) {
                return Err(AppError::Validation("checkers must be 1–64".into()));
            }
            self.checkers = c;
        }
        Ok(self)
    }
}

// ---------------------------------------------------------------- target ---

/// Where a session is mounted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MountTarget {
    /// Windows: a free drive letter such as `Z`.
    DriveLetter(char),
    /// macOS / Linux: an empty directory used as a mountpoint.
    Path(PathBuf),
}

impl MountTarget {
    /// The argument passed to `rclone mount` as the mountpoint.
    pub fn as_arg(&self) -> String {
        match self {
            MountTarget::DriveLetter(c) => format!("{c}:"),
            MountTarget::Path(p) => p.to_string_lossy().into_owned(),
        }
    }

    /// A short label for the UI ("Z:" or the mountpoint path).
    pub fn display(&self) -> String {
        self.as_arg()
    }
}

/// Picks the highest free Windows drive letter (Z: downwards), skipping any in
/// `used` (already-assigned letters, uppercased). Returns `None` if every
/// letter from D to Z is taken. A..C are never used (reserved for system disks).
pub fn free_drive_letter(used: &[char]) -> Option<char> {
    let used: Vec<char> = used.iter().map(|c| c.to_ascii_uppercase()).collect();
    ('D'..='Z').rev().find(|c| !used.contains(c))
}

/// Builds the mountpoint directory for a session on macOS/Linux:
/// `{data_dir}/mounts/{sanitized-name}`. The name is reduced to a safe slug so
/// it cannot escape the mounts directory or contain path separators.
pub fn mountpoint_path(data_dir: &Path, session_name: &str) -> PathBuf {
    data_dir.join("mounts").join(sanitize_mount_name(session_name))
}

/// Reduces an arbitrary session name to a safe single path component.
pub fn sanitize_mount_name(name: &str) -> String {
    let mut out: String =
        name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' }).collect();
    while out.contains("--") {
        out = out.replace("--", "-");
    }
    let out = out.trim_matches('-').to_string();
    if out.is_empty() {
        "mount".into()
    } else {
        out.chars().take(64).collect()
    }
}

// --------------------------------------------------------------- backend ---

/// The resolved, ready-to-mount description of a session's storage backend.
/// Secret fields are kept separate so [`build_command`] can prove they only
/// ever reach the child through the environment.
#[derive(Debug, Clone)]
pub enum Backend {
    Sftp {
        host: String,
        port: u16,
        user: String,
        /// rclone-obscured password (see [`obscure`]); `None` when using a key.
        pass_obscured: Option<String>,
        /// Absolute path to a private key file; preferred when present.
        key_file: Option<String>,
        /// Absolute path to an OpenSSH known_hosts file holding the trusted host
        /// key, so rclone verifies the server instead of trusting it blindly.
        known_hosts_file: Option<String>,
    },
    S3 {
        /// rclone provider token: "AWS" for real AWS, else "Other".
        provider: String,
        access_key: String,
        secret_key: String,
        /// Custom endpoint URL (empty for AWS).
        endpoint: Option<String>,
        region: String,
        force_path_style: bool,
        /// Default bucket to mount; `None` mounts the root (buckets as folders).
        bucket: Option<String>,
    },
}

impl Backend {
    /// The rclone "backend as remote" source string (never contains a secret).
    fn source(&self) -> String {
        match self {
            // `:sftp:` with no path mounts the login (home) directory.
            Backend::Sftp { .. } => ":sftp:".into(),
            Backend::S3 { bucket, .. } => match bucket {
                Some(b) => format!(":s3:{b}"),
                None => ":s3:".into(),
            },
        }
    }

    /// Backend options + secrets as environment variables for the child only.
    fn env(&self) -> Vec<(String, String)> {
        match self {
            Backend::Sftp { host, port, user, pass_obscured, key_file, known_hosts_file } => {
                let mut e = vec![
                    ("RCLONE_SFTP_HOST".into(), host.clone()),
                    ("RCLONE_SFTP_USER".into(), user.clone()),
                    ("RCLONE_SFTP_PORT".into(), port.to_string()),
                    // Never block on an interactive password prompt.
                    ("RCLONE_SFTP_ASK_PASSWORD".into(), "false".into()),
                ];
                if let Some(k) = key_file {
                    e.push(("RCLONE_SFTP_KEY_FILE".into(), k.clone()));
                }
                if let Some(p) = pass_obscured {
                    e.push(("RCLONE_SFTP_PASS".into(), p.clone()));
                }
                // A known_hosts file makes rclone verify the server's host key and
                // refuse an unknown or changed one, instead of trusting blindly.
                if let Some(kh) = known_hosts_file {
                    e.push(("RCLONE_SFTP_KNOWN_HOSTS_FILE".into(), kh.clone()));
                }
                e
            }
            Backend::S3 { provider, access_key, secret_key, endpoint, region, force_path_style, .. } => {
                let mut e = vec![
                    ("RCLONE_S3_PROVIDER".into(), provider.clone()),
                    ("RCLONE_S3_ACCESS_KEY_ID".into(), access_key.clone()),
                    ("RCLONE_S3_SECRET_ACCESS_KEY".into(), secret_key.clone()),
                    ("RCLONE_S3_REGION".into(), region.clone()),
                    ("RCLONE_S3_FORCE_PATH_STYLE".into(), force_path_style.to_string()),
                    // Credentials come only from the keys above — never from AWS
                    // environment variables, shared profiles or instance metadata.
                    ("RCLONE_S3_ENV_AUTH".into(), "false".into()),
                ];
                if let Some(ep) = endpoint {
                    e.push(("RCLONE_S3_ENDPOINT".into(), ep.clone()));
                }
                e
            }
        }
    }
}

/// The OS null device, used for `RCLONE_CONFIG` so no on-disk config is read.
fn null_device() -> &'static str {
    if cfg!(windows) {
        "NUL"
    } else {
        "/dev/null"
    }
}

/// A fully specified mount request.
#[derive(Debug, Clone)]
pub struct MountSpec {
    pub id: String,
    pub session_id: String,
    pub session_name: String,
    pub backend: Backend,
    pub target: MountTarget,
    pub options: VfsOptions,
    /// VFS cache directory (writable, under the app data dir).
    pub cache_dir: PathBuf,
}

/// The OpenSSH known_hosts host specifier: a bare host on port 22, or
/// `[host]:port` otherwise.
pub fn known_hosts_spec(host: &str, port: u16) -> String {
    if port == 22 {
        host.to_lowercase()
    } else {
        format!("[{}]:{}", host.to_lowercase(), port)
    }
}

/// Builds OpenSSH known_hosts file content from trusted `"<keytype> <base64>"`
/// keys for a host:port. Host keys are public, so this file holds no secret.
pub fn known_hosts_content(host: &str, port: u16, keys: &[String]) -> String {
    let spec = known_hosts_spec(host, port);
    keys.iter().map(|k| format!("{spec} {}\n", k.trim())).collect()
}

/// Builds the `rclone mount` command line and environment. The returned `args`
/// are guaranteed free of secrets; every secret is in `env`. Public so it can
/// be unit-tested without spawning rclone.
pub fn build_command(spec: &MountSpec) -> (Vec<String>, Vec<(String, String)>) {
    let o = &spec.options;
    let args = vec![
        "mount".to_string(),
        spec.backend.source(),
        spec.target.as_arg(),
        "--vfs-cache-mode".into(),
        o.cache_mode.clone(),
        "--vfs-cache-max-size".into(),
        o.cache_max_size.clone(),
        "--vfs-cache-max-age".into(),
        o.cache_max_age.clone(),
        "--dir-cache-time".into(),
        o.dir_cache_time.clone(),
        "--attr-timeout".into(),
        o.attr_timeout.clone(),
        "--vfs-read-ahead".into(),
        o.read_ahead.clone(),
        "--buffer-size".into(),
        o.buffer_size.clone(),
        "--vfs-write-back".into(),
        o.write_back.clone(),
        "--transfers".into(),
        o.transfers.to_string(),
        "--checkers".into(),
        o.checkers.to_string(),
        // Faster change detection on the VFS (size+mtime instead of hashing).
        "--vfs-fast-fingerprint".into(),
        "--cache-dir".into(),
        spec.cache_dir.to_string_lossy().into_owned(),
        // Status/errors go to stderr; we parse them without ever logging secrets.
        "--log-level".into(),
        "NOTICE".into(),
        "--use-json-log".into(),
    ];

    let mut env = spec.backend.env();
    // No persisted rclone.conf is read or written.
    env.push(("RCLONE_CONFIG".into(), null_device().into()));
    (args, env)
}

// -------------------------------------------------------- rclone obscure ---

/// The fixed AES-256 key rclone uses for its reversible password "obscure"
/// format (see rclone's `fs/config/obscure`). Obscuring is not encryption; it
/// only keeps plaintext out of the config/argv. The algorithm is AES-256-CTR
/// with a random 16-byte IV prepended, base64url (no padding) encoded.
const RCLONE_OBSCURE_KEY: [u8; 32] = [
    0x9c, 0x93, 0x5b, 0x48, 0x73, 0x0a, 0x55, 0x4d, 0x6b, 0xfd, 0x7c, 0x63, 0xc8, 0x86, 0xa9, 0x2b, 0xd3, 0x90, 0x19,
    0x8e, 0xb8, 0x12, 0x8a, 0xfb, 0xf4, 0xde, 0x16, 0x2b, 0x8b, 0x95, 0xf6, 0x38,
];

type Aes256Ctr = ctr::Ctr128BE<aes::Aes256>;

/// Produces the rclone-obscured form of a password, usable as `RCLONE_SFTP_PASS`.
pub fn obscure(plaintext: &str) -> String {
    use base64::Engine;
    use ctr::cipher::{KeyIvInit, StreamCipher};
    use rand::Rng;

    let mut iv = [0u8; 16];
    rand::rng().fill_bytes(&mut iv);
    let mut buf = plaintext.as_bytes().to_vec();
    let mut cipher = Aes256Ctr::new(&RCLONE_OBSCURE_KEY.into(), &iv.into());
    cipher.apply_keystream(&mut buf);
    let mut out = Vec::with_capacity(16 + buf.len());
    out.extend_from_slice(&iv);
    out.extend_from_slice(&buf);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(out)
}

/// Reverses [`obscure`]. Only used to round-trip test the format.
#[cfg(test)]
pub fn reveal(obscured: &str) -> Option<String> {
    use base64::Engine;
    use ctr::cipher::{KeyIvInit, StreamCipher};

    let data = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(obscured).ok()?;
    if data.len() < 16 {
        return None;
    }
    let (iv, ct) = data.split_at(16);
    let mut buf = ct.to_vec();
    let iv: [u8; 16] = iv.try_into().ok()?;
    let mut cipher = Aes256Ctr::new(&RCLONE_OBSCURE_KEY.into(), &iv.into());
    cipher.apply_keystream(&mut buf);
    String::from_utf8(buf).ok()
}

// -------------------------------------------------- dependency detection ---

/// Where the rclone binary was found.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RcloneSource {
    /// On the system PATH.
    Path,
    /// Downloaded by NexTerm into `{data_dir}/bin`.
    Managed,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RcloneInfo {
    pub path: String,
    pub version: Option<String>,
    pub source: RcloneSource,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dependencies {
    pub rclone: Option<RcloneInfo>,
    /// Whether the OS FUSE driver (WinFsp / macFUSE / Linux FUSE) is present.
    pub driver_present: bool,
    /// "winfsp" | "macfuse" | "fuse" — the driver this OS needs.
    pub driver_name: String,
    /// True when both rclone and the driver are available.
    pub ready: bool,
}

/// Parses `rclone version` output ("rclone v1.65.0\n…") into "v1.65.0".
pub fn parse_rclone_version(stdout: &str) -> Option<String> {
    stdout.lines().next().and_then(|l| l.split_whitespace().find(|t| t.starts_with('v')).map(str::to_string))
}

/// The managed rclone path under the data dir (`{data_dir}/bin/rclone[.exe]`).
pub fn managed_rclone_path(data_dir: &Path) -> PathBuf {
    let name = if cfg!(windows) { "rclone.exe" } else { "rclone" };
    data_dir.join("bin").join(name)
}

/// Finds an rclone binary: the managed copy first, then the system PATH.
pub fn find_rclone(data_dir: &Path) -> Option<(PathBuf, RcloneSource)> {
    let managed = managed_rclone_path(data_dir);
    if managed.is_file() {
        return Some((managed, RcloneSource::Managed));
    }
    which::which("rclone").ok().map(|p| (p, RcloneSource::Path))
}

/// The FUSE-family driver name this OS needs.
pub fn driver_name() -> &'static str {
    if cfg!(windows) {
        "winfsp"
    } else if cfg!(target_os = "macos") {
        "macfuse"
    } else {
        "fuse"
    }
}

/// Detects whether the OS filesystem driver that rclone mount needs is present.
///
/// * Windows: WinFsp — look for its installed DLL under Program Files.
/// * macOS: macFUSE — look for its filesystem bundle or libfuse.
/// * Linux: FUSE — `/dev/fuse` exists, or `fusermount`/`fusermount3` is on PATH.
pub fn driver_present() -> bool {
    #[cfg(windows)]
    {
        // WinFsp registers its DLL under %ProgramFiles(x86)%\WinFsp\bin.
        for var in ["ProgramFiles(x86)", "ProgramFiles", "ProgramW6432"] {
            if let Ok(base) = std::env::var(var) {
                let dir = Path::new(&base).join("WinFsp").join("bin");
                if dir.join("winfsp-x64.dll").is_file() || dir.join("winfsp-x86.dll").is_file() {
                    return true;
                }
            }
        }
        false
    }
    #[cfg(target_os = "macos")]
    {
        Path::new("/Library/Filesystems/macfuse.fs").exists()
            || Path::new("/Library/Filesystems/osxfuse.fs").exists()
            || Path::new("/usr/local/lib/libfuse.dylib").exists()
            || Path::new("/usr/local/lib/libosxfuse.dylib").exists()
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Path::new("/dev/fuse").exists() || which::which("fusermount3").is_ok() || which::which("fusermount").is_ok()
    }
    #[cfg(not(any(windows, unix)))]
    {
        false
    }
}

// --------------------------------------------- rclone download + verify ---

/// The rclone release asset names for this OS/arch: `(os, arch)` tokens as used
/// in rclone's download URLs and SHA256SUMS (e.g. "linux", "amd64").
pub fn rclone_os_arch() -> Option<(&'static str, &'static str)> {
    let os = if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "osx"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        return None;
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        "x86" => "386",
        _ => return None,
    };
    Some((os, arch))
}

/// The release zip file name for a given version/os/arch, e.g.
/// `rclone-v1.65.0-linux-amd64.zip`.
pub fn rclone_zip_name(version: &str, os: &str, arch: &str) -> String {
    format!("rclone-{version}-{os}-{arch}.zip")
}

/// Finds the SHA256 hex digest for `filename` in a SHA256SUMS file. Each line is
/// `<hex>  <filename>` (two spaces). Returns the lowercased hex, or `None`.
pub fn checksum_for(sums: &str, filename: &str) -> Option<String> {
    for line in sums.lines() {
        let mut it = line.split_whitespace();
        let (Some(hash), Some(name)) = (it.next(), it.next()) else { continue };
        let name = name.trim_start_matches('*'); // some tools prefix binary files with '*'
        if name == filename && hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit()) {
            return Some(hash.to_ascii_lowercase());
        }
    }
    None
}

/// Lowercase hex SHA256 of `bytes`.
pub fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

// --------------------------------------------------------- live manager ---

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MountState {
    Mounting,
    Mounted,
    Error,
    Unmounted,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MountStatus {
    pub id: String,
    pub session_id: String,
    pub session_name: String,
    pub state: MountState,
    /// The drive letter ("Z:") or mountpoint path.
    pub target: String,
    pub pid: Option<u32>,
    pub started_at: Option<String>,
    pub error: Option<String>,
}

struct Running {
    kill: Option<oneshot::Sender<()>>,
    /// The mountpoint (Unix) used to run `fusermount`/`umount` before killing.
    target: MountTarget,
}

/// Tracks the running `rclone mount` child processes. Mirrors the registry
/// pattern of [`crate::rdp::RdpManager`] and [`crate::tunnels::TunnelManager`].
#[derive(Clone, Default)]
pub struct MountManager {
    running: Arc<Mutex<HashMap<String, Running>>>,
    status: Arc<Mutex<HashMap<String, MountStatus>>>,
    subscriber: Arc<Mutex<Option<Channel<MountStatus>>>>,
}

/// Drops any stderr line that could carry a secret, before it is surfaced.
fn safe_line(line: &str) -> Option<String> {
    let lower = line.to_ascii_lowercase();
    if lower.contains("pass") || lower.contains("secret") || lower.contains("key") || lower.contains("token") {
        return None;
    }
    Some(line.chars().take(400).collect())
}

impl MountManager {
    pub fn subscribe(&self, ch: Channel<MountStatus>) {
        *self.subscriber.lock().unwrap() = Some(ch);
    }

    pub fn statuses(&self) -> Vec<MountStatus> {
        self.status.lock().unwrap().values().cloned().collect()
    }

    pub fn is_mounted(&self, id: &str) -> bool {
        self.running.lock().unwrap().contains_key(id)
    }

    fn set(&self, s: MountStatus) {
        self.status.lock().unwrap().insert(s.id.clone(), s.clone());
        if let Some(ch) = self.subscriber.lock().unwrap().as_ref() {
            let _ = ch.send(s);
        }
    }

    fn update(&self, id: &str, f: impl FnOnce(&mut MountStatus)) {
        let mut guard = self.status.lock().unwrap();
        if let Some(s) = guard.get(id).cloned() {
            let mut s = s;
            f(&mut s);
            guard.insert(id.to_string(), s.clone());
            drop(guard);
            if let Some(ch) = self.subscriber.lock().unwrap().as_ref() {
                let _ = ch.send(s);
            }
        }
    }

    /// Spawns `rclone mount` for `spec` and tracks it. The process runs in the
    /// foreground (no `--daemon`); killing it unmounts the drive on Windows and
    /// is paired with an explicit `fusermount`/`umount` on Unix.
    pub fn mount(&self, rclone: &Path, spec: MountSpec) -> AppResult<MountStatus> {
        if self.is_mounted(&spec.id) {
            return Err(AppError::Validation("this session is already mounted".into()));
        }
        // Create the mountpoint directory on Unix (must exist and be empty).
        if let MountTarget::Path(p) = &spec.target {
            std::fs::create_dir_all(p)?;
        }
        std::fs::create_dir_all(&spec.cache_dir)?;

        let (args, env) = build_command(&spec);
        let mut cmd = Command::new(rclone);
        cmd.args(&args)
            .env_clear_secrets(&env)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child = cmd.spawn().map_err(|e| AppError::Other(format!("cannot start rclone: {e}")))?;

        let pid = child.id();
        let status = MountStatus {
            id: spec.id.clone(),
            session_id: spec.session_id.clone(),
            session_name: spec.session_name.clone(),
            state: MountState::Mounting,
            target: spec.target.display(),
            pid,
            started_at: Some(chrono::Utc::now().to_rfc3339()),
            error: None,
        };
        self.set(status.clone());

        // Surface a trimmed, secret-free tail of stderr for error reporting.
        let tail = Arc::new(Mutex::new(std::collections::VecDeque::<String>::new()));
        if let Some(err) = child.stderr.take() {
            let tail = tail.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(err).lines();
                while let Ok(Some(l)) = lines.next_line().await {
                    if let Some(l) = safe_line(&l) {
                        let mut t = tail.lock().unwrap();
                        t.push_back(l);
                        if t.len() > 20 {
                            t.pop_front();
                        }
                    }
                }
            });
        }

        let (kill_tx, kill_rx) = oneshot::channel();
        self.running
            .lock()
            .unwrap()
            .insert(spec.id.clone(), Running { kill: Some(kill_tx), target: spec.target.clone() });

        // Confirm the mount became ready, then watch for the process exiting.
        let me = self.clone();
        let id = spec.id.clone();
        let target = spec.target.clone();
        tokio::spawn(async move {
            // Poll briefly for readiness while the child is still alive.
            let mut ready = false;
            for _ in 0..40 {
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                match child.try_wait() {
                    Ok(Some(_)) => break, // exited early: handled below
                    Ok(None) => {}        // still running
                    Err(_) => break,
                }
                if target_ready(&target) {
                    ready = true;
                    break;
                }
            }
            if ready {
                me.update(&id, |s| s.state = MountState::Mounted);
            }
            let status = tokio::select! {
                s = child.wait() => s.ok(),
                _ = kill_rx => {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    None
                }
            };
            me.running.lock().unwrap().remove(&id);
            let exited_with_error = status.map(|s| !s.success()).unwrap_or(false);
            if exited_with_error {
                let last = tail.lock().unwrap().back().cloned();
                me.update(&id, |s| {
                    s.state = MountState::Error;
                    s.error = Some(last.unwrap_or_else(|| "rclone exited unexpectedly".into()));
                    s.pid = None;
                });
            } else {
                me.update(&id, |s| {
                    s.state = MountState::Unmounted;
                    s.pid = None;
                });
            }
        });

        Ok(status)
    }

    /// Unmounts a tracked mount: on Unix runs `fusermount -u` / `umount` first
    /// so the kernel releases the mountpoint cleanly, then stops the child.
    pub async fn unmount(&self, id: &str) -> AppResult<()> {
        let target = {
            let mut guard = self.running.lock().unwrap();
            match guard.get_mut(id) {
                Some(r) => {
                    let target = r.target.clone();
                    if let Some(k) = r.kill.take() {
                        // Signal the watcher to kill the child.
                        let _ = k.send(());
                    }
                    Some(target)
                }
                None => None,
            }
        };
        let Some(target) = target else {
            return Err(AppError::NotFound(format!("no active mount '{id}'")));
        };
        // On Unix, ask the kernel to detach the mountpoint (kill alone can leave
        // a stale "Transport endpoint is not connected" mount).
        if let MountTarget::Path(p) = &target {
            unmount_path(p).await;
        }
        Ok(())
    }

    /// Unmounts everything (called at app exit).
    pub fn unmount_all(&self) {
        let ids: Vec<String> = self.running.lock().unwrap().keys().cloned().collect();
        for id in ids {
            // Best-effort synchronous teardown at shutdown.
            let target = self.running.lock().unwrap().get_mut(&id).map(|r| {
                if let Some(k) = r.kill.take() {
                    let _ = k.send(());
                }
                r.target.clone()
            });
            if let Some(MountTarget::Path(p)) = target {
                unmount_path_blocking(&p);
            }
        }
    }

    pub fn forget(&self, id: &str) {
        self.status.lock().unwrap().remove(id);
    }
}

/// True when the mount target looks ready to browse.
fn target_ready(target: &MountTarget) -> bool {
    match target {
        // On Windows the drive letter appears as a path once WinFsp attaches.
        MountTarget::DriveLetter(c) => Path::new(&format!("{c}:\\")).exists(),
        // On Unix, the mountpoint lists at least the FUSE root once mounted.
        MountTarget::Path(p) => std::fs::read_dir(p).map(|mut d| d.next().is_some()).unwrap_or(false),
    }
}

/// Detaches a Unix mountpoint (async context).
async fn unmount_path(p: &Path) {
    let p = p.to_path_buf();
    let _ = tokio::task::spawn_blocking(move || unmount_path_blocking(&p)).await;
}

/// Detaches a Unix mountpoint using the platform tool.
fn unmount_path_blocking(p: &Path) {
    let path = p.as_os_str();
    #[cfg(target_os = "macos")]
    let candidates: [(&str, &[&str]); 2] = [("umount", &[]), ("diskutil", &["unmount"])];
    #[cfg(all(unix, not(target_os = "macos")))]
    let candidates: [(&str, &[&str]); 3] = [("fusermount3", &["-u"]), ("fusermount", &["-u"]), ("umount", &[])];
    #[cfg(not(unix))]
    let candidates: [(&str, &[&str]); 0] = [];

    for (prog, pre) in candidates {
        if which::which(prog).is_err() {
            continue;
        }
        let ok = std::process::Command::new(prog)
            .args(pre)
            .arg(path)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if ok {
            break;
        }
    }
}

/// Small extension so the spawn site reads clearly: set the child's secret env
/// vars without ever logging them.
trait CommandSecrets {
    fn env_clear_secrets(&mut self, env: &[(String, String)]) -> &mut Self;
}

impl CommandSecrets for Command {
    fn env_clear_secrets(&mut self, env: &[(String, String)]) -> &mut Self {
        for (k, v) in env {
            self.env(k, v);
        }
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drive_letter_selection_skips_used() {
        assert_eq!(free_drive_letter(&[]), Some('Z'));
        assert_eq!(free_drive_letter(&['Z']), Some('Y'));
        assert_eq!(free_drive_letter(&['z', 'y']), Some('X')); // case-insensitive
                                                               // All taken -> None.
        let all: Vec<char> = ('D'..='Z').collect();
        assert_eq!(free_drive_letter(&all), None);
        // C: and below are never handed out even when free.
        let all_but_c: Vec<char> = ('D'..='Z').collect();
        assert_eq!(free_drive_letter(&all_but_c), None);
    }

    #[test]
    fn mountpoint_names_are_sanitized() {
        let d = Path::new("/data");
        assert_eq!(mountpoint_path(d, "web-01"), Path::new("/data/mounts/web-01"));
        assert_eq!(mountpoint_path(d, "prod/db server!"), Path::new("/data/mounts/prod-db-server"));
        assert_eq!(sanitize_mount_name("///"), "mount");
        assert_eq!(sanitize_mount_name(".."), "mount");
        assert_eq!(sanitize_mount_name("a..b"), "a-b");
        assert!(!sanitize_mount_name("name").contains('/'));
    }

    fn sftp_spec(pass: Option<String>, key: Option<String>) -> MountSpec {
        MountSpec {
            id: "m1".into(),
            session_id: "s1".into(),
            session_name: "web".into(),
            backend: Backend::Sftp {
                host: "example.com".into(),
                port: 2222,
                user: "root".into(),
                pass_obscured: pass,
                key_file: key,
                known_hosts_file: None,
            },
            target: MountTarget::Path(PathBuf::from("/data/mounts/web")),
            options: VfsOptions::default(),
            cache_dir: PathBuf::from("/data/cache/mounts"),
        }
    }

    #[test]
    fn default_cache_flags_are_tuned_for_latency() {
        // Benchmark-backed defaults: 5m dir cache + 5s attr cache make warm
        // small-file navigation ~16x faster than rclone's 30s/1s defaults.
        let spec = sftp_spec(Some(obscure("x")), None);
        let (args, _) = build_command(&spec);
        let pos = |flag: &str| args.iter().position(|a| a == flag).map(|i| args[i + 1].clone());
        assert_eq!(pos("--dir-cache-time").as_deref(), Some("5m"));
        assert_eq!(pos("--attr-timeout").as_deref(), Some("5s"));
        assert_eq!(pos("--vfs-cache-mode").as_deref(), Some("full"));
    }

    #[test]
    fn known_hosts_content_formats_openssh_lines() {
        assert_eq!(
            known_hosts_content("Example.com", 22, &["ssh-ed25519 AAAAKEY".into()]),
            "example.com ssh-ed25519 AAAAKEY\n"
        );
        assert_eq!(
            known_hosts_content("h", 2222, &["ssh-rsa AAAA".into(), "ssh-ed25519 BBBB".into()]),
            "[h]:2222 ssh-rsa AAAA\n[h]:2222 ssh-ed25519 BBBB\n"
        );
    }

    #[test]
    fn sftp_known_hosts_file_goes_to_env() {
        let spec = MountSpec {
            id: "m1".into(),
            session_id: "s1".into(),
            session_name: "web".into(),
            backend: Backend::Sftp {
                host: "example.com".into(),
                port: 22,
                user: "root".into(),
                pass_obscured: Some(obscure("hunter2")),
                key_file: None,
                known_hosts_file: Some("/data/mounts/known_hosts/example.com_22".into()),
            },
            target: MountTarget::Path(PathBuf::from("/data/mounts/web")),
            options: VfsOptions::default(),
            cache_dir: PathBuf::from("/data/cache/mounts"),
        };
        let (args, env) = build_command(&spec);
        assert!(env
            .iter()
            .any(|(k, v)| k == "RCLONE_SFTP_KNOWN_HOSTS_FILE" && v == "/data/mounts/known_hosts/example.com_22"));
        // The path is not passed on the command line.
        assert!(!args.iter().any(|a| a.contains("known_hosts")));
    }

    #[test]
    fn sftp_password_goes_to_env_not_args() {
        let obscured = obscure("hunter2");
        let spec = sftp_spec(Some(obscured.clone()), None);
        let (args, env) = build_command(&spec);
        // The obscured secret must be in env, never in argv.
        assert!(!args.iter().any(|a| a.contains(&obscured)), "secret leaked into argv: {args:?}");
        assert!(!args.iter().any(|a| a.contains("hunter2")));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_SFTP_PASS" && v == &obscured));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_SFTP_HOST" && v == "example.com"));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_SFTP_PORT" && v == "2222"));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_CONFIG" && (v == "/dev/null" || v == "NUL")));
        // The mount source and target are present as plain args.
        assert_eq!(args[0], "mount");
        assert_eq!(args[1], ":sftp:");
        assert!(args.contains(&"--vfs-cache-mode".to_string()));
        assert!(args.contains(&"full".to_string()));
        assert!(args.contains(&"--vfs-fast-fingerprint".to_string()));
    }

    #[test]
    fn sftp_key_file_sets_key_env() {
        let spec = sftp_spec(None, Some("/home/u/.ssh/id_ed25519".into()));
        let (_args, env) = build_command(&spec);
        assert!(env.iter().any(|(k, v)| k == "RCLONE_SFTP_KEY_FILE" && v == "/home/u/.ssh/id_ed25519"));
        assert!(!env.iter().any(|(k, _)| k == "RCLONE_SFTP_PASS"));
    }

    #[test]
    fn s3_secret_goes_to_env_not_args_with_endpoint_and_path_style() {
        let spec = MountSpec {
            id: "m2".into(),
            session_id: "s2".into(),
            session_name: "minio".into(),
            backend: Backend::S3 {
                provider: "Other".into(),
                access_key: "AKIA".into(),
                secret_key: "supersecret".into(),
                endpoint: Some("https://minio.example.com".into()),
                region: "us-east-1".into(),
                force_path_style: true,
                bucket: Some("data".into()),
            },
            target: MountTarget::DriveLetter('Z'),
            options: VfsOptions::default(),
            cache_dir: PathBuf::from("/data/cache/mounts"),
        };
        let (args, env) = build_command(&spec);
        assert!(!args.iter().any(|a| a.contains("supersecret")), "S3 secret leaked into argv");
        assert!(!args.iter().any(|a| a.contains("AKIA")));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_S3_SECRET_ACCESS_KEY" && v == "supersecret"));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_S3_ACCESS_KEY_ID" && v == "AKIA"));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_S3_ENDPOINT" && v == "https://minio.example.com"));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_S3_FORCE_PATH_STYLE" && v == "true"));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_S3_ENV_AUTH" && v == "false"));
        assert_eq!(args[1], ":s3:data");
        assert_eq!(args[2], "Z:");
    }

    #[test]
    fn s3_root_source_without_bucket() {
        let spec = MountSpec {
            id: "m3".into(),
            session_id: "s3".into(),
            session_name: "aws".into(),
            backend: Backend::S3 {
                provider: "AWS".into(),
                access_key: "AKIA".into(),
                secret_key: "x".into(),
                endpoint: None,
                region: "eu-west-1".into(),
                force_path_style: false,
                bucket: None,
            },
            target: MountTarget::Path(PathBuf::from("/m")),
            options: VfsOptions::default(),
            cache_dir: PathBuf::from("/c"),
        };
        let (args, env) = build_command(&spec);
        assert_eq!(args[1], ":s3:");
        assert!(!env.iter().any(|(k, _)| k == "RCLONE_S3_ENDPOINT"));
    }

    #[test]
    fn obscure_roundtrips_and_hides_plaintext() {
        for pw in ["", "hunter2", "pâsswörd with spaces & symbols!", "a".repeat(200).as_str()] {
            let o = obscure(pw);
            assert_ne!(o, pw);
            assert!(!o.contains(pw) || pw.is_empty());
            assert_eq!(reveal(&o).as_deref(), Some(pw));
        }
        // Two obscurings of the same password differ (random IV).
        assert_ne!(obscure("same"), obscure("same"));
    }

    #[test]
    fn vfs_overrides_validate() {
        let base = VfsOptions::default();
        let good = VfsOverrides {
            cache_mode: Some("writes".into()),
            cache_max_size: Some("20G".into()),
            read_ahead: Some("256M".into()),
            transfers: Some(16),
            ..Default::default()
        };
        let v = base.clone().with_overrides(&good).unwrap();
        assert_eq!(v.cache_mode, "writes");
        assert_eq!(v.cache_max_size, "20G");
        assert_eq!(v.transfers, 16);

        assert!(base
            .clone()
            .with_overrides(&VfsOverrides { cache_mode: Some("bogus".into()), ..Default::default() })
            .is_err());
        assert!(base
            .clone()
            .with_overrides(&VfsOverrides { cache_max_size: Some("10 gigs".into()), ..Default::default() })
            .is_err());
        assert!(base.clone().with_overrides(&VfsOverrides { transfers: Some(0), ..Default::default() }).is_err());
        assert!(base.with_overrides(&VfsOverrides { read_ahead: Some("12$M".into()), ..Default::default() }).is_err());
    }

    #[test]
    fn rclone_version_parsing() {
        assert_eq!(parse_rclone_version("rclone v1.65.0\n- os/version: linux\n").as_deref(), Some("v1.65.0"));
        assert_eq!(parse_rclone_version("rclone v1.68.1").as_deref(), Some("v1.68.1"));
        assert_eq!(parse_rclone_version(""), None);
        assert_eq!(parse_rclone_version("garbage output"), None);
    }

    #[test]
    fn checksum_lookup() {
        let sums = "\
aaaa0000000000000000000000000000000000000000000000000000000000bb  rclone-v1.65.0-linux-amd64.zip
ccdd1111111111111111111111111111111111111111111111111111111111ee  rclone-v1.65.0-osx-arm64.zip
";
        assert_eq!(
            checksum_for(sums, "rclone-v1.65.0-linux-amd64.zip").as_deref(),
            Some("aaaa0000000000000000000000000000000000000000000000000000000000bb")
        );
        assert_eq!(checksum_for(sums, "rclone-v1.65.0-windows-amd64.zip"), None);
        // A too-short / malformed hash is rejected.
        assert_eq!(checksum_for("short  rclone.zip", "rclone.zip"), None);
    }

    #[test]
    fn zip_name_and_os_arch_tokens() {
        assert_eq!(rclone_zip_name("v1.65.0", "linux", "amd64"), "rclone-v1.65.0-linux-amd64.zip");
        // Whatever this host is, the tokens must be non-empty when supported.
        if let Some((os, arch)) = rclone_os_arch() {
            assert!(!os.is_empty() && !arch.is_empty());
        }
    }

    #[test]
    fn safe_line_drops_secret_bearing_lines() {
        assert!(safe_line("Failed to create file system: couldn't connect: password rejected").is_none());
        assert!(safe_line("NOTICE: mount ready").is_some());
        assert!(safe_line("secret access key invalid").is_none());
    }

    #[test]
    fn sha256_known_vector() {
        // SHA256("abc")
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}
