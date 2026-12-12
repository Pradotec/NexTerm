//! Fixed, read-only probe commands per remote operating system. Each one
//! prints the same `@@section` layout (Linux /proc-like lines where possible)
//! so one parser handles them all. No user input is ever interpolated.

use base64::{engine::general_purpose::STANDARD as B64, Engine};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    Linux,
    MacOs,
    FreeBsd,
    Windows,
}

/// Detection: `uname -s` succeeds on Unix-like systems; on Windows (cmd.exe or
/// PowerShell as the OpenSSH shell) it fails and the PowerShell probe is used.
pub const DETECT: &str = "uname -s";

pub fn platform_from_uname(code: Option<u32>, out: &str) -> Platform {
    match (code, out.trim()) {
        (Some(0), "Darwin") => Platform::MacOs,
        (Some(0), "FreeBSD") => Platform::FreeBsd,
        (Some(0), _) => Platform::Linux,
        _ => Platform::Windows,
    }
}

const MAC_COMMON: &str = "LC_ALL=C; export LC_ALL; \
echo @@cpupct; ps -A -o %cpu= | awk -v n=\"$(sysctl -n hw.ncpu)\" '{s+=$1} END {if (n>0) {v=s/n; if (v>100) v=100; printf \"%.1f\\n\", v}}'; \
echo @@mem; sysctl -n hw.memsize | awk '{printf \"MemTotal: %d kB\\n\", $1/1024}'; \
vm_stat | awk '/page size of/ {ps=$8} /Pages free/ {f=$3} /Pages inactive/ {i=$3} /Pages speculative/ {s=$3} END {gsub(/\\./,\"\",f); gsub(/\\./,\"\",i); gsub(/\\./,\"\",s); printf \"MemAvailable: %d kB\\n\", (f+i+s)*ps/1024}'; \
sysctl -n vm.swapusage | awk '{t=$3; f=$9; gsub(/M/,\"\",t); gsub(/M/,\"\",f); printf \"SwapTotal: %d kB\\nSwapFree: %d kB\\n\", t*1024, f*1024}'; \
echo @@load; sysctl -n vm.loadavg | awk '{print $2, $3, $4}'; \
echo @@uptime; echo $(( $(date +%s) - $(sysctl -n kern.boottime | awk -F'[ ,]+' '{print $4}') )); \
echo @@net; netstat -ibn | awk '$3 ~ /^<Link/ && $1 !~ /^lo/ {print $1\": \"$(NF-4)\" 0 0 0 0 0 0 0 \"$(NF-1)}'; \
echo @@df; df -kP 2>/dev/null; \
echo @@host; hostname; \
echo @@kernel; uname -r; \
echo @@os; sw_vers | awk -F':[ \\t]+' '/ProductName/ {n=$2} /ProductVersion/ {v=$2} END {print \"PRETTY_NAME=\\\"\"n\" \"v\"\\\"\"; print \"ID=macos\"}'; \
echo @@nproc; sysctl -n hw.ncpu; \
echo @@user; id -un; ";

const BSD_COMMON: &str = "LC_ALL=C; export LC_ALL; \
echo @@stat; sysctl -n kern.cp_time | awk '{print \"cpu\", $1, $2, $3, $5, 0, $4, 0, 0}'; \
echo @@mem; ps=$(sysctl -n hw.pagesize); \
sysctl -n hw.physmem | awk '{printf \"MemTotal: %d kB\\n\", $1/1024}'; \
echo $(sysctl -n vm.stats.vm.v_free_count) $(sysctl -n vm.stats.vm.v_inactive_count) $(sysctl -n vm.stats.vm.v_cache_count 2>/dev/null || echo 0) | awk -v ps=\"$ps\" '{printf \"MemAvailable: %d kB\\n\", ($1+$2+$3)*ps/1024}'; \
swapinfo -k 2>/dev/null | awk 'NR>1 {t+=$2; f+=$4} END {printf \"SwapTotal: %d kB\\nSwapFree: %d kB\\n\", t, f}'; \
echo @@load; sysctl -n vm.loadavg | awk '{print $2, $3, $4}'; \
echo @@uptime; echo $(( $(date +%s) - $(sysctl -n kern.boottime | awk -F'[ ,]+' '{print $4}') )); \
echo @@net; netstat -ibn | awk '$3 ~ /^<Link/ && $1 !~ /^lo/ {print $1\": \"$(NF-4)\" 0 0 0 0 0 0 0 \"$(NF-1)}'; \
echo @@df; df -kP 2>/dev/null; \
echo @@host; hostname; \
echo @@kernel; uname -r; \
echo @@os; echo \"PRETTY_NAME=\\\"FreeBSD $(freebsd-version 2>/dev/null || uname -r)\\\"\"; echo ID=freebsd; \
echo @@nproc; sysctl -n hw.ncpu; \
echo @@user; id -un; ";

const WIN_COMMON: &str = r#"$ErrorActionPreference='SilentlyContinue'; $ProgressPreference='SilentlyContinue'
$os = Get-CimInstance Win32_OperatingSystem
$cs = Get-CimInstance Win32_ComputerSystem
'@@cpupct'
$p = Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'"
if ($p) { $p.PercentProcessorTime } else { (Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average }
'@@mem'
"MemTotal: $($os.TotalVisibleMemorySize) kB"
"MemAvailable: $($os.FreePhysicalMemory) kB"
"SwapTotal: $($os.SizeStoredInPagingFiles) kB"
"SwapFree: $($os.FreeSpaceInPagingFiles) kB"
'@@uptime'
[int64]((Get-Date) - $os.LastBootUpTime).TotalSeconds
'@@net'
Get-CimInstance Win32_PerfRawData_Tcpip_NetworkInterface | Where-Object { $_.Name -notmatch 'isatap|Loopback|Teredo' } | ForEach-Object { ($_.Name -replace ':','_') + ': ' + $_.BytesReceivedPersec + ' 0 0 0 0 0 0 0 ' + $_.BytesSentPersec }
'@@df'
'Filesystem 1024-blocks Used Available Capacity Mounted'
Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { $t = [int64]($_.Size / 1024); $f = [int64]($_.FreeSpace / 1024); "$($_.DeviceID) $t $($t - $f) $f 0% $($_.DeviceID)" }
'@@host'
$env:COMPUTERNAME
'@@kernel'
$os.Version
'@@os'
'PRETTY_NAME="' + $os.Caption + '"'
'ID=windows'
'@@nproc'
$cs.NumberOfLogicalProcessors
'@@user'
$env:USERNAME
"#;

const WIN_PS: &str = r#"'@@ps'
'PID USER %CPU %MEM COMMAND'
$n = [math]::Max(1, $cs.NumberOfLogicalProcessors); $total = [double]$os.TotalVisibleMemorySize * 1024
Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $_.Name -ne '_Total' -and $_.Name -ne 'Idle' } | Sort-Object PercentProcessorTime -Descending | Select-Object -First 15 | ForEach-Object { '{0} - {1:N1} {2:N1} {3}' -f $_.IDProcess, ($_.PercentProcessorTime / $n), ($_.WorkingSetPrivate * 100 / $total), $_.Name }
"#;

/// Wraps a PowerShell script so that it runs whatever the OpenSSH default shell is.
fn powershell(script: &str) -> String {
    let utf16: Vec<u8> = script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    format!("powershell -NoProfile -NonInteractive -EncodedCommand {}", B64.encode(utf16))
}

/// The probe for a platform; `processes` adds the top-process list (monitoring page).
pub fn probe(platform: Platform, processes: bool) -> String {
    match platform {
        Platform::Linux => (if processes { super::PROBE } else { super::STATUS_PROBE }).to_string(),
        Platform::MacOs => format!(
            "{MAC_COMMON}{}echo @@end",
            if processes { "echo @@ps; ps -A -r -o pid,user,pcpu,pmem,comm | head -n 16; " } else { "" }
        ),
        Platform::FreeBsd => format!(
            "{BSD_COMMON}{}echo @@end",
            if processes { "echo @@ps; ps -ax -o pid,user,pcpu,pmem,comm -r | head -n 16; " } else { "" }
        ),
        Platform::Windows => powershell(&format!("{WIN_COMMON}{}'@@end'\n", if processes { WIN_PS } else { "" })),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_platforms() {
        assert_eq!(platform_from_uname(Some(0), "Linux\n"), Platform::Linux);
        assert_eq!(platform_from_uname(Some(0), "Darwin\n"), Platform::MacOs);
        assert_eq!(platform_from_uname(Some(0), "FreeBSD\n"), Platform::FreeBsd);
        assert_eq!(platform_from_uname(Some(1), "'uname' is not recognized"), Platform::Windows);
        assert_eq!(platform_from_uname(None, ""), Platform::Windows);
    }

    #[test]
    fn windows_probe_is_one_encoded_powershell_command() {
        let cmd = probe(Platform::Windows, true);
        let b64 = cmd.strip_prefix("powershell -NoProfile -NonInteractive -EncodedCommand ").unwrap();
        assert!(!b64.contains(' ') && !b64.contains('"') && !b64.contains('\''));
        let bytes = B64.decode(b64).unwrap();
        let utf16: Vec<u16> = bytes.chunks(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        let script = String::from_utf16(&utf16).unwrap();
        assert!(script.contains("'@@ps'") && script.trim_end().ends_with("'@@end'"));
        assert!(!probe(Platform::Windows, false).contains(&B64.encode("@@ps")));
    }

    #[test]
    fn unix_probes_end_with_marker() {
        for p in [Platform::Linux, Platform::MacOs, Platform::FreeBsd] {
            assert!(probe(p, true).contains("@@ps"));
            assert!(!probe(p, false).contains("@@ps"));
            assert!(probe(p, false).trim_end().ends_with("@@end"));
        }
    }
}
