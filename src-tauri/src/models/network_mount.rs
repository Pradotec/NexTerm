//! Standalone network drives (SMB/CIFS, WebDAV, FTP) defined and mounted
//! directly from the Mounts view, independent of any SSH session. The password
//! is stored in the OS vault keyed by the network-mount id (see
//! [`crate::security::secrets::network_mount_vault_ref`]) — NEVER in the
//! database, which keeps only the non-secret connection fields.

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::security::validation as v;

pub const MAX_NM_NAME: usize = 128;
pub const MAX_NM_FIELD: usize = 1024;
pub const MAX_NM_PATH: usize = 4096;
pub const MAX_NM_URL: usize = 2048;

/// The kind of standalone network drive. Stored as a lowercase token.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NetworkMountType {
    Smb,
    WebDav,
    Ftp,
}

impl NetworkMountType {
    pub fn as_str(&self) -> &'static str {
        match self {
            NetworkMountType::Smb => "smb",
            NetworkMountType::WebDav => "webdav",
            NetworkMountType::Ftp => "ftp",
        }
    }

    pub fn parse(s: &str) -> AppResult<Self> {
        match s {
            "smb" => Ok(NetworkMountType::Smb),
            "webdav" => Ok(NetworkMountType::WebDav),
            "ftp" => Ok(NetworkMountType::Ftp),
            other => Err(AppError::Validation(format!("unknown network drive type '{other}'"))),
        }
    }
}

/// A saved standalone network drive, as returned to the frontend. Contains no
/// secret: `has_password` only reports whether a password is stored in the vault.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkMount {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: NetworkMountType,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub share: Option<String>,
    pub url: Option<String>,
    pub domain: Option<String>,
    pub vendor: Option<String>,
    pub username: Option<String>,
    pub remote_path: Option<String>,
    pub drive_letter: Option<String>,
    pub mount_path: Option<String>,
    pub cache_mode: Option<String>,
    pub cache_max_size: Option<String>,
    pub explicit_tls: bool,
    pub auto_mount: bool,
    pub has_password: bool,
    pub created_at: String,
    pub updated_at: String,
}

/// Payload used to create or update a network drive. The optional `password` is
/// written to the vault (never persisted in the DB) and is `None` to leave an
/// existing stored password unchanged, or `Some("")` to clear it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkMountInput {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: NetworkMountType,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub share: Option<String>,
    pub url: Option<String>,
    pub domain: Option<String>,
    pub vendor: Option<String>,
    pub username: Option<String>,
    pub remote_path: Option<String>,
    pub drive_letter: Option<String>,
    pub mount_path: Option<String>,
    pub cache_mode: Option<String>,
    pub cache_max_size: Option<String>,
    #[serde(default)]
    pub explicit_tls: bool,
    #[serde(default)]
    pub auto_mount: bool,
    pub password: Option<String>,
}

fn trim_opt(v: Option<String>) -> Option<String> {
    v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn check_len_ctrl(value: &Option<String>, max: usize, label: &str) -> AppResult<()> {
    if let Some(s) = value {
        if s.chars().count() > max || s.chars().any(|c| c.is_control()) {
            return Err(AppError::Validation(format!("invalid {label}")));
        }
    }
    Ok(())
}

/// rclone size tokens ("10G", "512M", "0", "off"): digits with an optional unit.
fn valid_quantity(s: &str) -> bool {
    let s = s.trim();
    if s.is_empty() || s.len() > 16 {
        return false;
    }
    if s.eq_ignore_ascii_case("off") {
        return true;
    }
    s.chars().all(|c| c.is_ascii_digit() || c == '.' || c.is_ascii_alphabetic())
        && s.chars().any(|c| c.is_ascii_digit())
}

impl NetworkMountInput {
    /// Normalizes and validates the input, returning a cleaned copy. Mirrors
    /// `SessionInput::validate`: trims, folds blanks to `None`, caps lengths and
    /// rejects control characters and bad type-specific fields.
    pub fn validate(mut self) -> AppResult<Self> {
        self.name = self.name.trim().to_string();
        if self.name.is_empty() {
            return Err(AppError::Validation("network drive name is required".into()));
        }
        if self.name.chars().count() > MAX_NM_NAME {
            return Err(AppError::Validation("network drive name is too long".into()));
        }

        self.host = trim_opt(self.host.take());
        self.share = trim_opt(self.share.take());
        self.url = trim_opt(self.url.take());
        self.domain = trim_opt(self.domain.take());
        self.vendor = trim_opt(self.vendor.take());
        self.username = trim_opt(self.username.take());
        self.remote_path = trim_opt(self.remote_path.take());
        self.mount_path = trim_opt(self.mount_path.take());
        self.cache_mode = trim_opt(self.cache_mode.take());
        self.cache_max_size = trim_opt(self.cache_max_size.take());
        self.drive_letter = trim_opt(self.drive_letter.take());

        // Type-specific required fields and host/url shape.
        match self.kind {
            NetworkMountType::Smb => {
                let host =
                    self.host.as_deref().ok_or_else(|| AppError::Validation("an SMB server is required".into()))?;
                v::validate_host(host)?;
                if self.share.is_none() {
                    return Err(AppError::Validation("an SMB share is required".into()));
                }
            }
            NetworkMountType::Ftp => {
                let host =
                    self.host.as_deref().ok_or_else(|| AppError::Validation("an FTP server is required".into()))?;
                v::validate_host(host)?;
            }
            NetworkMountType::WebDav => {
                let url = self.url.as_deref().ok_or_else(|| AppError::Validation("a WebDAV URL is required".into()))?;
                if url.chars().count() > MAX_NM_URL || url.chars().any(|c| c.is_control() || c.is_whitespace()) {
                    return Err(AppError::Validation("invalid WebDAV URL".into()));
                }
                if !(url.starts_with("http://") || url.starts_with("https://")) {
                    return Err(AppError::Validation("the WebDAV URL must start with http:// or https://".into()));
                }
            }
        }

        if let Some(0) = self.port {
            return Err(AppError::Validation("port must be between 1 and 65535".into()));
        }
        if let Some(u) = &self.username {
            v::validate_username(u)?;
        }
        check_len_ctrl(&self.share, MAX_NM_FIELD, "SMB share")?;
        check_len_ctrl(&self.domain, 255, "domain")?;
        check_len_ctrl(&self.vendor, 64, "WebDAV vendor")?;
        check_len_ctrl(&self.remote_path, MAX_NM_PATH, "remote path")?;
        check_len_ctrl(&self.mount_path, MAX_NM_PATH, "mount path")?;

        if let Some(letter) = &self.drive_letter {
            let c = letter.chars().next().unwrap_or(' ');
            if letter.chars().count() != 1 || !c.is_ascii_alphabetic() {
                return Err(AppError::Validation("drive letter must be a single letter A–Z".into()));
            }
            self.drive_letter = Some(c.to_ascii_uppercase().to_string());
        }
        if let Some(m) = &self.cache_mode {
            if !["off", "minimal", "writes", "full"].contains(&m.as_str()) {
                return Err(AppError::Validation(format!("invalid cache mode '{m}'")));
            }
        }
        if let Some(sz) = &self.cache_max_size {
            if !valid_quantity(sz) {
                return Err(AppError::Validation(format!("invalid cache size '{sz}'")));
            }
        }
        Ok(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn smb() -> NetworkMountInput {
        NetworkMountInput {
            name: "Files".into(),
            kind: NetworkMountType::Smb,
            host: Some("fileserver.lan".into()),
            port: None,
            share: Some("public".into()),
            url: None,
            domain: Some("CORP".into()),
            vendor: None,
            username: Some("alice".into()),
            remote_path: Some("projects".into()),
            drive_letter: Some("y".into()),
            mount_path: None,
            cache_mode: Some("full".into()),
            cache_max_size: Some("10G".into()),
            explicit_tls: false,
            auto_mount: true,
            password: Some("hunter2".into()),
        }
    }

    #[test]
    fn smb_validates_and_normalizes() {
        let v = smb().validate().unwrap();
        assert_eq!(v.name, "Files");
        assert_eq!(v.drive_letter.as_deref(), Some("Y"), "drive letter upper-cased");
        assert_eq!(v.share.as_deref(), Some("public"));
    }

    #[test]
    fn smb_requires_host_and_share() {
        let mut i = smb();
        i.host = None;
        assert!(i.validate().is_err());
        let mut i = smb();
        i.share = Some("   ".into());
        assert!(i.validate().is_err(), "blank share rejected");
    }

    #[test]
    fn webdav_requires_http_url() {
        let base = NetworkMountInput {
            name: "Cloud".into(),
            kind: NetworkMountType::WebDav,
            host: None,
            port: None,
            share: None,
            url: Some("https://dav.example.com".into()),
            domain: None,
            vendor: Some("nextcloud".into()),
            username: Some("bob".into()),
            remote_path: None,
            drive_letter: None,
            mount_path: None,
            cache_mode: None,
            cache_max_size: None,
            explicit_tls: false,
            auto_mount: false,
            password: Some("x".into()),
        };
        assert!(base.clone().validate().is_ok());
        let mut bad = base.clone();
        bad.url = Some("dav.example.com".into());
        assert!(bad.validate().is_err(), "non-http url rejected");
        let mut none = base;
        none.url = None;
        assert!(none.validate().is_err(), "missing url rejected");
    }

    #[test]
    fn rejects_bad_name_cache_and_letter() {
        let mut i = smb();
        i.name = "  ".into();
        assert!(i.validate().is_err());
        let mut i = smb();
        i.cache_mode = Some("bogus".into());
        assert!(i.validate().is_err());
        let mut i = smb();
        i.cache_max_size = Some("10 gigs".into());
        assert!(i.validate().is_err());
        let mut i = smb();
        i.drive_letter = Some("ZZ".into());
        assert!(i.validate().is_err());
    }

    #[test]
    fn type_token_roundtrip() {
        for (t, s) in
            [(NetworkMountType::Smb, "smb"), (NetworkMountType::WebDav, "webdav"), (NetworkMountType::Ftp, "ftp")]
        {
            assert_eq!(t.as_str(), s);
            assert_eq!(NetworkMountType::parse(s).unwrap(), t);
        }
        assert!(NetworkMountType::parse("nfs").is_err());
    }
}
