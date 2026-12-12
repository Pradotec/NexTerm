//! Runs the monitoring probe of the host operating system *locally* (the same
//! fixed command NexTerm sends over SSH) and checks the parsed values. CI runs
//! this on Linux, macOS and Windows, so each real probe is exercised on a real
//! system of that kind.

use std::process::Command;

use nexterm_lib::monitoring::parse;
use nexterm_lib::monitoring::probes::{probe, Platform};

fn run(cmd: &str) -> String {
    let out = if cfg!(windows) {
        let mut parts = cmd.splitn(2, ' ');
        let exe = parts.next().unwrap();
        let args: Vec<&str> = parts.next().unwrap_or("").split(' ').collect();
        Command::new(exe).args(args).output().expect("run probe")
    } else {
        Command::new("sh").arg("-c").arg(cmd).output().expect("run probe")
    };
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    assert!(text.contains("@@end"), "probe did not finish:\n{text}\nstderr: {}", String::from_utf8_lossy(&out.stderr));
    text
}

fn host_platform() -> Option<Platform> {
    if cfg!(target_os = "linux") {
        Some(Platform::Linux)
    } else if cfg!(target_os = "macos") {
        Some(Platform::MacOs)
    } else if cfg!(target_os = "freebsd") {
        Some(Platform::FreeBsd)
    } else if cfg!(windows) {
        Some(Platform::Windows)
    } else {
        None
    }
}

#[test]
fn local_probe_reports_real_values() {
    let Some(platform) = host_platform() else { return };
    let a = parse::parse(&run(&probe(platform, true)));
    std::thread::sleep(std::time::Duration::from_millis(1200));
    let b = parse::parse(&run(&probe(platform, true)));
    let s = parse::sample(&b, Some(&a));
    eprintln!("{platform:?}: {s:#?}");

    assert!(!s.hostname.is_empty(), "hostname");
    assert!(!s.user.is_empty(), "user");
    assert!(!s.distro.is_empty() && !s.distro_id.is_empty(), "operating system name");
    assert!(s.cpus >= 1, "cpu count");
    let cpu = s.cpu_percent.expect("cpu usage after two samples");
    assert!((0.0..=100.0).contains(&cpu), "cpu {cpu}");
    assert!(s.mem_total_kb > 256 * 1024, "memory total {}", s.mem_total_kb);
    assert!(s.mem_available_kb > 0 && s.mem_available_kb <= s.mem_total_kb, "memory available {}", s.mem_available_kb);
    assert!(s.uptime_secs > 0, "uptime");
    assert!(!s.disks.is_empty(), "at least one disk");
    assert!(s.disks.iter().all(|d| d.total_kb > 0 && d.used_kb <= d.total_kb), "disk sizes");
    assert!(!s.processes.is_empty(), "process list");
}
