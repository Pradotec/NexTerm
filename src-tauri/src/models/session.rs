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
///
/// This is the legacy single-bastion shape, kept for backward compatibility:
/// rows written before multi-hop chains existed still deserialize into it, and
/// it is read as a one-element [`SessionOptions::effective_jump_chain`].
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct JumpHost {
    pub session_id: Option<String>,
}

/// One hop in an ordered ProxyJump chain. A hop is either a reference to a
/// saved SSH session (`session_id`) or inline connection details (`host` plus
/// the usual auth fields). `session_id` wins when both are present.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct JumpHop {
    /// A saved SSH session to connect through for this hop.
    pub session_id: Option<String>,
    /// Inline host for this hop (used only when `session_id` is empty).
    pub host: Option<String>,
    pub port: Option<u16>,
    pub username: Option<String>,
    pub auth_method: Option<AuthMethod>,
    pub credential_id: Option<String>,
    pub ssh_key_id: Option<String>,
    pub private_key_path: Option<String>,
}

impl JumpHop {
    /// A reference to a saved session, if this hop uses one.
    pub fn session_ref(&self) -> Option<&str> {
        self.session_id.as_deref().filter(|s| !s.is_empty())
    }
    /// An inline host, if this hop is configured inline (no saved session).
    pub fn inline_host(&self) -> Option<&str> {
        self.host.as_deref().filter(|h| !h.is_empty())
    }
    /// A hop with neither a saved session nor an inline host carries nothing
    /// to connect to and is dropped before use.
    pub fn is_empty(&self) -> bool {
        self.session_ref().is_none() && self.inline_host().is_none()
    }
}

/// Maximum number of hops in a ProxyJump chain. Guards against runaway or
/// cyclic configurations building an unbounded tunnel.
pub const MAX_JUMP_HOPS: usize = 8;

/// Validates an ordered jump chain for the session `target_id`: enforces the
/// hop cap, rejects a hop that references the target itself, and rejects the
/// same saved session appearing twice (a cycle). Returns the ordered,
/// non-empty hops to connect through, in order. Pure — unit-tested, no I/O.
pub fn validate_jump_chain(chain: &[JumpHop], target_id: &str) -> AppResult<Vec<JumpHop>> {
    let hops: Vec<JumpHop> = chain.iter().filter(|h| !h.is_empty()).cloned().collect();
    if hops.len() > MAX_JUMP_HOPS {
        return Err(AppError::Validation(format!(
            "too many jump hops ({}; at most {MAX_JUMP_HOPS} are allowed)",
            hops.len()
        )));
    }
    let mut seen: Vec<String> = Vec::new();
    for hop in &hops {
        if let Some(id) = hop.session_ref() {
            if id == target_id {
                return Err(AppError::Validation("a session cannot be its own bastion".into()));
            }
            if seen.iter().any(|s| s == id) {
                return Err(AppError::Validation("a jump host appears more than once in the chain".into()));
            }
            seen.push(id.to_string());
        }
    }
    Ok(hops)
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
    /// Legacy single bastion. Still read for backward compatibility; a present
    /// value is surfaced as a one-element chain by `effective_jump_chain`.
    pub jump_host: Option<JumpHost>,
    /// Ordered ProxyJump chain (hop 1 is dialed directly, the target is reached
    /// through the last hop). When set and non-empty it takes precedence over
    /// `jump_host`. Lives in the options JSON, so old rows need no migration.
    #[serde(default)]
    pub jump_chain: Option<Vec<JumpHop>>,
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
    /// SSH only: request zlib transport compression. `None`/`false` leaves it
    /// off (russh then offers only "none"). Helps on slow/high-latency links
    /// with compressible output; adds CPU on fast local links.
    #[serde(default)]
    pub compression: Option<bool>,
    // --- Mount as drive (per-session) -----------------------------------
    /// Mount: preferred Windows drive letter (e.g. "Y"). Empty/None = auto-pick
    /// a free letter. An occupied preferred letter falls back to a free one.
    #[serde(default)]
    pub mount_drive_letter: Option<String>,
    /// Mount: custom Unix mountpoint. Empty/None = the default directory under
    /// the app data dir.
    #[serde(default)]
    pub mount_path: Option<String>,
    /// Mount: remote subtree to expose as the drive root (e.g. "/home/deploy").
    /// Empty/None = the login/home root. SFTP/SSH only.
    #[serde(default)]
    pub mount_remote_path: Option<String>,
    /// Mount: alternate SSH username used for the MOUNT only, independent of the
    /// terminal session's user (so a session connecting as root can mount as
    /// another user). SFTP has no `su`; this is a genuine separate SSH login.
    #[serde(default)]
    pub mount_user: Option<String>,
    /// Mount: managed SSH key id authenticating [`Self::mount_user`]. When unset
    /// and `mount_user` is set, the normal password path (vault/prompt) is used.
    #[serde(default)]
    pub mount_ssh_key_id: Option<String>,
    /// Mount: automatically mount this session at app startup (non-interactive
    /// only — key auth, or a password already saved in the vault).
    #[serde(default)]
    pub mount_at_startup: bool,
}

impl SessionOptions {
    /// The effective, ordered jump chain for this session. `jump_chain` wins
    /// when it is present and has at least one usable hop; otherwise the legacy
    /// single `jump_host` is surfaced as a one-element chain. Empty hops are
    /// dropped. This is the single place that reconciles the old and new shapes.
    pub fn effective_jump_chain(&self) -> Vec<JumpHop> {
        if let Some(chain) = &self.jump_chain {
            let hops: Vec<JumpHop> = chain.iter().filter(|h| !h.is_empty()).cloned().collect();
            if !hops.is_empty() {
                return hops;
            }
        }
        match self.jump_host.as_ref().and_then(|j| j.session_id.as_deref()).filter(|s| !s.is_empty()) {
            Some(id) => vec![JumpHop { session_id: Some(id.to_string()), ..Default::default() }],
            None => Vec::new(),
        }
    }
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
        // Mount options (per-session). All optional; normalized and validated so
        // nothing unchecked reaches the mount layer.
        o.mount_drive_letter = trim_opt(o.mount_drive_letter.take());
        if let Some(d) = &o.mount_drive_letter {
            let up = d.to_ascii_uppercase();
            if up.len() != 1 || !up.chars().next().is_some_and(|c| c.is_ascii_uppercase()) {
                return Err(AppError::Validation("mount drive letter must be a single letter A–Z".into()));
            }
            o.mount_drive_letter = Some(up);
        }
        o.mount_path = trim_opt(o.mount_path.take());
        if let Some(p) = &o.mount_path {
            if p.len() > 4096 || p.chars().any(|c| c.is_control()) {
                return Err(AppError::Validation("invalid mount path".into()));
            }
        }
        o.mount_remote_path = trim_opt(o.mount_remote_path.take());
        if let Some(p) = &o.mount_remote_path {
            if p.len() > 4096 || p.chars().any(|c| c.is_control()) {
                return Err(AppError::Validation("invalid remote path".into()));
            }
        }
        o.mount_user = trim_opt(o.mount_user.take());
        if let Some(u) = &o.mount_user {
            v::validate_username(u)?;
        }
        o.mount_ssh_key_id = trim_opt(o.mount_ssh_key_id.take());
        // Normalize and validate the ProxyJump chain. Empty hops are dropped;
        // inline hosts/usernames are trimmed and validated like the main ones.
        if let Some(chain) = o.jump_chain.take() {
            let mut hops: Vec<JumpHop> = Vec::new();
            for mut hop in chain {
                hop.session_id = trim_opt(hop.session_id.take());
                hop.host = trim_opt(hop.host.take());
                hop.username = trim_opt(hop.username.take());
                hop.credential_id = trim_opt(hop.credential_id.take());
                hop.ssh_key_id = trim_opt(hop.ssh_key_id.take());
                hop.private_key_path = trim_opt(hop.private_key_path.take());
                if hop.is_empty() {
                    continue;
                }
                if let Some(h) = hop.inline_host() {
                    v::validate_host(h)?;
                }
                if let Some(u) = hop.username.as_deref() {
                    v::validate_username(u)?;
                }
                if let Some(0) = hop.port {
                    return Err(AppError::Validation("jump hop port must be between 1 and 65535".into()));
                }
                hops.push(hop);
            }
            if hops.len() > MAX_JUMP_HOPS {
                return Err(AppError::Validation(format!(
                    "too many jump hops ({}; at most {MAX_JUMP_HOPS} are allowed)",
                    hops.len()
                )));
            }
            o.jump_chain = if hops.is_empty() { None } else { Some(hops) };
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
    fn legacy_jump_host_maps_to_one_hop_chain() {
        // A session carrying only the old single `jump_host` is seen as a
        // one-element chain, so single-bastion setups keep working untouched.
        let o =
            SessionOptions { jump_host: Some(JumpHost { session_id: Some("bastion-1".into()) }), ..Default::default() };
        let chain = o.effective_jump_chain();
        assert_eq!(chain.len(), 1);
        assert_eq!(chain[0].session_ref(), Some("bastion-1"));
        // An empty legacy jump host yields no hops.
        let o = SessionOptions { jump_host: Some(JumpHost { session_id: Some("".into()) }), ..Default::default() };
        assert!(o.effective_jump_chain().is_empty());
        assert!(SessionOptions::default().effective_jump_chain().is_empty());
    }

    #[test]
    fn jump_chain_takes_precedence_and_drops_empties() {
        let o = SessionOptions {
            jump_host: Some(JumpHost { session_id: Some("legacy".into()) }),
            jump_chain: Some(vec![
                JumpHop { session_id: Some("a".into()), ..Default::default() },
                JumpHop::default(), // dropped
                JumpHop { host: Some("inline.example".into()), port: Some(2222), ..Default::default() },
            ]),
            ..Default::default()
        };
        let chain = o.effective_jump_chain();
        assert_eq!(chain.len(), 2, "legacy jump_host is ignored when a chain is present");
        assert_eq!(chain[0].session_ref(), Some("a"));
        assert_eq!(chain[1].inline_host(), Some("inline.example"));
        assert_eq!(chain[1].port, Some(2222));
        // A chain made only of empty hops falls back to the legacy jump host.
        let o = SessionOptions {
            jump_host: Some(JumpHost { session_id: Some("legacy".into()) }),
            jump_chain: Some(vec![JumpHop::default()]),
            ..Default::default()
        };
        assert_eq!(o.effective_jump_chain()[0].session_ref(), Some("legacy"));
    }

    #[test]
    fn validate_jump_chain_rules() {
        // Order is preserved and empties removed.
        let chain = vec![
            JumpHop { session_id: Some("a".into()), ..Default::default() },
            JumpHop { session_id: Some("b".into()), ..Default::default() },
        ];
        let out = validate_jump_chain(&chain, "target").unwrap();
        assert_eq!(out.iter().filter_map(|h| h.session_ref()).collect::<Vec<_>>(), ["a", "b"]);

        // A hop referencing the target itself is rejected.
        let self_ref = vec![JumpHop { session_id: Some("target".into()), ..Default::default() }];
        assert!(validate_jump_chain(&self_ref, "target").is_err());

        // The same saved session twice is a cycle.
        let dup = vec![
            JumpHop { session_id: Some("a".into()), ..Default::default() },
            JumpHop { session_id: Some("a".into()), ..Default::default() },
        ];
        assert!(validate_jump_chain(&dup, "target").is_err());

        // More than MAX_JUMP_HOPS is rejected.
        let too_many: Vec<JumpHop> =
            (0..=MAX_JUMP_HOPS).map(|i| JumpHop { session_id: Some(format!("h{i}")), ..Default::default() }).collect();
        assert!(validate_jump_chain(&too_many, "target").is_err());

        // Exactly MAX_JUMP_HOPS is allowed; repeated inline hosts are fine.
        let max: Vec<JumpHop> =
            (0..MAX_JUMP_HOPS).map(|i| JumpHop { session_id: Some(format!("h{i}")), ..Default::default() }).collect();
        assert_eq!(validate_jump_chain(&max, "target").unwrap().len(), MAX_JUMP_HOPS);
        let inline_dupes = vec![
            JumpHop { host: Some("gw.example".into()), ..Default::default() },
            JumpHop { host: Some("gw.example".into()), ..Default::default() },
        ];
        assert_eq!(validate_jump_chain(&inline_dupes, "target").unwrap().len(), 2);
    }

    #[test]
    fn options_roundtrip_jump_chain_and_compression() {
        let o = SessionOptions {
            jump_chain: Some(vec![
                JumpHop { session_id: Some("a".into()), ..Default::default() },
                JumpHop {
                    host: Some("gw.example".into()),
                    port: Some(2200),
                    username: Some("ops".into()),
                    auth_method: Some(AuthMethod::Key),
                    private_key_path: Some("/k".into()),
                    ..Default::default()
                },
            ]),
            compression: Some(true),
            ..Default::default()
        };
        let s = serde_json::to_string(&o).unwrap();
        let back: SessionOptions = serde_json::from_str(&s).unwrap();
        assert_eq!(o, back);
        // camelCase keys are used on the wire.
        assert!(s.contains("jumpChain"), "{s}");
        assert!(s.contains("\"compression\":true"), "{s}");

        // Legacy rows (no jumpChain, no compression) still deserialize.
        let legacy: SessionOptions = serde_json::from_str(r#"{"jumpHost":{"sessionId":"bastion"}}"#).unwrap();
        assert_eq!(legacy.jump_chain, None);
        assert_eq!(legacy.compression, None);
        assert_eq!(legacy.effective_jump_chain()[0].session_ref(), Some("bastion"));
    }

    #[test]
    fn validate_normalizes_jump_chain() {
        let mut i = input();
        i.options.jump_chain = Some(vec![
            JumpHop { session_id: Some("  jb  ".into()), ..Default::default() },
            JumpHop::default(),
            JumpHop { host: Some("  gw.example  ".into()), username: Some(" ops ".into()), ..Default::default() },
        ]);
        let v = i.validate().unwrap();
        let chain = v.options.jump_chain.unwrap();
        assert_eq!(chain.len(), 2);
        assert_eq!(chain[0].session_ref(), Some("jb"));
        assert_eq!(chain[1].inline_host(), Some("gw.example"));
        assert_eq!(chain[1].username.as_deref(), Some("ops"));

        // A chain of only empty hops normalizes to None.
        let mut i = input();
        i.options.jump_chain = Some(vec![JumpHop::default()]);
        assert_eq!(i.validate().unwrap().options.jump_chain, None);

        // A bad inline host is rejected.
        let mut i = input();
        i.options.jump_chain = Some(vec![JumpHop { host: Some("bad host;rm".into()), ..Default::default() }]);
        assert!(i.validate().is_err());
    }

    #[test]
    fn mount_options_roundtrip_and_validate() {
        // camelCase round-trip, and legacy rows (no mount fields) still load.
        let o = SessionOptions {
            mount_drive_letter: Some("Y".into()),
            mount_path: Some("/mnt/web".into()),
            mount_remote_path: Some("/home/deploy".into()),
            mount_user: Some("deploy".into()),
            mount_ssh_key_id: Some("key-1".into()),
            mount_at_startup: true,
            ..Default::default()
        };
        let s = serde_json::to_string(&o).unwrap();
        assert!(s.contains("mountDriveLetter"), "{s}");
        assert!(s.contains("mountRemotePath"), "{s}");
        assert!(s.contains("mountAtStartup"), "{s}");
        let back: SessionOptions = serde_json::from_str(&s).unwrap();
        assert_eq!(o, back);
        let legacy: SessionOptions = serde_json::from_str(r#"{"keepaliveSecs":30}"#).unwrap();
        assert_eq!(legacy.mount_drive_letter, None);
        assert!(!legacy.mount_at_startup);

        // Normalization: drive letter is upper-cased; a bad one is rejected.
        let mut i = input();
        i.options.mount_drive_letter = Some(" y ".into());
        i.options.mount_user = Some(" deploy ".into());
        i.options.mount_remote_path = Some(" /home/deploy ".into());
        let v = i.validate().unwrap();
        assert_eq!(v.options.mount_drive_letter.as_deref(), Some("Y"));
        assert_eq!(v.options.mount_user.as_deref(), Some("deploy"));
        assert_eq!(v.options.mount_remote_path.as_deref(), Some("/home/deploy"));

        let mut bad = input();
        bad.options.mount_drive_letter = Some("ZZ".into());
        assert!(bad.validate().is_err());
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
