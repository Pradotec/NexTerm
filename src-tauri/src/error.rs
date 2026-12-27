//! Application-wide error type.
//!
//! Errors crossing the IPC boundary are serialized as `{ kind, message }`.
//! Messages must never contain secrets.

use serde::{Serialize, Serializer};

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("validation error: {0}")]
    Validation(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("database error: {0}")]
    Database(#[from] sqlx::Error),
    #[error("migration error: {0}")]
    Migration(#[from] sqlx::migrate::MigrateError),
    #[error("credential vault error: {0}")]
    Vault(String),
    #[error("terminal error: {0}")]
    Terminal(String),
    #[error("ssh error: {0}")]
    Ssh(String),
    #[error("{0}")]
    AuthRequired(String),
    #[error("host key verification required")]
    HostKeyUnknown(crate::models::HostKeyPrompt),
    #[error("host key mismatch for {0} — possible man-in-the-middle attack")]
    HostKeyMismatch(String),
    #[error("{0}")]
    Conflict(String),
    #[error("operation cancelled")]
    Cancelled,
    #[error("sftp error: {0}")]
    Sftp(String),
    #[error("ftp error: {0}")]
    Ftp(String),
    #[error("s3 error: {0}")]
    S3(String),
    #[error("i/o error: {0}")]
    Io(#[from] std::io::Error),
    #[error("serialization error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("remote desktop error: {0}")]
    RemoteDesktop(String),
    #[error("{0}")]
    Other(String),
}

impl AppError {
    pub fn kind(&self) -> &'static str {
        match self {
            AppError::Validation(_) => "validation",
            AppError::NotFound(_) => "not_found",
            AppError::Database(_) | AppError::Migration(_) => "database",
            AppError::Vault(_) => "vault",
            AppError::Terminal(_) => "terminal",
            AppError::Ssh(_) => "ssh",
            AppError::AuthRequired(_) => "auth_required",
            AppError::HostKeyUnknown(_) => "host_key_unknown",
            AppError::HostKeyMismatch(_) => "host_key_mismatch",
            AppError::Conflict(_) => "conflict",
            AppError::Cancelled => "cancelled",
            AppError::Sftp(_) => "sftp",
            AppError::Ftp(_) => "ftp",
            AppError::S3(_) => "s3",
            AppError::Io(_) => "io",
            AppError::Json(_) => "serialization",
            AppError::RemoteDesktop(_) => "remote_desktop",
            AppError::Other(_) => "other",
        }
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut s = serializer.serialize_struct("AppError", 3)?;
        s.serialize_field("kind", self.kind())?;
        s.serialize_field("message", &self.to_string())?;
        match self {
            AppError::HostKeyUnknown(p) => s.serialize_field("hostKey", p)?,
            _ => s.serialize_field("hostKey", &Option::<()>::None)?,
        }
        s.end()
    }
}

impl From<russh_sftp::client::error::Error> for AppError {
    fn from(e: russh_sftp::client::error::Error) -> Self {
        AppError::Sftp(e.to_string())
    }
}

impl From<suppaftp::FtpError> for AppError {
    fn from(e: suppaftp::FtpError) -> Self {
        AppError::Ftp(e.to_string())
    }
}

impl From<s3::error::S3Error> for AppError {
    fn from(e: s3::error::S3Error) -> Self {
        AppError::S3(e.to_string())
    }
}

impl From<anyhow::Error> for AppError {
    fn from(e: anyhow::Error) -> Self {
        AppError::Other(e.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;
