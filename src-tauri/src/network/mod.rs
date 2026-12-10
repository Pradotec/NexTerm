//! Network diagnostics. Every tool acts on one explicit target typed by the
//! user; nothing here discovers or scans networks on its own.
//!
//! External programs (ping, traceroute, route and connection tables) are run
//! directly with separate arguments — never through a shell — and only after
//! the target has been validated.

pub mod tls;

use std::net::{IpAddr, SocketAddr};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpStream, UdpSocket};

use crate::error::{AppError, AppResult};
use crate::security::validation::validate_host;

/// Most ports a single TCP check may probe.
pub const MAX_PORTS: usize = 1024;

pub fn strip_brackets(h: &str) -> &str {
    h.trim().strip_prefix('[').and_then(|s| s.strip_suffix(']')).unwrap_or(h.trim())
}

/// Validates a host and returns it without IPv6 brackets.
pub fn target(host: &str) -> AppResult<String> {
    validate_host(host)?;
    Ok(strip_brackets(host).to_string())
}

/// Parses "22, 80, 8000-8010" into a sorted, de-duplicated list.
pub fn parse_ports(spec: &str) -> AppResult<Vec<u16>> {
    let mut out = Vec::new();
    for part in spec.split([',', ' ']).map(str::trim).filter(|p| !p.is_empty()) {
        let (a, b) = match part.split_once('-') {
            Some((a, b)) => (a.trim(), b.trim()),
            None => (part, part),
        };
        let a: u16 = a.parse().map_err(|_| AppError::Validation(format!("'{part}' is not a port or range")))?;
        let b: u16 = b.parse().map_err(|_| AppError::Validation(format!("'{part}' is not a port or range")))?;
        if a == 0 || b < a {
            return Err(AppError::Validation(format!("'{part}' is not a valid port range")));
        }
        if (b - a) as usize + out.len() >= MAX_PORTS {
            return Err(AppError::Validation(format!("at most {MAX_PORTS} ports per check")));
        }
        out.extend(a..=b);
    }
    out.sort_unstable();
    out.dedup();
    if out.is_empty() {
        return Err(AppError::Validation("enter at least one port".into()));
    }
    Ok(out)
}

// ------------------------------------------------------- system programs ---

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProcessTool {
    Ping,
    Traceroute,
    Routes,
    Connections,
}

/// Program and arguments for a tool. `host` must already be validated.
pub fn process_command(tool: ProcessTool, host: Option<&str>, count: u32) -> AppResult<(String, Vec<String>)> {
    let need = || host.map(str::to_string).ok_or_else(|| AppError::Validation("a target host is required".into()));
    let win = cfg!(windows);
    let mac = cfg!(target_os = "macos");
    Ok(match tool {
        ProcessTool::Ping => {
            let h = need()?;
            let count = count.clamp(1, 100).to_string();
            if win {
                ("ping".into(), vec!["-n".into(), count, "-w".into(), "2000".into(), h])
            } else {
                ("ping".into(), vec!["-c".into(), count, h])
            }
        }
        ProcessTool::Traceroute => {
            let h = need()?;
            if win {
                ("tracert".into(), vec!["-d".into(), "-h".into(), "30".into(), "-w".into(), "2000".into(), h])
            } else if which::which("traceroute").is_ok() {
                ("traceroute".into(), vec!["-n".into(), "-m".into(), "30".into(), "-w".into(), "2".into(), h])
            } else {
                ("tracepath".into(), vec!["-n".into(), h])
            }
        }
        ProcessTool::Routes => {
            if win {
                ("route".into(), vec!["print".into()])
            } else if !mac && which::which("ip").is_ok() {
                ("ip".into(), vec!["route".into(), "show".into(), "table".into(), "all".into()])
            } else {
                ("netstat".into(), vec!["-rn".into()])
            }
        }
        ProcessTool::Connections => {
            if win {
                ("netstat".into(), vec!["-ano".into(), "-p".into(), "TCP".into()])
            } else if mac {
                ("netstat".into(), vec!["-an".into(), "-p".into(), "tcp".into()])
            } else if which::which("ss").is_ok() {
                ("ss".into(), vec!["-tan".into()])
            } else {
                ("netstat".into(), vec!["-tan".into()])
            }
        }
    })
}

// ------------------------------------------------------------------- DNS ---

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsRecord {
    pub record_type: String,
    pub value: String,
    pub ttl: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsResult {
    pub query: String,
    pub records: Vec<DnsRecord>,
    pub server: String,
    pub elapsed_ms: u128,
}

fn resolver(server: Option<IpAddr>) -> AppResult<(hickory_resolver::TokioResolver, String)> {
    use hickory_resolver::config::{NameServerConfigGroup, ResolverConfig};
    use hickory_resolver::name_server::TokioConnectionProvider;
    use hickory_resolver::Resolver;
    match server {
        Some(ip) => {
            let group = NameServerConfigGroup::from_ips_clear(&[ip], 53, true);
            let cfg = ResolverConfig::from_parts(None, vec![], group);
            Ok((Resolver::builder_with_config(cfg, TokioConnectionProvider::default()).build(), ip.to_string()))
        }
        None => {
            let b = Resolver::builder_tokio()
                .map_err(|e| AppError::Other(format!("cannot read the system DNS configuration: {e}")))?;
            let servers = dns_servers();
            let label =
                if servers.is_empty() { "system".to_string() } else { format!("system ({})", servers.join(", ")) };
            Ok((b.build(), label))
        }
    }
}

fn dedup(mut v: Vec<String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    v.retain(|s| seen.insert(s.clone()));
    v
}

pub async fn dns_lookup(name: &str, record_type: &str, server: Option<IpAddr>) -> AppResult<DnsResult> {
    use hickory_resolver::proto::rr::RecordType;
    let name = target(name)?;
    let rt = match record_type.to_ascii_uppercase().as_str() {
        "A" => RecordType::A,
        "AAAA" => RecordType::AAAA,
        "CNAME" => RecordType::CNAME,
        "MX" => RecordType::MX,
        "TXT" => RecordType::TXT,
        "NS" => RecordType::NS,
        "SOA" => RecordType::SOA,
        "SRV" => RecordType::SRV,
        "CAA" => RecordType::CAA,
        "PTR" => RecordType::PTR,
        other => return Err(AppError::Validation(format!("unsupported record type {other}"))),
    };
    let (r, label) = resolver(server)?;
    let started = Instant::now();
    let lookup = r.lookup(name.as_str(), rt).await.map_err(|e| AppError::Other(format!("DNS lookup failed: {e}")))?;
    let records = lookup
        .record_iter()
        .map(|rec| DnsRecord {
            record_type: rec.record_type().to_string(),
            value: rec.data().to_string(),
            ttl: rec.ttl(),
        })
        .collect();
    Ok(DnsResult { query: format!("{name} {rt}"), records, server: label, elapsed_ms: started.elapsed().as_millis() })
}

pub async fn reverse_dns(ip: &str, server: Option<IpAddr>) -> AppResult<DnsResult> {
    let addr: IpAddr =
        strip_brackets(ip).parse().map_err(|_| AppError::Validation(format!("'{ip}' is not an IP address")))?;
    let (r, label) = resolver(server)?;
    let started = Instant::now();
    let lookup = r.reverse_lookup(addr).await.map_err(|e| AppError::Other(format!("reverse lookup failed: {e}")))?;
    let records = lookup
        .as_lookup()
        .record_iter()
        .map(|rec| DnsRecord { record_type: "PTR".into(), value: rec.data().to_string(), ttl: rec.ttl() })
        .collect();
    Ok(DnsResult { query: format!("{addr} PTR"), records, server: label, elapsed_ms: started.elapsed().as_millis() })
}

/// Name servers from the operating system's configuration.
pub fn dns_servers() -> Vec<String> {
    match hickory_resolver::system_conf::read_system_conf() {
        Ok((cfg, _)) => dedup(cfg.name_servers().iter().map(|n| n.socket_addr.ip().to_string()).collect()),
        Err(_) => vec![],
    }
}

// -------------------------------------------------------------- TCP / UDP ---

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PortState {
    Open,
    Closed,
    Filtered,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortResult {
    pub port: u16,
    pub state: PortState,
    pub elapsed_ms: u128,
    pub address: Option<String>,
}

pub async fn resolve_one(host: &str, port: u16) -> AppResult<SocketAddr> {
    tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| AppError::Other(format!("cannot resolve {host}: {e}")))?
        .next()
        .ok_or_else(|| AppError::Other(format!("{host} has no address")))
}

pub async fn check_port(addr: SocketAddr, timeout: Duration) -> PortResult {
    let started = Instant::now();
    let state = match tokio::time::timeout(timeout, TcpStream::connect(addr)).await {
        Ok(Ok(_)) => PortState::Open,
        Ok(Err(e)) if e.kind() == std::io::ErrorKind::ConnectionRefused => PortState::Closed,
        _ => PortState::Filtered,
    };
    PortResult {
        port: addr.port(),
        state,
        elapsed_ms: started.elapsed().as_millis(),
        address: Some(addr.ip().to_string()),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UdpResult {
    pub address: String,
    pub reply: Option<String>,
    pub reply_bytes: usize,
    pub elapsed_ms: u128,
    pub note: String,
}

/// Sends one datagram and waits for a reply. No reply means "open or
/// filtered" — UDP cannot tell them apart without a protocol-specific probe.
pub async fn udp_probe(host: &str, port: u16, payload: &str, timeout: Duration) -> AppResult<UdpResult> {
    let addr = resolve_one(host, port).await?;
    let bind: SocketAddr = if addr.is_ipv6() { "[::]:0".parse().unwrap() } else { "0.0.0.0:0".parse().unwrap() };
    let sock = UdpSocket::bind(bind).await?;
    sock.connect(addr).await?;
    let started = Instant::now();
    sock.send(payload.as_bytes()).await?;
    let mut buf = vec![0u8; 4096];
    let (reply, n, note) = match tokio::time::timeout(timeout, sock.recv(&mut buf)).await {
        Ok(Ok(n)) => (
            Some(String::from_utf8_lossy(&buf[..n]).chars().take(2000).collect()),
            n,
            "reply received: the port is open".into(),
        ),
        Ok(Err(e)) if e.kind() == std::io::ErrorKind::ConnectionRefused => {
            (None, 0, "ICMP port unreachable: the port is closed".into())
        }
        Ok(Err(e)) => return Err(e.into()),
        Err(_) => (None, 0, "no reply: open (silent service) or filtered".into()),
    };
    Ok(UdpResult { address: addr.to_string(), reply, reply_bytes: n, elapsed_ms: started.elapsed().as_millis(), note })
}

// ----------------------------------------------------------------- WHOIS ---

async fn whois_query(server: &str, query: &str) -> AppResult<String> {
    let mut s = tokio::time::timeout(Duration::from_secs(10), TcpStream::connect((server, 43)))
        .await
        .map_err(|_| AppError::Other(format!("{server}: connection timed out")))??;
    s.write_all(format!("{query}\r\n").as_bytes()).await?;
    let mut out = Vec::new();
    let mut buf = [0u8; 8192];
    loop {
        let n = tokio::time::timeout(Duration::from_secs(15), s.read(&mut buf))
            .await
            .map_err(|_| AppError::Other(format!("{server}: no answer")))??;
        if n == 0 || out.len() > 256 * 1024 {
            break;
        }
        out.extend_from_slice(&buf[..n]);
    }
    Ok(String::from_utf8_lossy(&out).into_owned())
}

/// WHOIS through IANA, following its referral to the registry's server.
pub async fn whois(query: &str) -> AppResult<(String, String)> {
    let q = target(query)?;
    let iana = whois_query("whois.iana.org", &q).await?;
    let refer = iana
        .lines()
        .find_map(|l| l.strip_prefix("refer:").or_else(|| l.strip_prefix("whois:")).map(|s| s.trim().to_string()))
        .filter(|s| validate_host(s).is_ok());
    match refer {
        Some(server) => Ok((server.clone(), whois_query(&server, &q).await?)),
        None => Ok(("whois.iana.org".into(), iana)),
    }
}

// ------------------------------------------------------------ interfaces ---

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Interface {
    pub name: String,
    pub addresses: Vec<String>,
    pub loopback: bool,
}

pub fn interfaces() -> Vec<Interface> {
    let mut out: Vec<Interface> = Vec::new();
    for i in if_addrs::get_if_addrs().unwrap_or_default() {
        let addr = match &i.addr {
            if_addrs::IfAddr::V4(a) => format!("{}/{}", a.ip, u32::from(a.netmask).count_ones()),
            if_addrs::IfAddr::V6(a) => format!("{}/{}", a.ip, u128::from(a.netmask).count_ones()),
        };
        match out.iter_mut().find(|x| x.name == i.name) {
            Some(x) => x.addresses.push(addr),
            None => out.push(Interface { loopback: i.is_loopback(), name: i.name.clone(), addresses: vec![addr] }),
        }
    }
    out.sort_by_key(|i| (i.loopback, i.name.clone()));
    out
}

// ------------------------------------------------------------------ HTTP ---

pub fn validate_url(url: &str) -> AppResult<reqwest::Url> {
    let u = reqwest::Url::parse(url.trim()).map_err(|e| AppError::Validation(format!("invalid URL: {e}")))?;
    if !matches!(u.scheme(), "http" | "https") {
        return Err(AppError::Validation("only http:// and https:// URLs are supported".into()));
    }
    if u.host_str().is_none() {
        return Err(AppError::Validation("the URL has no host".into()));
    }
    Ok(u)
}

/// HTTP client with certificate verification always on.
pub fn http_client(timeout: Duration) -> AppResult<reqwest::Client> {
    crate::network::tls::ensure_provider();
    reqwest::Client::builder()
        .timeout(timeout)
        .redirect(reqwest::redirect::Policy::limited(10))
        .user_agent(concat!("NexTerm/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| AppError::Other(format!("HTTP client: {e}")))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequest {
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
    pub timeout_secs: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponse {
    pub status: u16,
    pub reason: String,
    pub version: String,
    pub url: String,
    pub remote_addr: Option<String>,
    pub headers: Vec<(String, String)>,
    pub body: String,
    pub body_bytes: usize,
    pub truncated: bool,
    pub elapsed_ms: u128,
}

const MAX_BODY: usize = 1024 * 1024;

pub async fn http(req: HttpRequest) -> AppResult<HttpResponse> {
    let url = validate_url(&req.url)?;
    let method = reqwest::Method::from_bytes(req.method.to_ascii_uppercase().as_bytes())
        .map_err(|_| AppError::Validation(format!("invalid method {}", req.method)))?;
    let client = http_client(Duration::from_secs(req.timeout_secs.unwrap_or(30).clamp(1, 300)))?;
    let mut rb = client.request(method, url);
    for (k, v) in &req.headers {
        let name = reqwest::header::HeaderName::from_bytes(k.trim().as_bytes())
            .map_err(|_| AppError::Validation(format!("invalid header name '{k}'")))?;
        let value = reqwest::header::HeaderValue::from_str(v)
            .map_err(|_| AppError::Validation(format!("invalid value for header '{k}'")))?;
        rb = rb.header(name, value);
    }
    if let Some(b) = req.body.filter(|b| !b.is_empty()) {
        rb = rb.body(b);
    }
    let started = Instant::now();
    let resp = rb.send().await.map_err(|e| AppError::Other(format!("request failed: {}", error_chain(&e))))?;
    let status = resp.status();
    let version = format!("{:?}", resp.version());
    let final_url = resp.url().to_string();
    let remote_addr = resp.remote_addr().map(|a| a.to_string());
    let headers = resp
        .headers()
        .iter()
        .map(|(k, v)| (k.to_string(), String::from_utf8_lossy(v.as_bytes()).into_owned()))
        .collect();
    let mut body = Vec::new();
    let mut total = 0usize;
    let mut stream = resp.bytes_stream();
    use futures_util::StreamExt;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| AppError::Other(format!("reading the body failed: {e}")))?;
        total += chunk.len();
        if body.len() < MAX_BODY {
            body.extend_from_slice(&chunk[..chunk.len().min(MAX_BODY - body.len())]);
        }
        if total > 64 * MAX_BODY {
            break;
        }
    }
    Ok(HttpResponse {
        status: status.as_u16(),
        reason: status.canonical_reason().unwrap_or("").to_string(),
        version,
        url: final_url,
        remote_addr,
        headers,
        truncated: total > body.len(),
        body_bytes: total,
        body: String::from_utf8_lossy(&body).into_owned(),
        elapsed_ms: started.elapsed().as_millis(),
    })
}

pub fn error_chain(e: &dyn std::error::Error) -> String {
    let mut s = e.to_string();
    let mut cur = e.source();
    while let Some(c) = cur {
        let m = c.to_string();
        if !s.contains(&m) {
            s.push_str(": ");
            s.push_str(&m);
        }
        cur = c.source();
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn port_specs() {
        assert_eq!(parse_ports("22, 80,443 8000-8002").unwrap(), [22, 80, 443, 8000, 8001, 8002]);
        assert_eq!(parse_ports("80,80").unwrap(), [80]);
        assert!(parse_ports("0").is_err());
        assert!(parse_ports("10-5").is_err());
        assert!(parse_ports("1-65535").is_err(), "range limit");
        assert!(parse_ports("http").is_err());
        assert!(parse_ports(" ").is_err());
    }

    #[test]
    fn commands_never_take_options_as_targets() {
        assert!(target("-c1").is_err());
        assert!(target("a b").is_err());
        assert!(target("host;rm").is_err());
        assert_eq!(target("[::1]").unwrap(), "::1");
        let (prog, args) = process_command(ProcessTool::Ping, Some("example.com"), 500).unwrap();
        assert_eq!(prog, "ping");
        assert_eq!(args.last().unwrap(), "example.com");
        assert!(args.contains(&"100".to_string()), "count is clamped");
        assert!(process_command(ProcessTool::Traceroute, None, 1).is_err());
    }

    #[test]
    fn urls() {
        assert!(validate_url("https://example.com/x").is_ok());
        assert!(validate_url("file:///etc/passwd").is_err());
        assert!(validate_url("ftp://example.com").is_err());
    }

    #[tokio::test]
    async fn local_tcp_and_udp() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let open = l.local_addr().unwrap();
        let r = check_port(open, Duration::from_secs(2)).await;
        assert_eq!(r.state, PortState::Open);
        drop(l);
        // Windows retries SYNs to a refused local port for ~2 s before reporting it.
        let r = check_port(open, Duration::from_secs(6)).await;
        assert_eq!(r.state, PortState::Closed);

        let echo = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let port = echo.local_addr().unwrap().port();
        tokio::spawn(async move {
            let mut b = [0u8; 64];
            let (n, from) = echo.recv_from(&mut b).await.unwrap();
            echo.send_to(&b[..n], from).await.unwrap();
        });
        let u = udp_probe("127.0.0.1", port, "hello", Duration::from_secs(2)).await.unwrap();
        assert_eq!(u.reply.as_deref(), Some("hello"));
    }

    #[tokio::test]
    async fn http_against_local_server() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let mut buf = [0u8; 2048];
            let n = s.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            assert!(req.starts_with("POST /api HTTP/1.1"));
            assert!(req.to_ascii_lowercase().contains("x-test: 1"));
            s.write_all(
                b"HTTP/1.1 201 Created\r\nContent-Type: text/plain\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
            )
            .await
            .unwrap();
        });
        let r = http(HttpRequest {
            method: "post".into(),
            url: format!("http://{addr}/api"),
            headers: vec![("X-Test".into(), "1".into())],
            body: Some("{}".into()),
            timeout_secs: Some(5),
        })
        .await
        .unwrap();
        assert_eq!(r.status, 201);
        assert_eq!(r.body, "ok");
        assert!(r.headers.iter().any(|(k, v)| k == "content-type" && v == "text/plain"));
    }
}
