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
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::ipc::Channel;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Notify;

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

/// Picks the Windows drive letter for a mount, honoring a user's preference:
/// the `preferred` letter when it is free (not in `used`), otherwise a fallback
/// free letter chosen by [`free_drive_letter`]. Returns `None` only when no
/// letter is free at all. `used` and `preferred` are matched case-insensitively.
/// Pure and unit-tested; the live `choose_target` adds the OS-occupied letters.
pub fn choose_drive_letter(preferred: Option<char>, used: &[char]) -> Option<char> {
    let used_up: Vec<char> = used.iter().map(|c| c.to_ascii_uppercase()).collect();
    if let Some(p) = preferred {
        let p = p.to_ascii_uppercase();
        if p.is_ascii_uppercase() && !used_up.contains(&p) {
            return Some(p);
        }
    }
    free_drive_letter(&used_up)
}

/// Drive letters currently occupied at the OS level — existing disks, mapped
/// network drives, or a leftover mount still holding a letter (e.g. an orphaned
/// rclone from a previous crash). Windows only; empty elsewhere. Used so the app
/// never auto-picks a letter that would make rclone fail with "mountpoint path
/// already exists".
pub fn occupied_drive_letters() -> Vec<char> {
    #[cfg(windows)]
    {
        ('A'..='Z').filter(|c| std::path::Path::new(&format!("{c}:\\")).exists()).collect()
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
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
        /// Trusted host keys as OpenSSH `"<algo> <base64>"` entries. rclone pins
        /// these and restricts the host-key algorithms to their types, so it
        /// verifies the server and refuses an unknown or changed key — unlike a
        /// known_hosts file, which rejects a server that offers a different key
        /// type than the one we stored ("knownhosts: key mismatch").
        host_keys: Vec<String>,
        /// Remote subtree to expose as the drive root (e.g. "/home/deploy",
        /// "/var/www"). `None`/empty mounts the login (home) directory. This is a
        /// path on the SAME server, exposed through the SFTP source string, not a
        /// change of credentials.
        remote_path: Option<String>,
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
    /// An SMB/CIFS network share (Windows file share, Samba). Not tied to an SSH
    /// session: the server, share and credentials are defined directly. There is
    /// no SSH-style host-key pinning for SMB (the concept does not apply).
    Smb {
        host: String,
        /// The share name (required); the remote path is exposed under it.
        share: String,
        /// Optional Windows/AD domain (NTLM).
        domain: Option<String>,
        user: String,
        /// rclone-obscured password (see [`obscure`]); `None` for a guest share.
        pass_obscured: Option<String>,
        /// Remote subtree under the share to expose as the drive root.
        remote_path: Option<String>,
    },
    /// A WebDAV server (ownCloud/Nextcloud/other). TLS to an `https://` URL relies
    /// on system trust; there is no SSH-style host-key pinning (it does not apply).
    WebDav {
        /// Full server URL, e.g. "https://dav.example.com/remote.php/webdav".
        url: String,
        /// rclone vendor hint ("nextcloud", "owncloud", "sharepoint", "other").
        vendor: Option<String>,
        user: String,
        pass_obscured: Option<String>,
        /// Remote subtree to expose as the drive root.
        remote_path: Option<String>,
    },
    /// An FTP / FTPS server. FTPS (explicit TLS) relies on system trust; there is
    /// no SSH-style host-key pinning (it does not apply).
    Ftp {
        host: String,
        port: u16,
        user: String,
        pass_obscured: Option<String>,
        /// Use explicit FTPS (AUTH TLS) over the control connection.
        explicit_tls: bool,
        /// Remote subtree to expose as the drive root.
        remote_path: Option<String>,
    },
}

impl Backend {
    /// The rclone "backend as remote" source string (never contains a secret).
    pub(crate) fn source(&self) -> String {
        match self {
            // `:sftp:` with no path mounts the login (home) directory; a remote
            // path exposes that subtree as the drive root instead.
            Backend::Sftp { remote_path, .. } => {
                format!(":sftp:{}", normalize_remote_path(remote_path.as_deref().unwrap_or_default()))
            }
            Backend::S3 { bucket, .. } => match bucket {
                Some(b) => format!(":s3:{b}"),
                None => ":s3:".into(),
            },
            // `:smb:share` mounts the share root; a remote subpath is exposed
            // under the share as `:smb:share/sub`. The share is required.
            Backend::Smb { share, remote_path, .. } => {
                let share = share.trim().trim_matches('/');
                let sub = normalize_remote_path(remote_path.as_deref().unwrap_or_default());
                let sub = sub.trim_start_matches('/');
                if sub.is_empty() {
                    format!(":smb:{share}")
                } else {
                    format!(":smb:{share}/{sub}")
                }
            }
            // WebDAV/FTP paths are relative to the server root; `:webdav:`/`:ftp:`
            // mount the root, a remote subpath exposes that subtree.
            Backend::WebDav { remote_path, .. } => {
                format!(":webdav:{}", normalize_remote_path(remote_path.as_deref().unwrap_or_default()))
            }
            Backend::Ftp { remote_path, .. } => {
                format!(":ftp:{}", normalize_remote_path(remote_path.as_deref().unwrap_or_default()))
            }
        }
    }

    /// Backend options + secrets as environment variables for the child only.
    fn env(&self) -> Vec<(String, String)> {
        match self {
            Backend::Sftp { host, port, user, pass_obscured, key_file, host_keys, remote_path: _ } => {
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
                // Pin the trusted host keys: rclone verifies the server, forces
                // the host-key algorithm to a trusted type (avoiding the false
                // "knownhosts: key mismatch" a known_hosts file gives when rclone
                // negotiates a different key type than the one we stored), and
                // refuses a changed key. rclone pins at most 16 keys.
                if !host_keys.is_empty() {
                    let pinned = host_keys.iter().map(|k| k.trim()).take(16).collect::<Vec<_>>().join(",");
                    e.push(("RCLONE_SFTP_HOST_KEYS".into(), pinned));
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
            Backend::Smb { host, share: _, domain, user, pass_obscured, remote_path: _ } => {
                let mut e = vec![("RCLONE_SMB_HOST".into(), host.clone()), ("RCLONE_SMB_USER".into(), user.clone())];
                if let Some(d) = domain.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
                    e.push(("RCLONE_SMB_DOMAIN".into(), d.to_string()));
                }
                if let Some(p) = pass_obscured {
                    e.push(("RCLONE_SMB_PASS".into(), p.clone()));
                }
                e
            }
            Backend::WebDav { url, vendor, user, pass_obscured, remote_path: _ } => {
                let mut e = vec![
                    ("RCLONE_WEBDAV_URL".into(), url.clone()),
                    // rclone requires a vendor; "other" is the generic default.
                    (
                        "RCLONE_WEBDAV_VENDOR".into(),
                        vendor.as_deref().map(str::trim).filter(|v| !v.is_empty()).unwrap_or("other").to_string(),
                    ),
                ];
                if !user.is_empty() {
                    e.push(("RCLONE_WEBDAV_USER".into(), user.clone()));
                }
                if let Some(p) = pass_obscured {
                    e.push(("RCLONE_WEBDAV_PASS".into(), p.clone()));
                }
                e
            }
            Backend::Ftp { host, port, user, pass_obscured, explicit_tls, remote_path: _ } => {
                let mut e = vec![
                    ("RCLONE_FTP_HOST".into(), host.clone()),
                    ("RCLONE_FTP_PORT".into(), port.to_string()),
                    ("RCLONE_FTP_EXPLICIT_TLS".into(), explicit_tls.to_string()),
                    // Never block on an interactive password prompt.
                    ("RCLONE_FTP_ASK_PASSWORD".into(), "false".into()),
                ];
                // Empty user lets rclone default to "anonymous".
                if !user.is_empty() {
                    e.push(("RCLONE_FTP_USER".into(), user.clone()));
                }
                if let Some(p) = pass_obscured {
                    e.push(("RCLONE_FTP_PASS".into(), p.clone()));
                }
                e
            }
        }
    }

    /// The secret values that could appear in this backend's rclone process and
    /// must therefore be masked out of any diagnostic line (see [`Redactor`]).
    /// For SFTP that is the obscured password actually handed to rclone (the
    /// plaintext is never passed to the child, so it cannot reach rclone's
    /// stderr); for S3 it is the access key id and the secret access key.
    fn secret_values(&self) -> Vec<String> {
        match self {
            Backend::Sftp { pass_obscured, .. } => pass_obscured.iter().cloned().collect(),
            Backend::S3 { access_key, secret_key, .. } => vec![access_key.clone(), secret_key.clone()],
            Backend::Smb { pass_obscured, .. }
            | Backend::WebDav { pass_obscured, .. }
            | Backend::Ftp { pass_obscured, .. } => pass_obscured.iter().cloned().collect(),
        }
    }
}

/// Normalizes the remote path for the rclone SFTP source. rclone treats `:sftp:`
/// (empty) as the login/home directory and `:sftp:/` as the server filesystem
/// root. So:
/// * blank → "" (home — the default)
/// * "/" or "///" → "/" (server root); NOT "" (the earlier bug mounted "/" as the home dir, e.g. /root)
/// * "/etc/ssh/" → "/etc/ssh" (absolute, trailing slash trimmed)
/// * "projects/" → "projects" (kept home-relative; no leading slash added)
fn normalize_remote_path(path: &str) -> String {
    let t = path.trim();
    if t.is_empty() {
        return String::new();
    }
    let body = t.trim_end_matches('/');
    if body.is_empty() {
        // The path was only slashes: the server filesystem root.
        return "/".to_string();
    }
    body.to_string()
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
    /// The rclone child exited unexpectedly after the drive was mounted; a
    /// bounded, backing-off remount is in progress.
    Reconnecting,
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
    /// Set to `true` by [`MountManager::unmount`]/[`MountManager::unmount_all`]
    /// before the child is stopped, so the supervisor can tell a user-initiated
    /// unmount (no retry) from an unexpected exit (retry with backoff).
    intentional: Arc<AtomicBool>,
    /// Wakes the supervisor out of its wait/backoff as soon as an unmount is
    /// requested — also used by [`MountManager::force_retry`] to cut a reconnect
    /// backoff short.
    stop: Arc<Notify>,
    /// The mountpoint (Unix) used to run `fusermount`/`umount` before killing.
    target: MountTarget,
    /// The supervisor's current reconnect attempt counter, shared so a manual
    /// force-retry can reset the budget to 0 while the supervisor is backing off.
    attempt: Arc<AtomicU32>,
}

/// Tracks the running `rclone mount` child processes. Mirrors the registry
/// pattern of [`crate::rdp::RdpManager`] and [`crate::tunnels::TunnelManager`].
#[derive(Clone, Default)]
pub struct MountManager {
    running: Arc<Mutex<HashMap<String, Running>>>,
    status: Arc<Mutex<HashMap<String, MountStatus>>>,
    /// The [`MountSpec`] each mount was started from, retained so a failed or
    /// stopped mount can be re-armed ([`MountManager::remount`]) without
    /// re-prompting for secrets (the spec already carries the obscured
    /// password / key path). Populated when a mount starts, KEPT when it errors
    /// (so retry is possible), and removed only on an intentional unmount/clear.
    specs: Arc<Mutex<HashMap<String, MountSpec>>>,
    subscriber: Arc<Mutex<Option<Channel<MountStatus>>>>,
}

/// How many times an unexpectedly-dropped mount is remounted before giving up
/// and moving to `Error` (never an infinite loop). Paired with the escalating
/// [`reconnect_backoff`] schedule: 5s → 30s → 60s → 120s, then stop. The manual
/// Retry button re-arms a fresh budget via [`MountManager::remount`].
const MAX_RECONNECTS: u32 = 4;

/// Masks known secret *values* out of a diagnostic line while keeping the line
/// itself, so genuine errors ("host key mismatch", "NoSuchBucket", "no such
/// host", "AccessDenied") still reach the user instead of being swallowed by a
/// keyword filter. Built from the concrete secrets of a single mount.
#[derive(Clone, Default)]
pub struct Redactor {
    /// Secret values to mask, longest first so a secret containing a shorter one
    /// is fully masked.
    secrets: Vec<String>,
}

impl Redactor {
    /// Builds a redactor from a mount's secret values. Empty strings are ignored.
    pub fn new(mut secrets: Vec<String>) -> Self {
        secrets.retain(|s| !s.is_empty());
        secrets.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
        secrets.dedup();
        Self { secrets }
    }

    /// Returns `line` with every known secret value replaced by `***` and the
    /// result truncated to a sane length. The line is always kept.
    pub fn redact(&self, line: &str) -> String {
        let mut out = line.to_string();
        for s in &self.secrets {
            if out.contains(s.as_str()) {
                out = out.replace(s.as_str(), "***");
            }
        }
        out.chars().take(400).collect()
    }
}

/// Pure readiness predicate for a Unix FUSE mountpoint: once a filesystem is
/// mounted, the mountpoint's device id (`st_dev`) differs from its parent
/// directory's. This holds even when the mounted remote is completely empty, so
/// an empty S3 bucket or empty SFTP home still flips Mounting → Mounted (the old
/// non-empty `read_dir` check left those stuck in Mounting forever).
#[cfg(unix)]
fn unix_mountpoint_ready(dev_of_target: u64, dev_of_parent: u64) -> bool {
    dev_of_target != dev_of_parent
}

/// Backoff before reconnect `attempt` (0-based): a gentle, escalating schedule
/// of 5s, 30s, 60s, 120s, capped at 120s — so a flapping mount is retried a
/// handful of times with growing gaps rather than hammered. Pure and
/// unit-tested.
fn reconnect_backoff(attempt: u32) -> Duration {
    let secs = match attempt {
        0 => 5,
        1 => 30,
        2 => 60,
        _ => 120,
    };
    Duration::from_secs(secs)
}

/// Whether another remount should be attempted after a child exit. A
/// user-initiated unmount (`intentional`) never retries; neither does a mount
/// that never became ready (a config/auth failure, surfaced immediately as an
/// error rather than hidden behind retries); retries are bounded by
/// `max_retries`. Pure and unit-tested.
fn should_reconnect(intentional: bool, ever_ready: bool, attempt: u32, max_retries: u32) -> bool {
    !intentional && ever_ready && attempt < max_retries
}

/// Maps a fatal rclone startup error that retrying can NEVER fix to a friendly,
/// actionable message; returns `None` for an ordinary (retryable) drop. Without
/// this, a conflict like a drive letter already in use makes the supervisor
/// retry-loop (each attempt fails identically). Pure and unit-tested.
fn fatal_mount_error(detail: &str) -> Option<String> {
    let d = detail.to_lowercase();
    if d.contains("mountpoint path already exists") || (d.contains("mountpoint") && d.contains("already exists")) {
        Some(
            "that drive letter or mountpoint is already in use — unmount it (or pick another drive letter), then retry"
                .into(),
        )
    } else if d.contains("cannot find winfsp") || (d.contains("winfsp") && d.contains("not")) {
        Some("WinFsp is required to mount a drive on Windows — install it, then retry".into())
    } else {
        None
    }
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
    /// is paired with an explicit `fusermount`/`umount` on Unix. A supervisor
    /// task confirms readiness, streams status, and — on an *unexpected* exit of
    /// a mount that had become ready — remounts with bounded exponential backoff.
    pub fn mount(&self, rclone: &Path, spec: MountSpec) -> AppResult<MountStatus> {
        if self.is_mounted(&spec.id) {
            return Err(AppError::Validation("this session is already mounted".into()));
        }
        // Refuse a second mount on a drive letter / path an active mount already
        // holds: two mounts on the same "Z:" make rclone fail with "mountpoint
        // path already exists" and then retry-loop.
        let target_disp = spec.target.display();
        if self
            .statuses()
            .iter()
            .any(|s| s.target == target_disp && !matches!(s.state, MountState::Error | MountState::Unmounted))
        {
            return Err(AppError::Validation(format!(
                "{target_disp} is already in use by another mount — unmount it first or choose another drive letter"
            )));
        }
        // Create the mountpoint directory on Unix (must exist and be empty).
        if let MountTarget::Path(p) = &spec.target {
            std::fs::create_dir_all(p)?;
        }
        std::fs::create_dir_all(&spec.cache_dir)?;

        // Spawn the first child synchronously so a bad binary / permission error
        // is reported to the caller instead of being swallowed by the supervisor.
        let rclone = rclone.to_path_buf();
        let child = spawn_rclone(&rclone, &spec).map_err(|e| AppError::Other(format!("cannot start rclone: {e}")))?;

        let status = MountStatus {
            id: spec.id.clone(),
            session_id: spec.session_id.clone(),
            session_name: spec.session_name.clone(),
            state: MountState::Mounting,
            target: spec.target.display(),
            pid: child.id(),
            started_at: Some(chrono::Utc::now().to_rfc3339()),
            error: None,
        };
        self.set(status.clone());

        // Retain the spec so a later failure can be retried without re-prompting.
        self.specs.lock().unwrap().insert(spec.id.clone(), spec.clone());

        let intentional = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(Notify::new());
        let attempt = Arc::new(AtomicU32::new(0));
        self.running.lock().unwrap().insert(
            spec.id.clone(),
            Running {
                intentional: intentional.clone(),
                stop: stop.clone(),
                target: spec.target.clone(),
                attempt: attempt.clone(),
            },
        );

        let me = self.clone();
        tokio::spawn(async move {
            me.supervise(rclone, spec, child, intentional, stop, attempt).await;
        });

        Ok(status)
    }

    /// Readiness-confirm → run → reconnect loop for one tracked mount. Owns the
    /// child across reconnect attempts and always removes the mount from the
    /// registry before returning.
    async fn supervise(
        &self,
        rclone: PathBuf,
        spec: MountSpec,
        initial_child: Child,
        intentional: Arc<AtomicBool>,
        stop: Arc<Notify>,
        attempt: Arc<AtomicU32>,
    ) {
        let id = spec.id.clone();
        let target = spec.target.clone();
        let redactor = Redactor::new(spec.backend.secret_values());

        let mut ever_ready = false;
        let mut pending_child: Option<Child> = Some(initial_child);

        loop {
            // (Re)spawn the child for this attempt.
            let mut child = match pending_child.take() {
                Some(c) => c,
                None => match spawn_rclone(&rclone, &spec) {
                    Ok(c) => {
                        self.update(&id, |s| s.pid = c.id());
                        c
                    }
                    Err(e) => {
                        // Spawning failed mid-reconnect: back off or give up.
                        if intentional.load(Ordering::SeqCst) || attempt.load(Ordering::SeqCst) >= MAX_RECONNECTS {
                            self.finish_error(&id, format!("could not restart rclone: {e}"));
                            return;
                        }
                        let n = attempt.fetch_add(1, Ordering::SeqCst) + 1;
                        if self.backoff_or_stop(&id, n, &intentional, &stop).await {
                            return;
                        }
                        continue;
                    }
                },
            };

            // Per-attempt secret-redacted stderr tail for error reporting.
            let tail = Arc::new(Mutex::new(std::collections::VecDeque::<String>::new()));
            if let Some(err) = child.stderr.take() {
                let tail = tail.clone();
                let redactor = redactor.clone();
                let log_id = id.clone();
                tokio::spawn(async move {
                    let mut lines = BufReader::new(err).lines();
                    while let Ok(Some(l)) = lines.next_line().await {
                        let line = redactor.redact(&l);
                        // Mirror rclone's own log (NOTICE level, secret-redacted) into
                        // the app log file so a Diagnostics bundle carries it.
                        tracing::info!(target: "rclone", mount = %log_id, "{line}");
                        let mut t = tail.lock().unwrap();
                        t.push_back(line);
                        if t.len() > 20 {
                            t.pop_front();
                        }
                    }
                });
            }

            // Poll for readiness while the child is alive and no stop is pending.
            let mut ready = false;
            for _ in 0..40 {
                tokio::time::sleep(Duration::from_millis(250)).await;
                if intentional.load(Ordering::SeqCst) {
                    break;
                }
                match child.try_wait() {
                    Ok(Some(_)) => break, // exited early: handled below
                    Ok(None) => {}
                    Err(_) => break,
                }
                if target_ready(&target) {
                    ready = true;
                    break;
                }
            }
            if ready {
                ever_ready = true;
                attempt.store(0, Ordering::SeqCst); // a healthy mount resets the backoff budget
                let pid = child.id();
                self.update(&id, |s| {
                    s.state = MountState::Mounted;
                    s.error = None;
                    s.pid = pid;
                });
            }

            // Wait for the child to exit or for an unmount request. The exit
            // status itself is not surfaced raw; the redacted stderr tail carries
            // the human-readable detail.
            tokio::select! {
                _ = child.wait() => {}
                _ = stop.notified() => {}
            }

            // An unmount request (intentional) always wins, even if it raced the
            // child's own exit.
            if intentional.load(Ordering::SeqCst) {
                let _ = child.kill().await; // no-op if already exited
                let _ = child.wait().await;
                self.running.lock().unwrap().remove(&id);
                self.update(&id, |s| {
                    s.state = MountState::Unmounted;
                    s.pid = None;
                });
                return;
            }

            // Unexpected exit. Clear any stale mountpoint before deciding.
            if let MountTarget::Path(p) = &target {
                unmount_path(p).await;
            }

            // Record why the drive dropped so a diagnostics bundle shows the
            // cause (missing driver, lost SSH, VFS error, ...), not just silence.
            let last = tail.lock().unwrap().back().cloned();
            tracing::warn!(
                mount = %id,
                attempt = attempt.load(Ordering::SeqCst),
                ever_ready,
                detail = last.as_deref().unwrap_or("rclone exited unexpectedly"),
                "mount dropped unexpectedly"
            );

            // A fatal startup error (drive letter in use, WinFsp missing, ...) can
            // never be fixed by retrying — fail now with a clear message instead of
            // looping. This also guards against a false "ever_ready" when the drive
            // letter merely pre-existed (a conflicting mount).
            if let Some(msg) = last.as_deref().and_then(fatal_mount_error) {
                self.finish_error(&id, msg);
                return;
            }

            if !should_reconnect(false, ever_ready, attempt.load(Ordering::SeqCst), MAX_RECONNECTS) {
                self.finish_error(&id, last.unwrap_or_else(|| "rclone exited unexpectedly".into()));
                return;
            }

            // Back off, then loop to respawn. A force-retry may have reset the
            // counter to 0 while we were running, giving a fresh budget.
            let n = attempt.fetch_add(1, Ordering::SeqCst) + 1;
            if self.backoff_or_stop(&id, n, &intentional, &stop).await {
                return;
            }
        }
    }

    /// Surfaces the "reconnecting" state, then sleeps for the attempt's backoff.
    /// Returns `true` if an unmount was requested during the wait (caller must
    /// return), having already recorded the Unmounted state.
    async fn backoff_or_stop(&self, id: &str, attempt: u32, intentional: &Arc<AtomicBool>, stop: &Arc<Notify>) -> bool {
        self.update(id, |s| {
            s.state = MountState::Reconnecting;
            s.pid = None;
            s.error = Some(format!("reconnecting (attempt {attempt}/{MAX_RECONNECTS})"));
        });
        let delay = reconnect_backoff(attempt - 1);
        tokio::select! {
            _ = tokio::time::sleep(delay) => {}
            _ = stop.notified() => {}
        }
        if intentional.load(Ordering::SeqCst) {
            self.running.lock().unwrap().remove(id);
            self.update(id, |s| {
                s.state = MountState::Unmounted;
                s.pid = None;
            });
            return true;
        }
        false
    }

    /// Records a terminal error state and drops the mount from the registry.
    fn finish_error(&self, id: &str, msg: String) {
        self.running.lock().unwrap().remove(id);
        self.update(id, |s| {
            s.state = MountState::Error;
            s.error = Some(msg);
            s.pid = None;
        });
    }

    /// The retained [`MountSpec`] for a mount id, if any. Present for every mount
    /// that is running, reconnecting or sitting in a terminal `Error` state, so a
    /// retry can re-arm it without re-prompting; absent after an intentional
    /// unmount/clear, or when the app was restarted (nothing to retry from).
    pub fn retained_spec(&self, id: &str) -> Option<MountSpec> {
        self.specs.lock().unwrap().get(id).cloned()
    }

    /// Force-retries a mount that is currently `Reconnecting`: resets its backoff
    /// budget to a fresh start and wakes the supervisor so it respawns rclone
    /// immediately instead of waiting out the current backoff. Returns the
    /// updated status, or `None` when the mount is not running or is not in the
    /// `Reconnecting` state (so a healthy `Mounted` mount is never disturbed —
    /// an `Error` row is re-armed through [`MountManager::remount`] instead).
    pub fn force_retry(&self, id: &str) -> Option<MountStatus> {
        let reconnecting =
            matches!(self.status.lock().unwrap().get(id).map(|s| s.state), Some(MountState::Reconnecting));
        if !reconnecting {
            return None;
        }
        let guard = self.running.lock().unwrap();
        let running = guard.get(id)?;
        // Fresh attempt budget, then cut the backoff short.
        running.attempt.store(0, Ordering::SeqCst);
        running.stop.notify_one();
        drop(guard);
        self.update(id, |s| {
            s.error = Some("retrying now…".into());
        });
        self.status.lock().unwrap().get(id).cloned()
    }

    /// Stops a running mount, or clears a non-running (terminal `Error`/
    /// `Unmounted`) one.
    ///
    /// * **Running** (including `Reconnecting`): marks it intentional (so the
    ///   supervisor does not retry), wakes the supervisor, and on Unix runs
    ///   `fusermount -u` / `umount` so the kernel releases the mountpoint cleanly.
    /// * **Not running but still shown** (an errored or already-unmounted row the
    ///   supervisor removed from `running` but left in `status`): treats this as a
    ///   "clear/dismiss" — drops the retained spec, broadcasts a final `Unmounted`
    ///   state so the UI row disappears, and removes the row from `status`.
    ///
    /// Either way the retained spec is dropped (an intentional stop is not
    /// retried), and `Ok(())` is returned when the id was known. Only a genuinely
    /// unknown id yields `NotFound`.
    pub async fn unmount(&self, id: &str) -> AppResult<()> {
        let target = {
            let guard = self.running.lock().unwrap();
            match guard.get(id) {
                Some(r) => {
                    r.intentional.store(true, Ordering::SeqCst);
                    r.stop.notify_one();
                    Some(r.target.clone())
                }
                None => None,
            }
        };
        // An intentional stop is never retried: forget the spec on either path.
        self.specs.lock().unwrap().remove(id);

        if let Some(target) = target {
            // On Unix, ask the kernel to detach the mountpoint (kill alone can
            // leave a stale "Transport endpoint is not connected" mount). The
            // supervisor records the Unmounted state and drops it from `running`.
            if let MountTarget::Path(p) = &target {
                unmount_path(p).await;
            }
            return Ok(());
        }

        // Not running. If it is a known (terminal) row, clear/dismiss it; the
        // broadcast of the final Unmounted state makes the UI row disappear.
        if self.status.lock().unwrap().contains_key(id) {
            self.update(id, |s| {
                s.state = MountState::Unmounted;
                s.pid = None;
                s.error = None;
            });
            self.status.lock().unwrap().remove(id);
            return Ok(());
        }

        Err(AppError::NotFound(format!("no active mount '{id}'")))
    }

    /// Unmounts everything (called at app exit).
    pub fn unmount_all(&self) {
        let items: Vec<(Arc<AtomicBool>, Arc<Notify>, MountTarget)> = {
            let guard = self.running.lock().unwrap();
            guard.values().map(|r| (r.intentional.clone(), r.stop.clone(), r.target.clone())).collect()
        };
        for (intentional, stop, target) in items {
            intentional.store(true, Ordering::SeqCst);
            stop.notify_one();
            // Best-effort synchronous teardown at shutdown (kill_on_drop handles
            // the child when the supervisor task is dropped with the runtime).
            if let MountTarget::Path(p) = target {
                unmount_path_blocking(&p);
            }
        }
    }

    pub fn forget(&self, id: &str) {
        self.status.lock().unwrap().remove(id);
        self.specs.lock().unwrap().remove(id);
    }
}

/// Spawns one `rclone mount` child with secrets in the environment only.
fn spawn_rclone(rclone: &Path, spec: &MountSpec) -> std::io::Result<Child> {
    let (args, env) = build_command(spec);
    let mut cmd = Command::new(rclone);
    cmd.args(&args)
        .env_clear_secrets(&env)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // Windows: don't pop a console window on every (re)spawn. Without this a
    // flapping mount opens a visible terminal window on each reconnect.
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    cmd.spawn()
}

/// Best-effort cleanup of stale FUSE mountpoints left under `{data_dir}/mounts`
/// by a previous hard crash (which shows as "Transport endpoint is not
/// connected"). Called once at startup; safe when the mounts dir is absent.
///
/// On Unix, each entry under `mounts/` (except the app's `known_hosts` dir) that
/// is a disconnected/stale mount or a leftover mountpoint is force-detached with
/// the platform unmount tool and its now-empty directory removed. On non-Unix
/// this is a no-op (WinFsp detaches on process death). Never blocks or errors
/// the caller: every failure is logged and skipped.
pub fn reconcile_orphan_mounts(data_dir: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let mounts_dir = data_dir.join("mounts");
        let Ok(entries) = std::fs::read_dir(&mounts_dir) else {
            return; // absent or unreadable: nothing to reconcile
        };
        let parent_dev = std::fs::metadata(&mounts_dir).map(|m| m.dev()).ok();
        for entry in entries.flatten() {
            let path = entry.path();
            // The app keeps its known_hosts files here too; never touch them.
            if path.file_name().is_some_and(|n| n == "known_hosts") {
                continue;
            }
            // A regular file is never a mountpoint; leave it.
            let dirent_is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(true);
            // stat() fails (ENOTCONN) on a stale/disconnected FUSE mount.
            let stale_or_mounted = match std::fs::metadata(&path) {
                Err(_) => true,
                Ok(m) => matches!(parent_dev, Some(pd) if m.dev() != pd),
            };
            if stale_or_mounted {
                tracing::warn!(path = %path.display(), "clearing orphaned mountpoint left by a previous run");
                unmount_path_blocking(&path);
                let _ = std::fs::remove_dir(&path); // only if now empty
            } else if dirent_is_dir {
                // A plain leftover directory: remove only if empty.
                let _ = std::fs::remove_dir(&path);
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = data_dir;
    }
}

/// True when the mount target looks ready to browse.
fn target_ready(target: &MountTarget) -> bool {
    match target {
        // On Windows the drive letter appears as a path once WinFsp attaches.
        MountTarget::DriveLetter(c) => Path::new(&format!("{c}:\\")).exists(),
        #[cfg(unix)]
        MountTarget::Path(p) => {
            use std::os::unix::fs::MetadataExt;
            // Primary signal: a FUSE mount gives the mountpoint a device id that
            // differs from its parent — true even for an empty remote.
            if let (Ok(here), Some(Ok(up))) = (std::fs::metadata(p), p.parent().map(std::fs::metadata)) {
                if unix_mountpoint_ready(here.dev(), up.dev()) {
                    return true;
                }
            }
            // Fallback, only when the device-id check is inconclusive (parent
            // not stat-able): a non-empty listing implies a live mount. The
            // empty-remote case is already covered by the device-id check.
            here_is_mount_fallback(p)
        }
        #[cfg(not(unix))]
        MountTarget::Path(p) => std::fs::read_dir(p).is_ok(),
    }
}

/// Conservative Unix fallback used only when the device-id check is
/// inconclusive: a mountpoint that lists at least one entry is almost certainly
/// live. An empty remote is already handled by the device-id check above, so
/// this never causes the empty-remote false-negative on its own.
#[cfg(unix)]
fn here_is_mount_fallback(p: &Path) -> bool {
    std::fs::read_dir(p).map(|mut d| d.next().is_some()).unwrap_or(false)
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
                host_keys: vec![],
                remote_path: None,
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
    fn sftp_host_keys_are_pinned_in_env_not_args() {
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
                host_keys: vec!["ssh-ed25519 AAAAKEY".into(), "ssh-rsa BBBB".into()],
                remote_path: None,
            },
            target: MountTarget::Path(PathBuf::from("/data/mounts/web")),
            options: VfsOptions::default(),
            cache_dir: PathBuf::from("/data/cache/mounts"),
        };
        let (args, env) = build_command(&spec);
        // Pinned as a comma-separated RCLONE_SFTP_HOST_KEYS value, not a file.
        assert!(env.iter().any(|(k, v)| k == "RCLONE_SFTP_HOST_KEYS" && v == "ssh-ed25519 AAAAKEY,ssh-rsa BBBB"));
        assert!(!env.iter().any(|(k, _)| k == "RCLONE_SFTP_KNOWN_HOSTS_FILE"));
        // Host keys are not passed on the command line.
        assert!(!args.iter().any(|a| a.contains("ssh-ed25519") || a.contains("HOST_KEYS")));
    }

    #[test]
    fn sftp_without_host_keys_pins_nothing() {
        let spec = sftp_spec(Some(obscure("x")), None);
        let (_, env) = build_command(&spec);
        assert!(!env.iter().any(|(k, _)| k == "RCLONE_SFTP_HOST_KEYS"));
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

    fn net_spec(backend: Backend) -> MountSpec {
        MountSpec {
            id: "n1".into(),
            session_id: "nm1".into(),
            session_name: "net".into(),
            backend,
            target: MountTarget::DriveLetter('Z'),
            options: VfsOptions::default(),
            cache_dir: PathBuf::from("/data/cache/mounts"),
        }
    }

    #[test]
    fn smb_source_env_and_secret_handling() {
        let obscured = obscure("hunter2");
        let spec = net_spec(Backend::Smb {
            host: "fileserver.lan".into(),
            share: "public".into(),
            domain: Some("CORP".into()),
            user: "alice".into(),
            pass_obscured: Some(obscured.clone()),
            remote_path: Some("/projects/".into()),
        });
        let (args, env) = build_command(&spec);
        // Source: share first, remote subpath under it; no leading slash before share.
        assert_eq!(args[1], ":smb:public/projects");
        // Secret only in env, never in argv.
        assert!(!args.iter().any(|a| a.contains(&obscured) || a.contains("hunter2")), "smb secret leaked: {args:?}");
        assert!(env.iter().any(|(k, v)| k == "RCLONE_SMB_PASS" && v == &obscured));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_SMB_HOST" && v == "fileserver.lan"));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_SMB_USER" && v == "alice"));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_SMB_DOMAIN" && v == "CORP"));
        assert_eq!(spec.backend.secret_values(), vec![obscured]);
        // No remote path => just the share root.
        let root = net_spec(Backend::Smb {
            host: "h".into(),
            share: "data".into(),
            domain: None,
            user: "u".into(),
            pass_obscured: None,
            remote_path: None,
        });
        assert_eq!(root.backend.source(), ":smb:data");
        let (_, env) = build_command(&root);
        assert!(!env.iter().any(|(k, _)| k == "RCLONE_SMB_DOMAIN"), "no domain env when absent");
        assert!(!env.iter().any(|(k, _)| k == "RCLONE_SMB_PASS"), "no pass env for a guest share");
    }

    #[test]
    fn webdav_source_env_and_secret_handling() {
        let obscured = obscure("s3cr3t");
        let spec = net_spec(Backend::WebDav {
            url: "https://dav.example.com/remote.php/webdav".into(),
            vendor: Some("nextcloud".into()),
            user: "bob".into(),
            pass_obscured: Some(obscured.clone()),
            remote_path: Some("Photos".into()),
        });
        let (args, env) = build_command(&spec);
        assert_eq!(args[1], ":webdav:Photos");
        assert!(!args.iter().any(|a| a.contains(&obscured) || a.contains("s3cr3t")), "webdav secret leaked: {args:?}");
        assert!(env.iter().any(|(k, v)| k == "RCLONE_WEBDAV_URL" && v == "https://dav.example.com/remote.php/webdav"));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_WEBDAV_VENDOR" && v == "nextcloud"));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_WEBDAV_USER" && v == "bob"));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_WEBDAV_PASS" && v == &obscured));
        assert_eq!(spec.backend.secret_values(), vec![obscured]);
        // No vendor => defaults to "other"; root path => ":webdav:".
        let root = net_spec(Backend::WebDav {
            url: "https://dav.example.com".into(),
            vendor: None,
            user: String::new(),
            pass_obscured: None,
            remote_path: None,
        });
        assert_eq!(root.backend.source(), ":webdav:");
        let (_, env) = build_command(&root);
        assert!(env.iter().any(|(k, v)| k == "RCLONE_WEBDAV_VENDOR" && v == "other"));
        assert!(!env.iter().any(|(k, _)| k == "RCLONE_WEBDAV_USER"), "no user env when blank");
    }

    #[test]
    fn ftp_source_env_and_secret_handling() {
        let obscured = obscure("p@ss");
        let spec = net_spec(Backend::Ftp {
            host: "ftp.example.com".into(),
            port: 2121,
            user: "ftpuser".into(),
            pass_obscured: Some(obscured.clone()),
            explicit_tls: true,
            remote_path: Some("/pub".into()),
        });
        let (args, env) = build_command(&spec);
        assert_eq!(args[1], ":ftp:/pub");
        assert!(!args.iter().any(|a| a.contains(&obscured) || a.contains("p@ss")), "ftp secret leaked: {args:?}");
        assert!(env.iter().any(|(k, v)| k == "RCLONE_FTP_HOST" && v == "ftp.example.com"));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_FTP_PORT" && v == "2121"));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_FTP_EXPLICIT_TLS" && v == "true"));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_FTP_ASK_PASSWORD" && v == "false"));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_FTP_USER" && v == "ftpuser"));
        assert!(env.iter().any(|(k, v)| k == "RCLONE_FTP_PASS" && v == &obscured));
        assert_eq!(spec.backend.secret_values(), vec![obscured]);
        // Anonymous FTP (blank user, plain) => no user env, TLS false.
        let anon = net_spec(Backend::Ftp {
            host: "ftp.example.com".into(),
            port: 21,
            user: String::new(),
            pass_obscured: None,
            explicit_tls: false,
            remote_path: None,
        });
        assert_eq!(anon.backend.source(), ":ftp:");
        let (_, env) = build_command(&anon);
        assert!(!env.iter().any(|(k, _)| k == "RCLONE_FTP_USER"), "no user env for anonymous ftp");
        assert!(env.iter().any(|(k, v)| k == "RCLONE_FTP_EXPLICIT_TLS" && v == "false"));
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
    fn redactor_masks_secret_values_but_keeps_diagnostics() {
        let pass = obscure("hunter2");
        let secret_key = "S3cr3tAccessKeyValue==";
        let access_key = "AKIAEXAMPLE";
        let r = Redactor::new(vec![pass.clone(), secret_key.into(), access_key.into(), String::new()]);

        // Secret VALUES are masked wherever they appear.
        let leaked = format!("auth using pass={pass} failed");
        let red = r.redact(&leaked);
        assert!(!red.contains(&pass), "obscured password leaked: {red}");
        assert!(red.contains("***"));
        let s3_leak = format!("signature for {secret_key} rejected (key {access_key})");
        let red = r.redact(&s3_leak);
        assert!(!red.contains(secret_key) && !red.contains(access_key), "s3 secret leaked: {red}");

        // Genuine diagnostics are PRESERVED — the old keyword filter dropped the
        // first two because they contain "key"/"pass".
        for line in [
            "ssh: handshake failed: knownhosts: key mismatch",
            "Failed to create file system: couldn't connect: no such host",
            "AccessDenied: Access Denied",
            "NoSuchBucket: The specified bucket does not exist",
        ] {
            assert_eq!(r.redact(line), line, "diagnostic was altered/dropped: {line}");
        }
    }

    #[test]
    fn redactor_is_noop_without_secrets() {
        let r = Redactor::new(vec![]);
        assert_eq!(r.redact("plain line with password word"), "plain line with password word");
    }

    #[test]
    fn backend_secret_values_cover_the_real_leak_vectors() {
        let sftp = Backend::Sftp {
            host: "h".into(),
            port: 22,
            user: "u".into(),
            pass_obscured: Some("OBSCURED".into()),
            key_file: None,
            host_keys: vec![],
            remote_path: None,
        };
        assert_eq!(sftp.secret_values(), vec!["OBSCURED".to_string()]);
        let s3 = Backend::S3 {
            provider: "Other".into(),
            access_key: "AKIA".into(),
            secret_key: "sk".into(),
            endpoint: None,
            region: "r".into(),
            force_path_style: true,
            bucket: None,
        };
        assert_eq!(s3.secret_values(), vec!["AKIA".to_string(), "sk".to_string()]);
    }

    #[cfg(unix)]
    #[test]
    fn readiness_detects_mount_regardless_of_emptiness() {
        // A mountpoint whose device id differs from its parent is mounted even if
        // empty (the old non-empty read_dir check failed here).
        assert!(unix_mountpoint_ready(42, 7));
        // Same device id => nothing mounted yet (bare empty dir on the same fs).
        assert!(!unix_mountpoint_ready(7, 7));
    }

    #[test]
    fn backoff_schedule_is_progressive_and_capped() {
        // Gentle, escalating schedule: 5s, 30s, 60s, 120s, then capped at 120s.
        assert_eq!(reconnect_backoff(0), Duration::from_secs(5));
        assert_eq!(reconnect_backoff(1), Duration::from_secs(30));
        assert_eq!(reconnect_backoff(2), Duration::from_secs(60));
        assert_eq!(reconnect_backoff(3), Duration::from_secs(120));
        // Capped thereafter (never grows unbounded), though MAX_RECONNECTS stops
        // the supervisor before these are reached.
        assert_eq!(reconnect_backoff(4), Duration::from_secs(120));
        assert_eq!(reconnect_backoff(100), Duration::from_secs(120));
    }

    #[test]
    fn max_reconnects_is_a_bounded_handful() {
        // After the escalating 5s/30s/60s/120s attempts the mount goes to Error,
        // never an infinite loop.
        assert_eq!(MAX_RECONNECTS, 4);
    }

    #[test]
    fn remote_path_normalizes_for_the_sftp_source() {
        // Blank = home (":sftp:").
        assert_eq!(normalize_remote_path(""), "");
        assert_eq!(normalize_remote_path("   "), "");
        // A slash-only path is the server filesystem ROOT, not home (the bug).
        assert_eq!(normalize_remote_path("/"), "/");
        assert_eq!(normalize_remote_path("///"), "/");
        // Absolute subtree: leading slash kept, trailing slash dropped.
        assert_eq!(normalize_remote_path("/home/deploy"), "/home/deploy");
        assert_eq!(normalize_remote_path("/var/www/"), "/var/www");
        assert_eq!(normalize_remote_path("  /srv/data/  "), "/srv/data");
        // A relative path stays home-relative (no leading slash forced).
        assert_eq!(normalize_remote_path("projects/"), "projects");

        // The source string carries the normalized path.
        let home = sftp_spec(Some(obscure("x")), None);
        assert_eq!(home.backend.source(), ":sftp:");
        let mk = |rp: &str| MountSpec {
            backend: Backend::Sftp {
                host: "example.com".into(),
                port: 22,
                user: "deploy".into(),
                pass_obscured: None,
                key_file: Some("/k".into()),
                host_keys: vec![],
                remote_path: Some(rp.into()),
            },
            ..sftp_spec(None, None)
        };
        // Root "/" mounts the whole filesystem, not /root.
        assert_eq!(build_command(&mk("/")).0[1], ":sftp:/");
        assert_eq!(build_command(&mk("/home/deploy/")).0[1], ":sftp:/home/deploy");
    }

    #[test]
    fn choose_drive_letter_honors_preference_then_falls_back() {
        // A free preferred letter is used as-is (case-insensitive).
        assert_eq!(choose_drive_letter(Some('Y'), &[]), Some('Y'));
        assert_eq!(choose_drive_letter(Some('y'), &['z']), Some('Y'));
        // An occupied preferred letter falls back to a free one, never fails.
        assert_eq!(choose_drive_letter(Some('Z'), &['Z']), Some('Y'));
        assert_eq!(choose_drive_letter(Some('Y'), &['Y', 'Z']), Some('X'));
        // No preference behaves exactly like free_drive_letter.
        assert_eq!(choose_drive_letter(None, &['Z']), Some('Y'));
        // No letter free at all -> None, even with a preference.
        let all: Vec<char> = ('D'..='Z').collect();
        assert_eq!(choose_drive_letter(Some('Q'), &all), None);
    }

    #[test]
    fn reconnect_decision_respects_intent_readiness_and_budget() {
        // A user-initiated unmount never retries.
        assert!(!should_reconnect(true, true, 0, 5));
        // A mount that never became ready (config/auth error) is not retried.
        assert!(!should_reconnect(false, false, 0, 5));
        // A healthy mount that dropped is retried within budget...
        assert!(should_reconnect(false, true, 0, 5));
        assert!(should_reconnect(false, true, 4, 5));
        // ...but not beyond it.
        assert!(!should_reconnect(false, true, 5, 5));
        assert!(!should_reconnect(false, true, 6, 5));
    }

    #[test]
    fn fatal_mount_errors_are_not_retried() {
        // The real-world "drive letter already in use" rclone fatal (JSON log).
        let json =
            r#"{"level":"critical","msg":"Fatal error: failed to mount FUSE fs: mountpoint path already exists: Z:"}"#;
        assert!(fatal_mount_error(json).is_some());
        assert!(fatal_mount_error("mountpoint path already exists: /mnt/x").is_some());
        assert!(fatal_mount_error("cannot find WinFsp, is it installed?").is_some());
        // An ordinary drop (e.g. the SSH connection died) stays retryable.
        assert!(fatal_mount_error("connection lost: broken pipe").is_none());
        assert!(fatal_mount_error("").is_none());
    }

    #[cfg(unix)]
    #[test]
    fn reconcile_orphan_mounts_is_safe_when_absent_and_removes_empty_dirs() {
        // Absent mounts dir: must not panic or error.
        let empty = std::env::temp_dir().join(format!("nexterm-mnt-absent-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&empty);
        reconcile_orphan_mounts(&empty); // no-op, no panic

        // A leftover empty mountpoint dir (same device, not actually mounted) is
        // cleaned up; the known_hosts dir is preserved.
        let base = std::env::temp_dir().join(format!("nexterm-mnt-rec-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let mounts = base.join("mounts");
        std::fs::create_dir_all(mounts.join("stale-empty")).unwrap();
        std::fs::create_dir_all(mounts.join("known_hosts")).unwrap();
        std::fs::write(mounts.join("known_hosts").join("h_22"), b"key").unwrap();
        std::fs::create_dir_all(mounts.join("has-files")).unwrap();
        std::fs::write(mounts.join("has-files").join("f"), b"x").unwrap();

        reconcile_orphan_mounts(&base);

        assert!(!mounts.join("stale-empty").exists(), "empty leftover dir should be removed");
        assert!(mounts.join("known_hosts").join("h_22").exists(), "known_hosts must be preserved");
        assert!(mounts.join("has-files").exists(), "a non-empty dir is left intact");
        let _ = std::fs::remove_dir_all(&base);
    }

    // --- registry: clear/retry bookkeeping (no rclone spawned) -------------

    fn error_status(spec: &MountSpec, msg: &str) -> MountStatus {
        MountStatus {
            id: spec.id.clone(),
            session_id: spec.session_id.clone(),
            session_name: spec.session_name.clone(),
            state: MountState::Error,
            target: spec.target.display(),
            pid: None,
            started_at: None,
            error: Some(msg.into()),
        }
    }

    /// A terminal error leaves the row in `status` and drops it from `running`,
    /// but KEEPS the retained spec so a retry can re-arm without re-prompting.
    #[test]
    fn finish_error_keeps_retained_spec_for_retry() {
        let mgr = MountManager::default();
        let spec = sftp_spec(Some(obscure("x")), None);
        let id = spec.id.clone();
        // Simulate a live mount: spec retained, present in running + status.
        mgr.specs.lock().unwrap().insert(id.clone(), spec.clone());
        mgr.running.lock().unwrap().insert(
            id.clone(),
            Running {
                intentional: Arc::new(AtomicBool::new(false)),
                stop: Arc::new(Notify::new()),
                target: spec.target.clone(),
                attempt: Arc::new(AtomicU32::new(0)),
            },
        );
        let mut mounting = error_status(&spec, "");
        mounting.state = MountState::Mounting;
        mgr.set(mounting);

        mgr.finish_error(&id, "rclone exited unexpectedly".into());

        // Dropped from running, terminal Error row remains, spec retained.
        assert!(!mgr.is_mounted(&id));
        let row = mgr.statuses().into_iter().find(|s| s.id == id).unwrap();
        assert_eq!(row.state, MountState::Error);
        assert_eq!(row.error.as_deref(), Some("rclone exited unexpectedly"));
        assert!(mgr.retained_spec(&id).is_some(), "spec must be retained for retry");
    }

    /// `unmount` on an id present ONLY in `status` (an Error row the supervisor
    /// already removed from `running`) must clear the row and return Ok — not
    /// NotFound — and drop the retained spec.
    #[tokio::test]
    async fn unmount_clears_errored_row_and_drops_spec() {
        let mgr = MountManager::default();
        let spec = sftp_spec(Some(obscure("x")), None);
        let id = spec.id.clone();
        // Terminal Error state: not in `running`, but in `status` with a spec.
        mgr.specs.lock().unwrap().insert(id.clone(), spec.clone());
        mgr.set(error_status(&spec, "auth failed"));
        assert!(!mgr.is_mounted(&id));

        mgr.unmount(&id).await.expect("clearing an errored row must succeed");

        // Row gone from status, spec dropped.
        assert!(mgr.statuses().into_iter().all(|s| s.id != id), "errored row should be cleared");
        assert!(mgr.retained_spec(&id).is_none(), "spec must be dropped on clear");
    }

    /// `force_retry` resets the backoff budget and wakes the supervisor for a
    /// mount that is RECONNECTING, but leaves a healthy or unknown mount alone.
    #[test]
    fn force_retry_resets_budget_only_while_reconnecting() {
        let mgr = MountManager::default();
        let spec = sftp_spec(Some(obscure("x")), None);
        let id = spec.id.clone();
        let attempt = Arc::new(AtomicU32::new(3));
        mgr.running.lock().unwrap().insert(
            id.clone(),
            Running {
                intentional: Arc::new(AtomicBool::new(false)),
                stop: Arc::new(Notify::new()),
                target: spec.target.clone(),
                attempt: attempt.clone(),
            },
        );

        // A mounted (healthy) row is never disturbed.
        let mut mounted = error_status(&spec, "");
        mounted.state = MountState::Mounted;
        mgr.set(mounted);
        assert!(mgr.force_retry(&id).is_none(), "a mounted drive must not be force-retried");
        assert_eq!(attempt.load(Ordering::SeqCst), 3, "budget must be untouched when mounted");

        // While reconnecting, the budget resets to 0 and a status is returned.
        mgr.update(&id, |s| {
            s.state = MountState::Reconnecting;
            s.error = Some("reconnecting (attempt 3/4)".into());
        });
        let status = mgr.force_retry(&id).expect("reconnecting row must be force-retried");
        assert_eq!(status.error.as_deref(), Some("retrying now…"));
        assert_eq!(attempt.load(Ordering::SeqCst), 0, "budget must reset to a fresh start");

        // An unknown id yields None.
        assert!(mgr.force_retry("nope").is_none());
    }

    /// `unmount` on a genuinely unknown id still reports NotFound.
    #[tokio::test]
    async fn unmount_unknown_id_is_not_found() {
        let mgr = MountManager::default();
        let err = mgr.unmount("does-not-exist").await.unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)), "expected NotFound, got {err:?}");
    }

    #[test]
    fn sha256_known_vector() {
        // SHA256("abc")
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}
