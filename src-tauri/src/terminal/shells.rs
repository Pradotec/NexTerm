//! Detection of local shells available on this machine.

use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShellInfo {
    pub id: String,
    pub name: String,
    pub program: String,
    pub args: Vec<String>,
    pub is_default: bool,
}

#[cfg(windows)]
pub fn detect_shells() -> Vec<ShellInfo> {
    let mut out = Vec::new();
    let mut push = |id: &str, name: &str, program: String, args: Vec<String>| {
        if !out.iter().any(|s: &ShellInfo| s.id == id) {
            out.push(ShellInfo { id: id.into(), name: name.into(), program, args, is_default: false });
        }
    };
    if let Ok(p) = which::which("pwsh.exe") {
        push("pwsh", "PowerShell", p.to_string_lossy().into(), vec!["-NoLogo".into()]);
    }
    if let Ok(p) = which::which("powershell.exe") {
        push("powershell", "Windows PowerShell", p.to_string_lossy().into(), vec!["-NoLogo".into()]);
    }
    if let Ok(p) = which::which("cmd.exe") {
        push("cmd", "Command Prompt", p.to_string_lossy().into(), vec![]);
    }
    if let Ok(p) = which::which("wsl.exe") {
        push("wsl", "WSL", p.to_string_lossy().into(), vec![]);
    }
    for candidate in [r"C:\Program Files\Git\bin\bash.exe", r"C:\Program Files (x86)\Git\bin\bash.exe"] {
        if std::path::Path::new(candidate).exists() {
            push("git-bash", "Git Bash", candidate.into(), vec!["--login".into(), "-i".into()]);
        }
    }
    if let Some(first) = out.first_mut() {
        first.is_default = true;
    }
    out
}

#[cfg(not(windows))]
pub fn detect_shells() -> Vec<ShellInfo> {
    let mut out: Vec<ShellInfo> = Vec::new();
    let login_shell = std::env::var("SHELL").ok();
    let mut candidates: Vec<String> = Vec::new();
    if let Some(s) = &login_shell {
        candidates.push(s.clone());
    }
    if let Ok(content) = std::fs::read_to_string("/etc/shells") {
        candidates
            .extend(content.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')).map(String::from));
    }
    for c in ["/bin/bash", "/bin/zsh", "/usr/bin/fish", "/bin/sh"] {
        candidates.push(c.into());
    }
    for c in candidates {
        let path = std::path::Path::new(&c);
        if !path.exists() {
            continue;
        }
        let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        if name.is_empty() || out.iter().any(|s| s.id == name) {
            continue;
        }
        if matches!(name.as_str(), "nologin" | "false" | "git-shell" | "rbash") {
            continue;
        }
        let pretty = match name.as_str() {
            "bash" => "Bash",
            "zsh" => "Zsh",
            "fish" => "Fish",
            "sh" => "sh",
            "dash" => "Dash",
            other => other,
        };
        out.push(ShellInfo {
            id: name.clone(),
            name: pretty.into(),
            program: c.clone(),
            args: vec!["-l".into()],
            is_default: login_shell.as_deref() == Some(c.as_str()),
        });
    }
    if !out.iter().any(|s| s.is_default) {
        if let Some(first) = out.first_mut() {
            first.is_default = true;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    #[test]
    fn detects_at_least_one_shell() {
        let shells = super::detect_shells();
        assert!(!shells.is_empty());
        assert_eq!(shells.iter().filter(|s| s.is_default).count(), 1);
    }
}
