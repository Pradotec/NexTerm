//! Network toolbox commands. Each tool runs on one explicit target and logs
//! a line in the activity history.

use std::collections::HashMap;
use std::net::IpAddr;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::State;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::oneshot;

use crate::error::{AppError, AppResult};
use crate::models::new_id;
use crate::network::{
    self, tls, DnsResult, HttpRequest, HttpResponse, Interface, PortResult, PortState, ProcessTool, UdpResult,
};
use crate::state::AppState;

/// Cancellable long-running network operations.
#[derive(Default, Clone)]
pub struct NetRuns {
    inner: Arc<Mutex<HashMap<String, oneshot::Sender<()>>>>,
}

impl NetRuns {
    fn start(&self) -> (String, oneshot::Receiver<()>) {
        let id = new_id();
        let (tx, rx) = oneshot::channel();
        self.inner.lock().unwrap().insert(id.clone(), tx);
        (id, rx)
    }
    fn finish(&self, id: &str) {
        self.inner.lock().unwrap().remove(id);
    }
    pub fn cancel(&self, id: &str) -> bool {
        self.inner.lock().unwrap().remove(id).map(|tx| tx.send(()).is_ok()).unwrap_or(false)
    }
    pub fn cancel_all(&self) {
        for (_, tx) in self.inner.lock().unwrap().drain() {
            let _ = tx.send(());
        }
    }
}

async fn log(state: &AppState, title: String, detail: Option<String>, status: &str) {
    let _ = state.db.log_activity("network", None, &title, detail.as_deref(), status).await;
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum LineEvent {
    Line { text: String },
    Done { code: Option<i32>, cancelled: bool },
    Error { message: String },
}

#[tauri::command]
pub async fn net_run_process(
    state: State<'_, AppState>,
    tool: ProcessTool,
    host: Option<String>,
    count: Option<u32>,
    on_event: Channel<LineEvent>,
) -> AppResult<String> {
    let host = host.filter(|h| !h.trim().is_empty()).map(|h| network::target(&h)).transpose()?;
    let (program, args) = network::process_command(tool, host.as_deref(), count.unwrap_or(4))?;
    let mut cmd = tokio::process::Command::new(&program);
    cmd.args(&args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = cmd.spawn().map_err(|e| AppError::Other(format!("cannot run {program}: {e}. Is it installed?")))?;
    let (id, cancel) = state.net.start();
    let title = match &host {
        Some(h) => format!("{tool:?} {h}").to_lowercase(),
        None => format!("{tool:?}").to_lowercase(),
    };
    let (stdout, stderr) = (child.stdout.take().unwrap(), child.stderr.take().unwrap());
    for out in [Box::new(stdout) as Box<dyn tokio::io::AsyncRead + Send + Unpin>, Box::new(stderr)] {
        let ch = on_event.clone();
        tokio::spawn(async move {
            let mut r = BufReader::new(out);
            let mut buf = Vec::new();
            while let Ok(n) = r.read_until(b'\n', &mut buf).await {
                if n == 0 {
                    break;
                }
                let text = String::from_utf8_lossy(&buf).trim_end_matches(['\r', '\n']).to_string();
                let _ = ch.send(LineEvent::Line { text });
                buf.clear();
            }
        });
    }
    let runs = state.net.clone();
    let db = state.db.clone();
    let rid = id.clone();
    tokio::spawn(async move {
        let (code, cancelled) = tokio::select! {
            s = child.wait() => (s.ok().and_then(|s| s.code()), false),
            _ = cancel => {
                let _ = child.kill().await;
                (None, true)
            }
        };
        runs.finish(&rid);
        // Let the output readers flush their last lines.
        tokio::time::sleep(Duration::from_millis(50)).await;
        let _ = on_event.send(LineEvent::Done { code, cancelled });
        let status = if cancelled {
            "cancelled"
        } else if code == Some(0) {
            "ok"
        } else {
            "error"
        };
        let _ =
            db.log_activity("network", None, &title, code.map(|c| format!("exit code {c}")).as_deref(), status).await;
    });
    Ok(id)
}

#[tauri::command]
pub fn net_cancel(state: State<'_, AppState>, id: String) -> bool {
    state.net.cancel(&id)
}

fn parse_server(server: Option<String>) -> AppResult<Option<IpAddr>> {
    server
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(|s| {
            s.parse::<IpAddr>().map_err(|_| AppError::Validation(format!("DNS server '{s}' must be an IP address")))
        })
        .transpose()
}

#[tauri::command]
pub async fn net_dns(
    state: State<'_, AppState>,
    name: String,
    record_type: String,
    server: Option<String>,
) -> AppResult<DnsResult> {
    let r = network::dns_lookup(&name, &record_type, parse_server(server)?).await;
    log(
        &state,
        format!("dns {name} {record_type}"),
        r.as_ref().err().map(|e| e.to_string()),
        if r.is_ok() { "ok" } else { "error" },
    )
    .await;
    r
}

#[tauri::command]
pub async fn net_reverse_dns(state: State<'_, AppState>, ip: String, server: Option<String>) -> AppResult<DnsResult> {
    let r = network::reverse_dns(&ip, parse_server(server)?).await;
    log(
        &state,
        format!("reverse dns {ip}"),
        r.as_ref().err().map(|e| e.to_string()),
        if r.is_ok() { "ok" } else { "error" },
    )
    .await;
    r
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum PortEvent {
    Result(PortResult),
    Done { open: usize, closed: usize, filtered: usize, cancelled: bool, elapsed_ms: u128 },
}

/// TCP connect check of an explicit host and explicit ports (at most 1024).
#[tauri::command]
pub async fn net_port_check(
    state: State<'_, AppState>,
    host: String,
    ports: String,
    timeout_ms: Option<u64>,
    on_event: Channel<PortEvent>,
) -> AppResult<String> {
    let host = network::target(&host)?;
    let ports = network::parse_ports(&ports)?;
    let first = network::resolve_one(&host, ports[0]).await?;
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(2000).clamp(100, 30_000));
    let (id, mut cancel) = state.net.start();
    let runs = state.net.clone();
    let db = state.db.clone();
    let rid = id.clone();
    tokio::spawn(async move {
        let started = Instant::now();
        let sem = Arc::new(tokio::sync::Semaphore::new(32));
        let mut set = tokio::task::JoinSet::new();
        for p in &ports {
            let addr = std::net::SocketAddr::new(first.ip(), *p);
            let sem = sem.clone();
            set.spawn(async move {
                let _permit = sem.acquire_owned().await;
                network::check_port(addr, timeout).await
            });
        }
        let (mut open, mut closed, mut filtered, mut cancelled) = (0, 0, 0, false);
        loop {
            tokio::select! {
                r = set.join_next() => match r {
                    Some(Ok(r)) => {
                        match r.state {
                            PortState::Open => open += 1,
                            PortState::Closed => closed += 1,
                            PortState::Filtered => filtered += 1,
                        }
                        let _ = on_event.send(PortEvent::Result(r));
                    }
                    Some(Err(_)) => {}
                    None => break,
                },
                _ = &mut cancel => {
                    set.abort_all();
                    cancelled = true;
                    break;
                }
            }
        }
        runs.finish(&rid);
        let elapsed_ms = started.elapsed().as_millis();
        let _ = on_event.send(PortEvent::Done { open, closed, filtered, cancelled, elapsed_ms });
        let detail = format!("{} port(s): {open} open, {closed} closed, {filtered} filtered", ports.len());
        let _ = db
            .log_activity(
                "network",
                None,
                &format!("port check {host}"),
                Some(&detail),
                if cancelled { "cancelled" } else { "ok" },
            )
            .await;
    });
    Ok(id)
}

#[tauri::command]
pub async fn net_udp_probe(
    state: State<'_, AppState>,
    host: String,
    port: u16,
    payload: String,
    timeout_ms: Option<u64>,
) -> AppResult<UdpResult> {
    let host = network::target(&host)?;
    if port == 0 {
        return Err(AppError::Validation("port must be 1–65535".into()));
    }
    if payload.len() > 1400 {
        return Err(AppError::Validation("payload is limited to 1400 bytes".into()));
    }
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(3000).clamp(100, 30_000));
    let r = network::udp_probe(&host, port, &payload, timeout).await;
    log(
        &state,
        format!("udp probe {host}:{port}"),
        r.as_ref().ok().map(|r| r.note.clone()),
        if r.is_ok() { "ok" } else { "error" },
    )
    .await;
    r
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WhoisResult {
    pub server: String,
    pub text: String,
}

#[tauri::command]
pub async fn net_whois(state: State<'_, AppState>, query: String) -> AppResult<WhoisResult> {
    let r = network::whois(&query).await;
    log(
        &state,
        format!("whois {query}"),
        r.as_ref().err().map(|e| e.to_string()),
        if r.is_ok() { "ok" } else { "error" },
    )
    .await;
    let (server, text) = r?;
    Ok(WhoisResult { server, text })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalNetwork {
    pub hostname: String,
    pub interfaces: Vec<Interface>,
    pub dns_servers: Vec<String>,
}

#[tauri::command]
pub async fn net_local_info() -> LocalNetwork {
    tokio::task::spawn_blocking(|| LocalNetwork {
        hostname: hostname(),
        interfaces: network::interfaces(),
        dns_servers: network::dns_servers(),
    })
    .await
    .unwrap_or(LocalNetwork { hostname: String::new(), interfaces: vec![], dns_servers: vec![] })
}

fn hostname() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok().map(|s| s.trim().to_string()))
        .unwrap_or_default()
}

/// Public IP through an external service: only with the user's explicit consent.
#[tauri::command]
pub async fn net_public_ip(state: State<'_, AppState>, consent: bool) -> AppResult<String> {
    if !consent {
        return Err(AppError::Validation(
            "looking up the public IP contacts an external service and needs your consent".into(),
        ));
    }
    let client = network::http_client(Duration::from_secs(10))?;
    let mut last = String::new();
    for url in ["https://api.ipify.org", "https://ifconfig.me/ip"] {
        match client.get(url).send().await {
            Ok(r) if r.status().is_success() => {
                let ip = r.text().await.unwrap_or_default().trim().to_string();
                if ip.parse::<IpAddr>().is_ok() {
                    log(&state, "public ip lookup".into(), Some(url.into()), "ok").await;
                    return Ok(ip);
                }
            }
            Ok(r) => last = format!("{url}: HTTP {}", r.status()),
            Err(e) => last = format!("{url}: {}", network::error_chain(&e)),
        }
    }
    log(&state, "public ip lookup".into(), Some(last.clone()), "error").await;
    Err(AppError::Other(format!("public IP lookup failed ({last})")))
}

#[tauri::command]
pub async fn net_http(state: State<'_, AppState>, request: HttpRequest) -> AppResult<HttpResponse> {
    let title = format!("http {} {}", request.method.to_uppercase(), request.url);
    let r = network::http(request).await;
    let detail = match &r {
        Ok(r) => format!("{} {} in {} ms", r.status, r.reason, r.elapsed_ms),
        Err(e) => e.to_string(),
    };
    log(&state, title, Some(detail), if r.is_ok() { "ok" } else { "error" }).await;
    r
}

#[tauri::command]
pub async fn net_tls(
    state: State<'_, AppState>,
    host: String,
    port: Option<u16>,
    sni: Option<String>,
) -> AppResult<tls::TlsReport> {
    let port = port.unwrap_or(443);
    let r = tls::inspect(&host, port, sni.as_deref()).await;
    let detail = match &r {
        Ok(r) if r.trusted => format!("trusted, {}", r.protocol),
        Ok(r) => format!("NOT trusted: {}", r.trust_error.clone().unwrap_or_default()),
        Err(e) => e.to_string(),
    };
    log(
        &state,
        format!("tls {host}:{port}"),
        Some(detail),
        if matches!(&r, Ok(r) if r.trusted) { "ok" } else { "error" },
    )
    .await;
    r
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum BandwidthEvent {
    Progress { bytes: u64, elapsed_ms: u128, mbps: f64 },
    Done { bytes: u64, elapsed_ms: u128, mbps: f64, cancelled: bool, error: Option<String> },
}

/// Downloads from a URL the user typed and measures throughput. The data is
/// discarded. Capped at `max_mb` (1–1024 MB).
#[tauri::command]
pub async fn net_bandwidth(
    state: State<'_, AppState>,
    url: String,
    max_mb: Option<u64>,
    on_event: Channel<BandwidthEvent>,
) -> AppResult<String> {
    let url = network::validate_url(&url)?;
    let max = max_mb.unwrap_or(100).clamp(1, 1024) * 1024 * 1024;
    let client = network::http_client(Duration::from_secs(600))?;
    let (id, mut cancel) = state.net.start();
    let runs = state.net.clone();
    let db = state.db.clone();
    let rid = id.clone();
    tokio::spawn(async move {
        use futures_util::StreamExt;
        let started = Instant::now();
        let mut bytes = 0u64;
        let mut error = None;
        let mut cancelled = false;
        let mbps =
            |b: u64, t: Duration| if t.as_secs_f64() > 0.0 { b as f64 * 8.0 / 1e6 / t.as_secs_f64() } else { 0.0 };
        match client.get(url.clone()).send().await.and_then(|r| r.error_for_status()) {
            Err(e) => error = Some(network::error_chain(&e)),
            Ok(resp) => {
                let mut stream = resp.bytes_stream();
                let mut last = Instant::now();
                loop {
                    tokio::select! {
                        c = stream.next() => match c {
                            Some(Ok(c)) => {
                                bytes += c.len() as u64;
                                if last.elapsed() > Duration::from_millis(250) {
                                    last = Instant::now();
                                    let t = started.elapsed();
                                    let _ = on_event.send(BandwidthEvent::Progress { bytes, elapsed_ms: t.as_millis(), mbps: mbps(bytes, t) });
                                }
                                if bytes >= max { break; }
                            }
                            Some(Err(e)) => { error = Some(e.to_string()); break; }
                            None => break,
                        },
                        _ = &mut cancel => { cancelled = true; break; }
                    }
                }
            }
        }
        runs.finish(&rid);
        let t = started.elapsed();
        let rate = mbps(bytes, t);
        let _ = on_event.send(BandwidthEvent::Done {
            bytes,
            elapsed_ms: t.as_millis(),
            mbps: rate,
            cancelled,
            error: error.clone(),
        });
        let detail = error.clone().unwrap_or_else(|| format!("{:.1} Mbit/s over {} MB", rate, bytes / 1_048_576));
        let _ = db
            .log_activity(
                "network",
                None,
                &format!("bandwidth {}", url.host_str().unwrap_or("")),
                Some(&detail),
                if error.is_some() { "error" } else { "ok" },
            )
            .await;
    });
    Ok(id)
}
