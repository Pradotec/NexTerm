use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CredentialKind {
    Password,
    Passphrase,
    Token,
    Rdp,
    Other,
}

impl CredentialKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            CredentialKind::Password => "password",
            CredentialKind::Passphrase => "passphrase",
            CredentialKind::Token => "token",
            CredentialKind::Rdp => "rdp",
            CredentialKind::Other => "other",
        }
    }
    pub fn parse(s: &str) -> crate::error::AppResult<Self> {
        Ok(match s {
            "password" => CredentialKind::Password,
            "passphrase" => CredentialKind::Passphrase,
            "token" => CredentialKind::Token,
            "rdp" => CredentialKind::Rdp,
            "other" => CredentialKind::Other,
            o => return Err(crate::error::AppError::Validation(format!("unknown credential kind '{o}'"))),
        })
    }
}

/// Credential metadata. The secret itself lives only in the OS vault and is
/// never serialized to the frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Credential {
    pub id: String,
    pub name: String,
    pub kind: CredentialKind,
    pub username: Option<String>,
    pub description: Option<String>,
    /// Whether the vault currently holds a secret for this credential.
    pub has_secret: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialInput {
    pub name: String,
    pub kind: CredentialKind,
    pub username: Option<String>,
    pub description: Option<String>,
    /// Write-only. `None` on update keeps the existing secret.
    pub secret: Option<String>,
}

// Never print secrets in debug output.
impl std::fmt::Debug for CredentialInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CredentialInput")
            .field("name", &self.name)
            .field("kind", &self.kind)
            .field("username", &self.username)
            .field("secret", &self.secret.as_ref().map(|_| "<redacted>"))
            .finish()
    }
}
