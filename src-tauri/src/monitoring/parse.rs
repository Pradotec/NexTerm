//! Parsers for the monitoring probe output.

use std::collections::HashMap;

use serde::Serialize;

/// Raw counters from one probe run.
#[derive(Debug, Clone)]
pub struct Snapshot {
    pub cpu_total: u64,
    pub cpu_idle: u64,
    /// Busy percentage reported directly by the server (macOS, Windows).
    pub cpu_pct: Option<f64>,
    pub mem: HashMap<String, u64>,
    pub load: [f64; 3],
    pub uptime_secs: f64,
    pub net: Vec<(String, u64, u64)>,
    pub disks: Vec<Disk>,
    pub hostname: String,
    pub kernel: String,
    pub distro: String,
    pub distro_id: String,
    pub user: String,
    pub cpus: u32,
    pub processes: Vec<Process>,
    pub taken_at: std::time::Instant,
}

impl Default for Snapshot {
    fn default() -> Self {
        Self {
            cpu_total: 0,
            cpu_idle: 0,
            cpu_pct: None,
            mem: HashMap::new(),
            load: [0.0; 3],
            uptime_secs: 0.0,
            net: vec![],
            disks: vec![],
            hostname: String::new(),
            kernel: String::new(),
            distro: String::new(),
            distro_id: String::new(),
            user: String::new(),
            cpus: 0,
            processes: vec![],
            taken_at: std::time::Instant::now(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Disk {
    pub filesystem: String,
    pub mount: String,
    pub total_kb: u64,
    pub used_kb: u64,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Process {
    pub pid: u32,
    pub user: String,
    pub cpu: f64,
    pub mem: f64,
    pub command: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetRate {
    pub iface: String,
    pub rx_bytes: u64,
    pub tx_bytes: u64,
    /// Bytes per second since the previous sample; None on the first.
    pub rx_rate: Option<f64>,
    pub tx_rate: Option<f64>,
}

/// What the UI receives. Only values actually reported by the server.
#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    pub at: String,
    pub hostname: String,
    pub kernel: String,
    pub distro: String,
    /// `ID` from /etc/os-release (e.g. `debian`, `ubuntu`), for the icon.
    pub distro_id: String,
    /// The account the probe ran as (`id -un`).
    pub user: String,
    pub cpus: u32,
    /// None on the first sample (CPU usage needs two readings).
    pub cpu_percent: Option<f64>,
    pub mem_total_kb: u64,
    pub mem_available_kb: u64,
    pub swap_total_kb: u64,
    pub swap_free_kb: u64,
    pub load: [f64; 3],
    pub uptime_secs: u64,
    pub disks: Vec<Disk>,
    pub net: Vec<NetRate>,
    pub processes: Vec<Process>,
}

fn sections(out: &str) -> HashMap<&str, Vec<&str>> {
    let mut map: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut cur = None;
    for line in out.lines() {
        if let Some(name) = line.strip_prefix("@@") {
            cur = Some(name.trim());
            map.entry(name.trim()).or_default();
        } else if let Some(c) = cur {
            map.get_mut(c).unwrap().push(line);
        }
    }
    map
}

pub fn parse(out: &str) -> Snapshot {
    let s = sections(out);
    let get = |k: &str| s.get(k).cloned().unwrap_or_default();
    let mut snap = Snapshot { taken_at: std::time::Instant::now(), ..Default::default() };

    if let Some(line) = get("stat").first() {
        let v: Vec<u64> = line.split_whitespace().skip(1).filter_map(|x| x.parse().ok()).collect();
        // user nice system idle iowait irq softirq steal (guest counted in user)
        snap.cpu_total = v.iter().take(8).sum();
        snap.cpu_idle = v.get(3).copied().unwrap_or(0) + v.get(4).copied().unwrap_or(0);
    }
    snap.cpu_pct = get("cpupct")
        .first()
        .and_then(|l| l.trim().replace(',', ".").parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .map(|v| v.clamp(0.0, 100.0));
    for l in get("mem") {
        if let Some((k, rest)) = l.split_once(':') {
            if let Some(n) = rest.split_whitespace().next().and_then(|n| n.parse().ok()) {
                snap.mem.insert(k.trim().to_string(), n);
            }
        }
    }
    if let Some(l) = get("load").first() {
        let v: Vec<f64> = l.split_whitespace().take(3).filter_map(|x| x.parse().ok()).collect();
        if v.len() == 3 {
            snap.load = [v[0], v[1], v[2]];
        }
    }
    if let Some(l) = get("uptime").first() {
        snap.uptime_secs = l.split_whitespace().next().and_then(|x| x.parse().ok()).unwrap_or(0.0);
    }
    for l in get("net") {
        if let Some((name, rest)) = l.split_once(':') {
            let v: Vec<u64> = rest.split_whitespace().filter_map(|x| x.parse().ok()).collect();
            let name = name.trim();
            if v.len() >= 9 && name != "lo" {
                snap.net.push((name.to_string(), v[0], v[8]));
            }
        }
    }
    for l in get("df").iter().skip(1) {
        let f: Vec<&str> = l.split_whitespace().collect();
        if f.len() >= 6 {
            let fs = f[0];
            let mount = f[5..].join(" ");
            if ["tmpfs", "devtmpfs", "overlay", "squashfs", "udev", "none", "shm", "devfs", "fdescfs", "procfs"].contains(&fs)
                || fs.starts_with("/dev/loop")
                || fs.starts_with("map ")
                // macOS: system volumes share the container of "/"
                || mount.starts_with("/System/Volumes/")
                || mount.starts_with("/private/var/vm")
                || mount.starts_with("/Library/Developer/CoreSimulator")
            {
                continue;
            }
            let (Ok(total), Ok(used)) = (f[1].parse(), f[2].parse()) else { continue };
            if total == 0 {
                continue;
            }
            snap.disks.push(Disk { filesystem: fs.into(), mount, total_kb: total, used_kb: used });
        }
    }
    snap.hostname = get("host").first().map(|s| s.trim().to_string()).unwrap_or_default();
    snap.kernel = get("kernel").first().map(|s| s.trim().to_string()).unwrap_or_default();
    snap.distro = get("os")
        .iter()
        .find_map(|l| l.strip_prefix("PRETTY_NAME="))
        .map(|v| v.trim_matches('"').to_string())
        .unwrap_or_default();
    snap.distro_id = get("os")
        .iter()
        .find_map(|l| l.strip_prefix("ID="))
        .map(|v| v.trim().trim_matches('"').to_ascii_lowercase())
        .unwrap_or_default();
    snap.user = get("user").first().map(|s| s.trim().to_string()).unwrap_or_default();
    snap.cpus = get("nproc").first().and_then(|s| s.trim().parse().ok()).unwrap_or(0);
    for l in get("ps").iter().skip(1) {
        let f: Vec<&str> = l.split_whitespace().collect();
        if f.len() >= 5 {
            snap.processes.push(Process {
                pid: f[0].parse().unwrap_or(0),
                user: f[1].into(),
                cpu: f[2].parse().unwrap_or(0.0),
                mem: f[3].parse().unwrap_or(0.0),
                command: f[4..].join(" "),
            });
        }
    }
    snap
}

pub fn sample(cur: &Snapshot, prev: Option<&Snapshot>) -> Sample {
    let cpu_percent = cur.cpu_pct.map(|v| (v * 10.0).round() / 10.0).or_else(|| {
        prev.and_then(|p| {
            let total = cur.cpu_total.checked_sub(p.cpu_total)?;
            let idle = cur.cpu_idle.checked_sub(p.cpu_idle)?;
            (total > 0).then(|| ((total - idle.min(total)) as f64 / total as f64 * 1000.0).round() / 10.0)
        })
    });
    let secs = prev.map(|p| cur.taken_at.duration_since(p.taken_at).as_secs_f64()).filter(|s| *s > 0.0);
    let net = cur
        .net
        .iter()
        .map(|(name, rx, tx)| {
            let before = prev.and_then(|p| p.net.iter().find(|(n, _, _)| n == name));
            let rate = |now: u64, then: u64| secs.and_then(|s| now.checked_sub(then).map(|d| d as f64 / s));
            NetRate {
                iface: name.clone(),
                rx_bytes: *rx,
                tx_bytes: *tx,
                rx_rate: before.and_then(|(_, r, _)| rate(*rx, *r)),
                tx_rate: before.and_then(|(_, _, t)| rate(*tx, *t)),
            }
        })
        .collect();
    let m = |k: &str| cur.mem.get(k).copied().unwrap_or(0);
    Sample {
        at: chrono::Utc::now().to_rfc3339(),
        hostname: cur.hostname.clone(),
        kernel: cur.kernel.clone(),
        distro: cur.distro.clone(),
        distro_id: cur.distro_id.clone(),
        user: cur.user.clone(),
        cpus: cur.cpus,
        cpu_percent,
        mem_total_kb: m("MemTotal"),
        mem_available_kb: if cur.mem.contains_key("MemAvailable") {
            m("MemAvailable")
        } else {
            m("MemFree") + m("Buffers") + m("Cached")
        },
        swap_total_kb: m("SwapTotal"),
        swap_free_kb: m("SwapFree"),
        load: cur.load,
        uptime_secs: cur.uptime_secs as u64,
        disks: cur.disks.clone(),
        net,
        processes: cur.processes.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OUT: &str = "@@stat
cpu  100 0 50 800 50 0 0 0 0 0
@@mem
MemTotal:        2000000 kB
MemFree:          500000 kB
MemAvailable:    1200000 kB
SwapTotal:       1000000 kB
SwapFree:         900000 kB
@@load
0.52 0.40 0.30 1/200 1234
@@uptime
86400.12 100.0
@@net
Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo:  999 1 0 0 0 0 0 0 999 1 0 0 0 0 0 0
  eth0: 1000 10 0 0 0 0 0 0 2000 20 0 0 0 0 0 0
@@df
Filesystem     1024-blocks    Used Available Capacity Mounted on
/dev/sda1         10000000 4000000   6000000      40% /
tmpfs               100000       0    100000       0% /run
/dev/sdb1          2000000  500000   1500000      25% /var/lib/my data
@@host
web-01
@@kernel
6.1.0-18-amd64
@@os
NAME=\"Debian GNU/Linux\"
PRETTY_NAME=\"Debian GNU/Linux 12 (bookworm)\"
ID=debian
@@nproc
4
@@ps
    PID USER     %CPU %MEM COMMAND
    812 www-data 12.5  3.1 nginx: worker
      1 root      0.0  0.2 systemd
@@user
root
@@end
";

    #[test]
    fn parses_probe_output() {
        let s = parse(OUT);
        assert_eq!(s.hostname, "web-01");
        assert_eq!(s.distro, "Debian GNU/Linux 12 (bookworm)");
        assert_eq!(s.cpus, 4);
        assert_eq!((s.distro_id.as_str(), s.user.as_str()), ("debian", "root"));
        assert_eq!(s.load, [0.52, 0.40, 0.30]);
        assert_eq!(s.net, [("eth0".to_string(), 1000, 2000)]);
        assert_eq!(s.disks.len(), 2, "tmpfs skipped");
        assert_eq!(s.disks[1].mount, "/var/lib/my data");
        assert_eq!(s.processes[0].command, "nginx: worker");
        let first = sample(&s, None);
        assert_eq!(first.cpu_percent, None, "no invented CPU value on the first sample");
        assert_eq!(first.mem_available_kb, 1_200_000);
        assert_eq!(first.uptime_secs, 86400);
    }

    #[test]
    fn cpu_and_network_rates_from_deltas() {
        let a = parse(OUT);
        let mut b =
            parse(&OUT.replace("cpu  100 0 50 800 50", "cpu  160 0 70 900 70").replace("eth0: 1000", "eth0: 3000"));
        b.taken_at = a.taken_at + std::time::Duration::from_secs(2);
        let s = sample(&b, Some(&a));
        // total delta 200, idle+iowait delta 120 → 40 % busy
        assert_eq!(s.cpu_percent, Some(40.0));
        assert_eq!(s.net[0].rx_rate, Some(1000.0));
        assert_eq!(s.net[0].tx_rate, Some(0.0));
    }
}

#[cfg(test)]
mod platform_tests {
    use super::*;

    // Shape of the macOS probe output (awk already converted it).
    const MAC: &str = "@@cpupct\n23.4\n@@mem\nMemTotal: 16777216 kB\nMemAvailable: 6000000 kB\nSwapTotal: 2097152 kB\nSwapFree: 1048576 kB\n\
@@load\n1.50 1.20 1.00\n@@uptime\n90061\n@@net\nen0: 5000 0 0 0 0 0 0 0 7000\n\
@@df\nFilesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s1s1 488245288 10000000 300000000 4% /\n\
/dev/disk3s5 488245288 150000000 300000000 34% /System/Volumes/Data\ndevfs 200 200 0 100% /dev\nmap auto_home 0 0 0 100% /System/Volumes/Data/home\n\
@@host\nmac-mini\n@@kernel\n23.4.0\n@@os\nPRETTY_NAME=\"macOS 14.4\"\nID=macos\n@@nproc\n8\n@@user\nadmin\n@@end\n";

    // Shape of the Windows PowerShell probe output (CRLF line endings).
    const WIN: &str = "@@cpupct\r\n7\r\n@@mem\r\nMemTotal: 8388608 kB\r\nMemAvailable: 4194304 kB\r\nSwapTotal: 1310720 kB\r\nSwapFree: 1200000 kB\r\n\
@@uptime\r\n3600\r\n@@net\r\nIntel[R] Ethernet Connection I219-V: 123456 0 0 0 0 0 0 0 654321\r\n\
@@df\r\nFilesystem 1024-blocks Used Available Capacity Mounted\r\nC: 249000000 120000000 129000000 0% C:\r\n\
@@host\r\nWIN-SRV01\r\n@@kernel\r\n10.0.20348\r\n@@os\r\nPRETTY_NAME=\"Microsoft Windows Server 2022 Standard\"\r\nID=windows\r\n\
@@nproc\r\n4\r\n@@user\r\nAdministrator\r\n@@end\r\n";

    #[test]
    fn macos_output() {
        let s = parse(MAC);
        let first = sample(&s, None);
        assert_eq!(first.cpu_percent, Some(23.4), "reported directly by the server");
        assert_eq!((first.mem_total_kb, first.mem_available_kb), (16_777_216, 6_000_000));
        assert_eq!((first.swap_total_kb, first.swap_free_kb), (2_097_152, 1_048_576));
        assert_eq!(first.uptime_secs, 90061);
        assert_eq!(first.load, [1.5, 1.2, 1.0]);
        assert_eq!(s.net, [("en0".to_string(), 5000, 7000)]);
        assert_eq!(
            s.disks.iter().map(|d| d.mount.as_str()).collect::<Vec<_>>(),
            ["/"],
            "system volumes and devfs skipped"
        );
        assert_eq!((s.distro.as_str(), s.distro_id.as_str(), s.cpus), ("macOS 14.4", "macos", 8));
    }

    #[test]
    fn windows_output() {
        let s = parse(WIN);
        let first = sample(&s, None);
        assert_eq!(first.cpu_percent, Some(7.0));
        assert_eq!(first.mem_available_kb, 4_194_304);
        assert_eq!(first.uptime_secs, 3600);
        assert_eq!(s.net, [("Intel[R] Ethernet Connection I219-V".to_string(), 123_456, 654_321)]);
        assert_eq!(s.disks[0].mount, "C:");
        assert_eq!(s.disks[0].used_kb, 120_000_000);
        assert_eq!(
            (s.hostname.as_str(), s.distro_id.as_str(), s.user.as_str()),
            ("WIN-SRV01", "windows", "Administrator")
        );
        assert_eq!(s.distro, "Microsoft Windows Server 2022 Standard");
    }
}
