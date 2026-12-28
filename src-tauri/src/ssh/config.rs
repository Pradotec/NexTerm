//! OpenSSH client configuration (`~/.ssh/config`) import and export.
//!
//! Only what NexTerm can represent is read: `Host` blocks (with `*`, `?` and
//! `!` patterns), `HostName`, `User`, `Port`, `IdentityFile`, `ProxyJump`
//! (one or more comma-separated hops), `ForwardAgent`, `ForwardX11`, `ServerAliveInterval`, `ConnectTimeout`
//! and `Include`. As in OpenSSH, the first value found for a keyword wins,
//! scanning blocks from top to bottom. `Match` blocks are ignored. Anything
//! NexTerm cannot use is reported per host instead of being silently dropped.
//!
//! The file is only read; nothing in it is ever executed (`ProxyCommand`,
//! `LocalCommand`… are reported as unsupported).

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::models::{Session, SessionInput};

const MAX_FILE_SIZE: u64 = 1024 * 1024;
const MAX_INCLUDE_DEPTH: usize = 8;

/// A concrete host found in the configuration, with its effective settings.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SshConfigHost {
    pub alias: String,
    pub host_name: String,
    pub user: Option<String>,
    pub port: Option<u16>,
    pub identity_file: Option<String>,
    /// Ordered ProxyJump hops (`ProxyJump a,b,c` → `["a", "b", "c"]`). Each is a
    /// Host alias linked to a session on import. Empty when there is no bastion.
    pub proxy_jump: Vec<String>,
    pub forward_agent: bool,
    pub forward_x11: bool,
    pub server_alive_interval: Option<u32>,
    pub connect_timeout: Option<u32>,
    /// Settings present for this host that NexTerm does not import.
    pub unsupported: Vec<String>,
}

#[derive(Debug, Default)]
struct Block {
    patterns: Vec<String>,
    /// (lower-case keyword, raw arguments) in file order.
    entries: Vec<(String, Vec<String>)>,
    /// `Match` blocks never apply.
    is_match: bool,
}

/// Splits a line into keyword and arguments (`Key value`, `Key=value`, quotes).
fn split_line(line: &str) -> Option<(String, Vec<String>)> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') {
        return None;
    }
    let (key, rest) = match line.find(|c: char| c.is_whitespace() || c == '=') {
        Some(i) => (&line[..i], line[i..].trim_start_matches(|c: char| c.is_whitespace() || c == '=')),
        None => (line, ""),
    };
    let mut args = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    let mut has = false;
    for c in rest.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                has = true;
            }
            c if c.is_whitespace() && !quoted => {
                if has {
                    args.push(std::mem::take(&mut cur));
                    has = false;
                }
            }
            '#' if !quoted && !has => break,
            c => {
                cur.push(c);
                has = true;
            }
        }
    }
    if has {
        args.push(cur);
    }
    Some((key.to_ascii_lowercase(), args))
}

fn expand_home(p: &str, home: &Path) -> PathBuf {
    if p == "~" {
        home.to_path_buf()
    } else if let Some(rest) = p.strip_prefix("~/").or_else(|| p.strip_prefix("~\\")) {
        home.join(rest)
    } else {
        PathBuf::from(p.replace("%d", &home.to_string_lossy()))
    }
}

/// Shell-style match supporting `*` and `?` (case-insensitive, like host names).
pub fn glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.to_lowercase().chars().collect();
    let t: Vec<char> = text.to_lowercase().chars().collect();
    let (mut pi, mut ti, mut star, mut mark) = (0, 0, None, 0);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            mark = ti;
            pi += 1;
        } else if let Some(s) = star {
            pi = s + 1;
            mark += 1;
            ti = mark;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

fn block_matches(patterns: &[String], alias: &str) -> bool {
    let mut positive = false;
    for pat in patterns {
        if let Some(neg) = pat.strip_prefix('!') {
            if glob_match(neg, alias) {
                return false;
            }
        } else if glob_match(pat, alias) {
            positive = true;
        }
    }
    positive
}

fn is_concrete(pattern: &str) -> bool {
    !pattern.starts_with('!') && !pattern.contains(['*', '?'])
}

/// Reads a file, inlining `Include` directives.
fn read_lines(path: &Path, home: &Path, depth: usize, out: &mut Vec<String>) -> AppResult<()> {
    if depth > MAX_INCLUDE_DEPTH {
        return Err(AppError::Validation("too many nested Include directives".into()));
    }
    let meta = std::fs::metadata(path)?;
    if !meta.is_file() {
        return Err(AppError::Validation(format!("{} is not a file", path.display())));
    }
    if meta.len() > MAX_FILE_SIZE {
        return Err(AppError::Validation(format!("{} is too large", path.display())));
    }
    let text = std::fs::read_to_string(path)?;
    for line in text.lines() {
        match split_line(line) {
            Some((k, args)) if k == "include" => {
                for a in args {
                    let mut p = expand_home(&a, home);
                    if p.is_relative() {
                        p = home.join(".ssh").join(p);
                    }
                    for file in expand_wildcard(&p) {
                        read_lines(&file, home, depth + 1, out)?;
                    }
                }
            }
            _ => out.push(line.to_string()),
        }
    }
    Ok(())
}

/// Expands `*`/`?` in the last path component (enough for `config.d/*`).
fn expand_wildcard(p: &Path) -> Vec<PathBuf> {
    let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if !name.contains(['*', '?']) {
        return if p.is_file() { vec![p.to_path_buf()] } else { vec![] };
    }
    let Some(dir) = p.parent() else { return vec![] };
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .map(|e| e.path())
                .filter(|f| f.is_file() && glob_match(&name, &f.file_name().unwrap_or_default().to_string_lossy()))
                .collect()
        })
        .unwrap_or_default();
    files.sort();
    files
}

fn parse_blocks(lines: &[String]) -> Vec<Block> {
    // Settings before the first Host line apply to every host.
    let mut blocks = vec![Block { patterns: vec!["*".into()], ..Default::default() }];
    for line in lines {
        let Some((k, args)) = split_line(line) else { continue };
        match k.as_str() {
            "host" => blocks.push(Block { patterns: args, ..Default::default() }),
            "match" => blocks.push(Block { is_match: true, ..Default::default() }),
            _ => blocks.last_mut().expect("at least one block").entries.push((k, args)),
        }
    }
    blocks
}

fn yes(v: &str) -> bool {
    matches!(v.to_ascii_lowercase().as_str(), "yes" | "true")
}

const IGNORED: &[&str] = &[
    // Harmless or already NexTerm's behaviour.
    "hostkeyalias",
    "stricthostkeychecking",
    "userknownhostsfile",
    "identitiesonly",
    "addkeystoagent",
    "serveralivecountmax",
    "compression",
    "loglevel",
    "preferredauthentications",
    "pubkeyauthentication",
    "passwordauthentication",
    "hashknownhosts",
    "usekeychain",
    "tcpkeepalive",
    "requesttty",
];

/// Parses configuration text from `path` (with includes) into concrete hosts.
pub fn parse_file(path: &Path, home: &Path) -> AppResult<Vec<SshConfigHost>> {
    let mut lines = Vec::new();
    read_lines(path, home, 0, &mut lines)?;
    Ok(resolve(&parse_blocks(&lines), home))
}

pub fn parse_str(text: &str, home: &Path) -> Vec<SshConfigHost> {
    let lines: Vec<String> = text.lines().map(str::to_string).collect();
    resolve(&parse_blocks(&lines), home)
}

fn resolve(blocks: &[Block], home: &Path) -> Vec<SshConfigHost> {
    let mut aliases: Vec<String> = Vec::new();
    for b in blocks.iter().skip(1) {
        for p in &b.patterns {
            if is_concrete(p) && !aliases.iter().any(|a| a.eq_ignore_ascii_case(p)) {
                aliases.push(p.clone());
            }
        }
    }
    aliases
        .into_iter()
        .map(|alias| {
            let mut first: Vec<(String, Vec<String>)> = Vec::new();
            for b in blocks.iter().filter(|b| !b.is_match && block_matches(&b.patterns, &alias)) {
                for (k, v) in &b.entries {
                    // IdentityFile may repeat; every other keyword: first value wins.
                    if !first.iter().any(|(fk, _)| fk == k) {
                        first.push((k.clone(), v.clone()));
                    }
                }
            }
            let mut h = SshConfigHost { alias: alias.clone(), host_name: alias.clone(), ..Default::default() };
            for (k, v) in first {
                let val = v.first().cloned().unwrap_or_default();
                match k.as_str() {
                    "hostname" => h.host_name = val.replace("%h", &alias),
                    "user" => h.user = Some(val),
                    "port" => match val.parse::<u16>() {
                        Ok(p) if p > 0 => h.port = Some(p),
                        _ => h.unsupported.push(format!("Port {val}")),
                    },
                    "identityfile" if !val.eq_ignore_ascii_case("none") => {
                        h.identity_file = Some(expand_home(&val, home).to_string_lossy().into_owned())
                    }
                    "proxyjump" if !val.eq_ignore_ascii_case("none") => {
                        // ProxyJump may chain several hops, comma-separated (a,b,c).
                        // Hops may carry stray spaces around commas, so join the
                        // whitespace-split args back together before splitting.
                        h.proxy_jump =
                            v.join("").split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
                    }
                    "forwardagent" => h.forward_agent = yes(&val),
                    "forwardx11" => h.forward_x11 = yes(&val),
                    "serveraliveinterval" => h.server_alive_interval = val.parse().ok().filter(|n| *n <= 3600),
                    "connecttimeout" => h.connect_timeout = val.parse().ok().filter(|n| (1..=600).contains(n)),
                    k if IGNORED.contains(&k) => {}
                    "identityfile" | "proxyjump" => {}
                    _ => h.unsupported.push(format!("{} {}", original_case(&k), v.join(" "))),
                }
            }
            h
        })
        .collect()
}

/// Display name for keywords reported as unsupported.
fn original_case(k: &str) -> String {
    const KNOWN: &[&str] = &[
        "ProxyCommand",
        "LocalForward",
        "RemoteForward",
        "DynamicForward",
        "ForwardX11",
        "ForwardX11Trusted",
        "LocalCommand",
        "PermitLocalCommand",
        "CertificateFile",
        "SendEnv",
        "SetEnv",
        "ControlMaster",
        "ControlPath",
        "ControlPersist",
    ];
    KNOWN.iter().find(|n| n.eq_ignore_ascii_case(k)).map(|s| s.to_string()).unwrap_or_else(|| k.to_string())
}

/// Default key file when no IdentityFile is configured (as OpenSSH would try).
pub fn default_identity(home: &Path) -> Option<String> {
    ["id_ed25519", "id_ecdsa", "id_rsa"]
        .iter()
        .map(|n| home.join(".ssh").join(n))
        .find(|p| p.is_file())
        .map(|p| p.to_string_lossy().into_owned())
}

/// Builds the session for a host (jump host is linked afterwards by alias).
pub fn to_session_input(h: &SshConfigHost, folder_id: Option<String>, home: &Path) -> SessionInput {
    use crate::models::{AuthMethod, Environment, Protocol, SessionOptions};
    let key = h.identity_file.clone().or_else(|| default_identity(home));
    SessionInput {
        name: h.alias.clone(),
        protocol: Protocol::Ssh,
        host: h.host_name.clone(),
        port: h.port,
        username: h.user.clone(),
        auth_method: if key.is_some() { AuthMethod::Key } else { AuthMethod::Password },
        credential_id: None,
        ssh_key_id: None,
        private_key_path: key,
        folder_id,
        environment: Environment::Other,
        favorite: false,
        color: None,
        icon: None,
        description: Some("Imported from OpenSSH config".into()),
        options: SessionOptions {
            connect_timeout_secs: h.connect_timeout,
            keepalive_secs: h.server_alive_interval,
            agent_forwarding: h.forward_agent,
            x11_forwarding: h.forward_x11,
            ..Default::default()
        },
        tags: vec!["ssh-config".into()],
    }
}

/// A Host alias for a session name: letters, digits, `.`, `_` and `-` only.
fn alias_for(name: &str) -> String {
    let a: String =
        name.chars().map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '-' }).collect();
    let a = a.trim_matches('-').to_string();
    if a.is_empty() {
        "host".into()
    } else {
        a
    }
}

fn quote(v: &str) -> String {
    if v.contains(char::is_whitespace) {
        format!("\"{v}\"")
    } else {
        v.to_string()
    }
}

/// Writes SSH sessions as an OpenSSH config. Never contains secrets.
pub fn export(sessions: &[Session], all: &[Session]) -> String {
    use std::collections::HashMap;
    let mut used: HashMap<String, usize> = HashMap::new();
    let mut alias_of: HashMap<String, String> = HashMap::new();
    for s in all.iter().filter(|s| s.protocol == crate::models::Protocol::Ssh) {
        let base = alias_for(&s.name);
        let n = used.entry(base.to_lowercase()).or_insert(0);
        *n += 1;
        alias_of.insert(s.id.clone(), if *n == 1 { base } else { format!("{base}-{n}") });
    }
    let mut out = String::from("# Exported by NexTerm. Passwords and passphrases are never exported.\n");
    for s in sessions.iter().filter(|s| s.protocol == crate::models::Protocol::Ssh) {
        out.push_str(&format!("\nHost {}\n", alias_of[&s.id]));
        out.push_str(&format!("    HostName {}\n", s.host));
        if let Some(u) = &s.username {
            out.push_str(&format!("    User {}\n", quote(u)));
        }
        if let Some(p) = s.port.filter(|p| *p != 22) {
            out.push_str(&format!("    Port {p}\n"));
        }
        if let Some(k) = &s.private_key_path {
            out.push_str(&format!("    IdentityFile {}\n", quote(k)));
        }
        // Export the full ProxyJump chain (legacy single jump surfaces as one hop).
        let hops: Vec<String> = s
            .options
            .effective_jump_chain()
            .iter()
            .filter_map(|hop| {
                if let Some(id) = hop.session_ref() {
                    alias_of.get(id).cloned()
                } else if let Some(host) = hop.inline_host() {
                    let mut spec = String::new();
                    if let Some(u) = hop.username.as_deref().filter(|u| !u.is_empty()) {
                        spec.push_str(u);
                        spec.push('@');
                    }
                    spec.push_str(host);
                    if let Some(p) = hop.port.filter(|p| *p != 22) {
                        spec.push_str(&format!(":{p}"));
                    }
                    Some(spec)
                } else {
                    None
                }
            })
            .collect();
        if !hops.is_empty() {
            out.push_str(&format!("    ProxyJump {}\n", hops.join(",")));
        }
        if s.options.agent_forwarding {
            out.push_str("    ForwardAgent yes\n");
        }
        if s.options.x11_forwarding {
            out.push_str("    ForwardX11 yes\n");
        }
        if let Some(k) = s.options.keepalive_secs.filter(|k| *k > 0) {
            out.push_str(&format!("    ServerAliveInterval {k}\n"));
        }
        if let Some(t) = s.options.connect_timeout_secs {
            out.push_str(&format!("    ConnectTimeout {t}\n"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn home() -> PathBuf {
        PathBuf::from(if cfg!(windows) { "C:\\Users\\me" } else { "/home/me" })
    }

    #[test]
    fn globbing() {
        assert!(glob_match("*.example.com", "web.example.com"));
        assert!(glob_match("web-??", "WEB-01"));
        assert!(!glob_match("web-?", "web-01"));
        assert!(block_matches(&["*".into(), "!bastion".into()], "web"));
        assert!(!block_matches(&["*".into(), "!bastion".into()], "bastion"));
    }

    #[test]
    fn first_value_wins_and_wildcards_apply() {
        let cfg = r#"
# global
ServerAliveInterval 30

Host bastion
    HostName bastion.example.com
    User jump
    Port 2222

Host web-01 web-02
    HostName %h.internal
    ProxyJump bastion
    ForwardAgent yes
    ForwardX11 yes
    IdentityFile ~/.ssh/deploy_ed25519

Host *.internal !db.internal
    User deploy

Host *
    User fallback
    ServerAliveInterval 99
    ProxyCommand nc %h %p
    StrictHostKeyChecking no

Match host foo
    User nope
"#;
        let hosts = parse_str(cfg, &home());
        assert_eq!(hosts.iter().map(|h| h.alias.as_str()).collect::<Vec<_>>(), ["bastion", "web-01", "web-02"]);
        let b = &hosts[0];
        assert_eq!(
            (b.host_name.as_str(), b.user.as_deref(), b.port),
            ("bastion.example.com", Some("jump"), Some(2222))
        );
        assert_eq!(b.server_alive_interval, Some(30), "global setting comes first");
        let w = &hosts[1];
        assert_eq!(w.host_name, "web-01.internal");
        assert_eq!(w.user.as_deref(), Some("fallback"), "patterns match the alias, not HostName");
        assert_eq!(w.proxy_jump, vec!["bastion".to_string()]);
        assert!(w.forward_agent);
        assert!(w.forward_x11);
        assert!(!b.forward_x11);
        assert_eq!(w.identity_file.as_deref(), Some(home().join(".ssh/deploy_ed25519").to_str().unwrap()));
        assert_eq!(w.unsupported, vec!["ProxyCommand nc %h %p".to_string()]);
    }

    #[test]
    fn key_value_forms_and_quotes() {
        let hosts = parse_str("Host=a\n  HostName=10.0.0.5\n  User \"John Doe\"  # comment\n  Port=bad\n", &home());
        assert_eq!(hosts[0].host_name, "10.0.0.5");
        assert_eq!(hosts[0].user.as_deref(), Some("John Doe"));
        assert_eq!(hosts[0].unsupported, vec!["Port bad".to_string()]);
    }

    #[test]
    fn includes_are_followed() {
        let dir = std::env::temp_dir().join(format!("nexterm-sshcfg-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join(".ssh/config.d")).unwrap();
        std::fs::write(dir.join(".ssh/config"), "Include config.d/*\nHost main\n  User root\n").unwrap();
        std::fs::write(dir.join(".ssh/config.d/a.conf"), "Host extra\n  HostName 192.0.2.10\n").unwrap();
        let hosts = parse_file(&dir.join(".ssh/config"), &dir).unwrap();
        assert_eq!(hosts.iter().map(|h| h.alias.as_str()).collect::<Vec<_>>(), ["extra", "main"]);
        std::fs::write(dir.join(".ssh/loop"), "Include ~/.ssh/loop\n").unwrap();
        assert!(parse_file(&dir.join(".ssh/loop"), &dir).is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn export_round_trip() {
        let hosts = parse_str(
            "Host bastion\n HostName b.example.com\n User j\nHost app server\n HostName 10.1.1.1\n Port 2200\n ProxyJump bastion\n ForwardAgent yes\n",
            &home(),
        );
        let now = "2026-01-01T00:00:00Z".to_string();
        let sessions: Vec<Session> = hosts
            .iter()
            .enumerate()
            .map(|(i, h)| {
                let mut input = to_session_input(h, None, Path::new("/nonexistent"));
                if !h.proxy_jump.is_empty() {
                    input.options.jump_host = Some(crate::models::JumpHost { session_id: Some("id0".into()) });
                }
                Session {
                    id: format!("id{i}"),
                    name: input.name,
                    protocol: input.protocol,
                    host: input.host,
                    port: input.port,
                    username: input.username,
                    auth_method: input.auth_method,
                    credential_id: None,
                    ssh_key_id: None,
                    private_key_path: input.private_key_path,
                    folder_id: None,
                    environment: input.environment,
                    favorite: false,
                    color: None,
                    icon: None,
                    description: None,
                    options: input.options,
                    tags: input.tags,
                    sort_order: i as i64,
                    last_connected_at: None,
                    created_at: now.clone(),
                    updated_at: now.clone(),
                }
            })
            .collect();
        let text = export(&sessions, &sessions);
        assert!(!text.to_lowercase().contains("password "));
        let back = parse_str(&text, &home());
        assert_eq!(back.len(), 3);
        let app = back.iter().find(|h| h.alias == "app").unwrap();
        assert_eq!((app.host_name.as_str(), app.port), ("10.1.1.1", Some(2200)));
        assert_eq!(app.proxy_jump, vec!["bastion".to_string()]);
        assert!(app.forward_agent);
        assert_eq!(alias_for("My Server (prod)"), "My-Server--prod");
    }

    #[test]
    fn proxy_jump_parses_multiple_hops() {
        // `ProxyJump a,b,c` imports as an ordered 3-hop chain.
        let hosts = parse_str(
            "Host target\n HostName 10.0.0.9\n ProxyJump edge, mid ,core\nHost edge\n HostName e\nHost mid\n HostName m\nHost core\n HostName c\n",
            &home(),
        );
        let t = hosts.iter().find(|h| h.alias == "target").unwrap();
        assert_eq!(t.proxy_jump, vec!["edge".to_string(), "mid".to_string(), "core".to_string()]);
        // A single hop still parses to a one-element list.
        let one = parse_str("Host t\n HostName x\n ProxyJump gw\n", &home());
        assert_eq!(one[0].proxy_jump, vec!["gw".to_string()]);
        // `ProxyJump none` disables it.
        let none = parse_str("Host t\n HostName x\n ProxyJump none\n", &home());
        assert!(none[0].proxy_jump.is_empty());
    }
}
