//! Validation of values coming from the frontend. Everything received over
//! IPC is untrusted and is checked here before it reaches protocol engines,
//! the filesystem or the database.

use std::path::{Component, Path, PathBuf};

use crate::error::{AppError, AppResult};

/// Accepts DNS names, IPv4 and IPv6 literals (optionally bracketed).
pub fn validate_host(host: &str) -> AppResult<()> {
    let h = host.trim();
    if h.is_empty() {
        return Err(AppError::Validation("host is required".into()));
    }
    if h.len() > 253 {
        return Err(AppError::Validation("host name is too long".into()));
    }
    let inner = h.strip_prefix('[').and_then(|s| s.strip_suffix(']')).unwrap_or(h);
    if inner.parse::<std::net::IpAddr>().is_ok() {
        return Ok(());
    }
    let ok = inner.split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            && !label.starts_with('-')
            && !label.ends_with('-')
    });
    if !ok {
        return Err(AppError::Validation(format!("'{h}' is not a valid host name or IP address")));
    }
    Ok(())
}

pub fn validate_username(user: &str) -> AppResult<()> {
    if user.len() > 256 {
        return Err(AppError::Validation("username is too long".into()));
    }
    if user.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(AppError::Validation("username contains invalid characters".into()));
    }
    Ok(())
}

pub fn validate_color(color: &str) -> AppResult<()> {
    let hex = color.strip_prefix('#').unwrap_or("");
    if (hex.len() == 6 || hex.len() == 3) && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err(AppError::Validation(format!("invalid color '{color}' (expected #RRGGBB)")))
    }
}

/// Joins `relative` onto `base`, rejecting absolute paths and any `..`
/// component that would escape `base` (path traversal).
pub fn safe_join(base: &Path, relative: &str) -> AppResult<PathBuf> {
    let rel = Path::new(relative);
    let mut out = base.to_path_buf();
    for comp in rel.components() {
        match comp {
            Component::Normal(c) => out.push(c),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(AppError::Validation(format!("unsafe path '{relative}'")));
            }
        }
    }
    Ok(out)
}

/// Validates a file name (single path component, no separators).
pub fn validate_file_name(name: &str) -> AppResult<()> {
    if name.is_empty() || name == "." || name == ".." {
        return Err(AppError::Validation("invalid file name".into()));
    }
    if name.contains('/') || name.contains('\\') || name.contains('\0') {
        return Err(AppError::Validation("file name must not contain path separators".into()));
    }
    #[cfg(windows)]
    {
        const RESERVED: &[char] = &['<', '>', ':', '"', '|', '?', '*'];
        if name.chars().any(|c| RESERVED.contains(&c) || (c as u32) < 32) {
            return Err(AppError::Validation("file name contains characters not allowed on Windows".into()));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosts() {
        for ok in ["example.com", "10.0.0.1", "::1", "[fe80::1]", "srv_01.lan", "localhost"] {
            assert!(validate_host(ok).is_ok(), "{ok}");
        }
        for bad in ["", "a b", "foo;ls", "-bad.com", "a..b", "x/y", "$(id)"] {
            assert!(validate_host(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn usernames() {
        assert!(validate_username("root").is_ok());
        assert!(validate_username("DOMAIN\\user").is_ok());
        assert!(validate_username("a b").is_err());
        assert!(validate_username("a\nb").is_err());
    }

    #[test]
    fn colors() {
        assert!(validate_color("#5B9CF5").is_ok());
        assert!(validate_color("#fff").is_ok());
        assert!(validate_color("red").is_err());
        assert!(validate_color("#12345g").is_err());
    }

    #[test]
    fn safe_join_blocks_traversal() {
        let base = Path::new("/tmp/nexterm");
        assert_eq!(safe_join(base, "a/b.txt").unwrap(), Path::new("/tmp/nexterm/a/b.txt"));
        assert_eq!(safe_join(base, "./a").unwrap(), Path::new("/tmp/nexterm/a"));
        assert!(safe_join(base, "../etc/passwd").is_err());
        assert!(safe_join(base, "a/../../x").is_err());
        assert!(safe_join(base, "/etc/passwd").is_err());
    }

    #[test]
    fn file_names() {
        assert!(validate_file_name("nginx.conf").is_ok());
        assert!(validate_file_name("..").is_err());
        assert!(validate_file_name("a/b").is_err());
        assert!(validate_file_name("a\\b").is_err());
        assert!(validate_file_name("").is_err());
    }
}
