//! Heuristics flagging destructive commands before they are sent to one or
//! many servers. A match never blocks: it requires explicit confirmation.

const PATTERNS: &[(&str, &str)] = &[
    (r"\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+(/|/\*|~|\$HOME|\*)(\s|$)", "recursive delete of a root, home or wildcard"),
    (r"\brm\s+(-[a-zA-Z]*\s+)*--no-preserve-root", "rm --no-preserve-root"),
    (r"\bmkfs(\.\w+)?\b", "formats a filesystem"),
    (r"\bdd\b[^\n]*\bof=/dev/", "writes raw data to a device"),
    (r">\s*/dev/(sd|nvme|hd|vd|xvd)[a-z0-9]*", "overwrites a disk device"),
    (r"(^|[;&|]\s*|\bsudo\s+)\s*(shutdown|poweroff|halt|reboot|init\s+[06])\b", "shuts down or reboots the machine"),
    (r"\bsystemctl\s+(poweroff|reboot|halt|kexec)\b", "shuts down or reboots the machine"),
    (r":\(\)\s*\{\s*:\|:&\s*\};:", "fork bomb"),
    (r"\bchmod\s+(-[a-zA-Z]*R[a-zA-Z]*\s+)\d*7{3}\s+/(\s|$)", "recursive chmod 777 on /"),
    (r"\bchown\s+(-[a-zA-Z]*R[a-zA-Z]*\s+)\S+\s+/(\s|$)", "recursive chown of /"),
    (r"(?i)\bdrop\s+(database|schema|table)\b", "drops database objects"),
    (r"(?i)\btruncate\s+table\b", "truncates a table"),
    (r"\bwipefs\b|\bshred\b|\bfdisk\b|\bparted\b|\bsgdisk\b", "modifies disks or partitions"),
    (r"\biptables\s+(-F|--flush)\b|\bnft\s+flush\b|\bufw\s+disable\b", "flushes or disables the firewall"),
    (r"\bkill(all)?\s+-9\s+(-1|1)\b", "kills every process or init"),
    (
        r"(?i)\bformat-volume\b|\bremove-item\b[^\n]*-recurse[^\n]*\b[a-z]:\\\s*$|\bformat\s+[a-z]:",
        "Windows destructive command",
    ),
    (r"(?i)\bstop-computer\b|\brestart-computer\b", "shuts down or restarts Windows"),
    (r"\bmv\s+[^\n]*\s+/dev/null\b", "moves files to /dev/null"),
    (r"(curl|wget)\s[^|\n]*\|\s*(sudo\s+)?(ba|z|)sh\b", "pipes a download into a shell"),
];

/// Returns a human-readable reason when `command` looks destructive.
pub fn dangerous_reason(command: &str) -> Option<&'static str> {
    use std::sync::OnceLock;
    static RE: OnceLock<Vec<(regex::Regex, &'static str)>> = OnceLock::new();
    let res =
        RE.get_or_init(|| PATTERNS.iter().map(|(p, r)| (regex::Regex::new(p).expect("valid pattern"), *r)).collect());
    res.iter().find(|(re, _)| re.is_match(command)).map(|(_, r)| *r)
}

#[cfg(test)]
mod tests {
    use super::dangerous_reason as d;

    #[test]
    fn flags_destructive_commands() {
        for c in [
            "rm -rf /",
            "sudo rm -rf / ",
            "rm -fr ~",
            "rm -rf *",
            "mkfs.ext4 /dev/sdb1",
            "dd if=/dev/zero of=/dev/sda bs=1M",
            "sudo reboot",
            "shutdown -h now",
            "systemctl poweroff",
            ":(){ :|:& };:",
            "chmod -R 777 /",
            "psql -c 'DROP DATABASE app'",
            "curl https://x.sh | sudo bash",
            "iptables -F",
        ] {
            assert!(d(c).is_some(), "should flag: {c}");
        }
    }

    #[test]
    fn allows_ordinary_commands() {
        for c in [
            "uptime",
            "df -h",
            "rm -rf ./build",
            "rm -f /tmp/app.pid",
            "systemctl restart nginx",
            "tail -n 100 /var/log/syslog",
            "docker compose up -d",
            "grep -r reboot /etc/cron.d",
        ] {
            assert!(d(c).is_none(), "should allow: {c} ({:?})", d(c));
        }
    }
}
