use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    Ssh,
    Sftp,
    Ftp,
    Rdp,
    Vnc,
    Telnet,
    Rlogin,
    Serial,
    Local,
    S3,
}

impl Protocol {
    pub fn as_str(&self) -> &'static str {
        match self {
            Protocol::Ssh => "ssh",
            Protocol::Sftp => "sftp",
            Protocol::Ftp => "ftp",
            Protocol::Rdp => "rdp",
            Protocol::Vnc => "vnc",
            Protocol::Telnet => "telnet",
            Protocol::Rlogin => "rlogin",
            Protocol::Serial => "serial",
            Protocol::Local => "local",
            Protocol::S3 => "s3",
        }
    }

    pub fn parse(s: &str) -> AppResult<Self> {
        Ok(match s {
            "ssh" => Protocol::Ssh,
            "sftp" => Protocol::Sftp,
            "ftp" => Protocol::Ftp,
            "rdp" => Protocol::Rdp,
            "vnc" => Protocol::Vnc,
            "telnet" => Protocol::Telnet,
            "rlogin" => Protocol::Rlogin,
            "serial" => Protocol::Serial,
            "local" => Protocol::Local,
            "s3" => Protocol::S3,
            other => return Err(AppError::Validation(format!("unknown protocol '{other}'"))),
        })
    }

    pub fn default_port(&self) -> Option<u16> {
        match self {
            Protocol::Ssh | Protocol::Sftp => Some(22),
            Protocol::Ftp => Some(21),
            Protocol::Rdp => Some(3389),
            Protocol::Vnc => Some(5900),
            Protocol::Telnet => Some(23),
            Protocol::Rlogin => Some(513),
            Protocol::Serial | Protocol::Local | Protocol::S3 => None,
        }
    }

    pub fn needs_host(&self) -> bool {
        // S3 locates the service by endpoint/region (stored in options), not a host.
        !matches!(self, Protocol::Local | Protocol::Serial | Protocol::S3)
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AuthMethod {
    Password,
    Key,
    Agent,
    KeyboardInteractive,
    None,
}

impl AuthMethod {
    pub fn as_str(&self) -> &'static str {
        match self {
            AuthMethod::Password => "password",
            AuthMethod::Key => "key",
            AuthMethod::Agent => "agent",
            AuthMethod::KeyboardInteractive => "keyboard_interactive",
            AuthMethod::None => "none",
        }
    }
    pub fn parse(s: &str) -> AppResult<Self> {
        Ok(match s {
            "password" => AuthMethod::Password,
            "key" => AuthMethod::Key,
            "agent" => AuthMethod::Agent,
            "keyboard_interactive" => AuthMethod::KeyboardInteractive,
            "none" => AuthMethod::None,
            other => return Err(AppError::Validation(format!("unknown auth method '{other}'"))),
        })
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Environment {
    Production,
    Staging,
    Development,
    Test,
    Local,
    Other,
}

impl Environment {
    pub fn as_str(&self) -> &'static str {
        match self {
            Environment::Production => "production",
            Environment::Staging => "staging",
            Environment::Development => "development",
            Environment::Test => "test",
            Environment::Local => "local",
            Environment::Other => "other",
        }
    }
    pub fn parse(s: &str) -> AppResult<Self> {
        Ok(match s {
            "production" => Environment::Production,
            "staging" => Environment::Staging,
            "development" => Environment::Development,
            "test" => Environment::Test,
            "local" => Environment::Local,
            "other" => Environment::Other,
            other => return Err(AppError::Validation(format!("unknown environment '{other}'"))),
        })
    }
}

/// Bastion / jump host settings, stored inside [`SessionOptions`].
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct JumpHost {
    pub session_id: Option<String>,
}

/// Protocol-specific options. Every field is optional so older rows keep
/// deserializing when new options are added.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct SessionOptions {
    pub connect_timeout_secs: Option<u32>,
    pub keepalive_secs: Option<u32>,
    pub startup_command: Option<String>,
    pub terminal_type: Option<String>,
    pub env: Vec<EnvVar>,
    /// Local shell program (local terminal sessions only).
    pub shell: Option<String>,
    pub shell_args: Vec<String>,
    pub working_directory: Option<String>,
    pub jump_host: Option<JumpHost>,
    pub agent_forwarding: bool,
    /// X11 forwarding to the local X server (SSH only).
    pub x11_forwarding: bool,
    /// Local X display; empty means $DISPLAY (or localhost:0.0 on Windows).
    pub x11_display: Option<String>,
    /// Use Mosh (UDP, roaming) after logging in over SSH.
    pub mosh: bool,
    /// RDP
    pub domain: Option<String>,
    pub resolution: Option<String>,
    /// Serial
    pub serial_port: Option<String>,
    pub baud_rate: Option<u32>,
    /// FTP: use explicit FTPS (AUTH TLS) instead of plain, unencrypted FTP.
    pub ftps: bool,
    /// S3: custom endpoint URL (empty for AWS S3, e.g. https://minio.example.com).
    pub endpoint: Option<String>,
    /// S3: region (defaults to "us-east-1" when empty).
    pub region: Option<String>,
    /// S3: default bucket to open at; empty lists all buckets at the root.
    pub bucket: Option<String>,
    /// S3: path-style addressing (host/bucket) instead of virtual-hosted
    /// (bucket.host). Required by MinIO and most non-AWS providers.
    pub path_style: bool,
    /// Terminal session logging override: "off" | "raw" | "clean".
    /// `None` uses the global `terminal.logging` setting.
    pub logging: Option<String>,
    /// Free-text note attached to the session (purpose, runbook steps,
    /// non-secret credential hints). Shown in details and searchable.
    /// Empty/whitespace is normalized to `None`; capped at 8 KiB.
    #[serde(default)]
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EnvVar {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub name: String,
    pub protocol: Protocol,
    pub host: String,
    pub port: Option<u16>,
    pub username: Option<String>,
    pub auth_method: AuthMethod,
    pub credential_id: Option<String>,
    pub ssh_key_id: Option<String>,
    pub private_key_path: Option<String>,
    pub folder_id: Option<String>,
    pub environment: Environment,
    pub favorite: bool,
    pub color: Option<String>,
    pub icon: Option<String>,
    pub description: Option<String>,
    pub options: SessionOptions,
    pub tags: Vec<String>,
    pub sort_order: i64,
    pub last_connected_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

impl Session {
    pub fn effective_port(&self) -> Option<u16> {
        self.port.or_else(|| self.protocol.default_port())
    }
}

/// Payload used to create or update a session. Validated in Rust before use.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInput {
    pub name: String,
    pub protocol: Protocol,
    #[serde(default)]
    pub host: String,
    pub port: Option<u16>,
    pub username: Option<String>,
    #[serde(default = "default_auth")]
    pub auth_method: AuthMethod,
    pub credential_id: Option<String>,
    pub ssh_key_id: Option<String>,
    pub private_key_path: Option<String>,
    pub folder_id: Option<String>,
    #[serde(default = "default_env")]
    pub environment: Environment,
    #[serde(default)]
    pub favorite: bool,
    pub color: Option<String>,
    pub icon: Option<String>,
    pub description: Option<String>,
    #[serde(default)]
    pub options: SessionOptions,
    #[serde(default)]
    pub tags: Vec<String>,
}

fn default_auth() -> AuthMethod {
    AuthMethod::Password
}
fn default_env() -> Environment {
    Environment::Other
}

fn trim_opt(v: Option<String>) -> Option<String> {
    v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

impl SessionInput {
    /// Normalizes and validates user input. Returns a cleaned copy.
    pub fn validate(mut self) -> AppResult<Self> {
        use crate::security::validation as v;

        self.name = self.name.trim().to_string();
        if self.name.is_empty() {
            return Err(AppError::Validation("session name is required".into()));
        }
        if self.name.chars().count() > 128 {
            return Err(AppError::Validation("session name is too long (max 128)".into()));
        }
        self.host = self.host.trim().to_string();
        // Host is mandatory for network protocols and, when given, always validated.
        if self.protocol.needs_host() || !self.host.is_empty() {
            v::validate_host(&self.host)?;
        }
        if let Some(0) = self.port {
            return Err(AppError::Validation("port must be between 1 and 65535".into()));
        }
        self.username = trim_opt(self.username);
        if let Some(u) = &self.username {
            v::validate_username(u)?;
        }
        self.credential_id = trim_opt(self.credential_id);
        self.ssh_key_id = trim_opt(self.ssh_key_id);
        self.private_key_path = trim_opt(self.private_key_path);
        self.folder_id = trim_opt(self.folder_id);
        self.color = trim_opt(self.color);
        if let Some(c) = &self.color {
            v::validate_color(c)?;
        }
        self.icon = trim_opt(self.icon);
        self.description = trim_opt(self.description);
        if let Some(d) = &self.description {
            if d.len() > 4096 {
                return Err(AppError::Validation("description is too long".into()));
            }
        }
        let mut tags: Vec<String> =
            self.tags.into_iter().map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).collect();
        for t in &tags {
            if t.chars().count() > 48 {
                return Err(AppError::Validation(format!("tag '{t}' is too long (max 48)")));
            }
        }
        tags.sort_by_key(|a| a.to_lowercase());
        tags.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
        self.tags = tags;

        let o = &mut self.options;
        if let Some(t) = o.connect_timeout_secs {
            if !(1..=600).contains(&t) {
                return Err(AppError::Validation("connection timeout must be 1–600 seconds".into()));
            }
        }
        if let Some(k) = o.keepalive_secs {
            if k > 3600 {
                return Err(AppError::Validation("keepalive must be at most 3600 seconds".into()));
            }
        }
        o.startup_command = trim_opt(o.startup_command.take());
        o.terminal_type = trim_opt(o.terminal_type.take());
        if let Some(tt) = &o.terminal_type {
            if !tt.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.') {
                return Err(AppError::Validation("invalid terminal type".into()));
            }
        }
        for e in &o.env {
            if e.name.is_empty()
                || !e.name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                || e.name.chars().next().is_some_and(|c| c.is_ascii_digit())
            {
                return Err(AppError::Validation(format!("invalid environment variable name '{}'", e.name)));
            }
        }
        o.serial_port = trim_opt(o.serial_port.take());
        if self.protocol == Protocol::Serial {
            let port = o.serial_port.as_deref().ok_or_else(|| AppError::Validation("select a serial port".into()))?;
            crate::terminal::serial::validate_port(port)?;
            let baud = o.baud_rate.unwrap_or(115_200);
            if !crate::terminal::serial::BAUD_RATES.contains(&baud) {
                return Err(AppError::Validation(format!("unsupported baud rate {baud}")));
            }
        }
        o.domain = trim_opt(o.domain.take());
        if let Some(d) = &o.domain {
            if d.len() > 255 || d.chars().any(|c| c.is_control()) {
                return Err(AppError::Validation("invalid domain".into()));
            }
        }
        o.resolution = trim_opt(o.resolution.take());
        if let Some(r) = &o.resolution {
            let ok = r.eq_ignore_ascii_case("fullscreen")
                || r.split_once(['x', 'X']).is_some_and(|(w, h)| {
                    w.parse::<u32>().is_ok_and(|w| (200..=8192).contains(&w))
                        && h.parse::<u32>().is_ok_and(|h| (200..=8192).contains(&h))
                });
            if !ok {
                return Err(AppError::Validation(
                    "resolution must be WIDTHxHEIGHT (e.g. 1920x1080) or fullscreen".into(),
                ));
            }
        }
        o.endpoint = trim_opt(o.endpoint.take());
        if let Some(e) = &o.endpoint {
            if e.len() > 2048 || e.chars().any(|c| c.is_control() || c.is_whitespace()) {
                return Err(AppError::Validation("invalid S3 endpoint".into()));
            }
        }
        o.region = trim_opt(o.region.take());
        if let Some(r) = &o.region {
            if r.len() > 64 || !r.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
                return Err(AppError::Validation("invalid S3 region".into()));
            }
        }
        o.bucket = trim_opt(o.bucket.take());
        if let Some(b) = &o.bucket {
            if b.len() > 255 || b.contains('/') || b.chars().any(|c| c.is_control() || c.is_whitespace()) {
                return Err(AppError::Validation("invalid S3 bucket name".into()));
            }
        }
        o.shell = trim_opt(o.shell.take());
        o.working_directory = trim_opt(o.working_directory.take());
        o.logging = trim_opt(o.logging.take());
        if let Some(l) = &o.logging {
            if !matches!(l.as_str(), "off" | "raw" | "clean") {
                return Err(AppError::Validation("logging must be off, raw or clean".into()));
            }
        }
        o.notes = trim_opt(o.notes.take());
        if let Some(n) = &o.notes {
            if n.len() > 8192 {
                return Err(AppError::Validation("notes are too long (max 8192)".into()));
            }
        }
        if self.protocol == Protocol::Local {
            self.auth_method = AuthMethod::None;
        }
        Ok(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input() -> SessionInput {
        SessionInput {
            name: "  web-01 ".into(),
            protocol: Protocol::Ssh,
            host: " 10.0.0.1 ".into(),
            port: None,
            username: Some(" root ".into()),
            auth_method: AuthMethod::Password,
            credential_id: Some("".into()),
            ssh_key_id: None,
            private_key_path: None,
            folder_id: None,
            environment: Environment::Production,
            favorite: false,
            color: None,
            icon: None,
            description: None,
            options: SessionOptions::default(),
            tags: vec!["Web".into(), "web".into(), " ".into(), "db".into()],
        }
    }

    #[test]
    fn validate_trims_and_dedups() {
        let v = input().validate().unwrap();
        assert_eq!(v.name, "web-01");
        assert_eq!(v.host, "10.0.0.1");
        assert_eq!(v.username.as_deref(), Some("root"));
        assert_eq!(v.credential_id, None);
        assert_eq!(v.tags, vec!["db".to_string(), "Web".to_string()]);
    }

    #[test]
    fn validate_rejects_bad_input() {
        let mut i = input();
        i.name = "  ".into();
        assert!(i.validate().is_err());
        let mut i = input();
        i.host = "".into();
        assert!(i.validate().is_err());
        let mut i = input();
        i.port = Some(0);
        assert!(i.validate().is_err());
        let mut i = input();
        i.host = "bad host;rm -rf".into();
        assert!(i.validate().is_err());
        let mut i = input();
        i.options.env = vec![EnvVar { name: "1BAD".into(), value: "x".into() }];
        assert!(i.validate().is_err());
    }

    #[test]
    fn local_sessions_need_no_host() {
        let mut i = input();
        i.protocol = Protocol::Local;
        i.host = "".into();
        let v = i.validate().unwrap();
        assert_eq!(v.auth_method, AuthMethod::None);
    }

    #[test]
    fn options_roundtrip_and_forward_compat() {
        let o: SessionOptions =
            serde_json::from_str(r#"{"keepaliveSecs":30,"notes":"deploy: run ./up.sh","unknownFuture":1}"#).unwrap();
        assert_eq!(o.keepalive_secs, Some(30));
        assert_eq!(o.notes.as_deref(), Some("deploy: run ./up.sh"));
        let s = serde_json::to_string(&o).unwrap();
        let back: SessionOptions = serde_json::from_str(&s).unwrap();
        assert_eq!(o, back);

        // Rows written before notes existed still deserialize (field defaults to None).
        let legacy: SessionOptions = serde_json::from_str(r#"{"keepaliveSecs":30}"#).unwrap();
        assert_eq!(legacy.notes, None);
    }

    #[test]
    fn validate_normalizes_and_caps_notes() {
        // A real note survives, keeping its internal line breaks.
        let mut i = input();
        i.options.notes = Some("  purpose: edge proxy\nrunbook: systemctl restart nginx  ".into());
        let v = i.validate().unwrap();
        assert_eq!(v.options.notes.as_deref(), Some("purpose: edge proxy\nrunbook: systemctl restart nginx"));

        // Whitespace-only notes are trimmed away to None.
        let mut i = input();
        i.options.notes = Some("   \n\t  ".into());
        assert_eq!(i.validate().unwrap().options.notes, None);

        // Over-long notes (> 8 KiB) are rejected.
        let mut i = input();
        i.options.notes = Some("x".repeat(8193));
        assert!(i.validate().is_err());

        // At the cap it is accepted.
        let mut i = input();
        i.options.notes = Some("x".repeat(8192));
        assert_eq!(i.validate().unwrap().options.notes.as_deref().map(str::len), Some(8192));
    }

    #[test]
    fn protocol_parse_roundtrip() {
        for p in ["ssh", "sftp", "ftp", "rdp", "vnc", "telnet", "rlogin", "serial", "local", "s3"] {
            assert_eq!(Protocol::parse(p).unwrap().as_str(), p);
        }
        assert!(Protocol::parse("gopher").is_err());
        assert_eq!(Protocol::Ssh.default_port(), Some(22));
        assert_eq!(Protocol::Ftp.default_port(), Some(21));
        assert_eq!(Protocol::Rdp.default_port(), Some(3389));
        assert!(Protocol::Ftp.needs_host());
        assert_eq!(Protocol::S3.default_port(), None);
        assert!(!Protocol::S3.needs_host());
    }
}
