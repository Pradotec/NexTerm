//! TLS certificate inspection. The handshake records the server's chain and
//! the operating system's trust verdict; no application data is sent.

use std::sync::{Arc, Mutex, Once};
use std::time::{Duration, Instant};

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, SignatureScheme};
use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::error::{AppError, AppResult};

static PROVIDER: Once = Once::new();

/// Installs the process-wide rustls crypto provider (ring) once.
// ring is already part of the dependency tree (Tauri's updater); aws-lc-rs would
// add a C toolchain requirement on Windows. Post-quantum key exchange is not
// needed for diagnostics.
#[allow(deprecated)]
pub(crate) fn ring_provider() -> rustls::crypto::CryptoProvider {
    rustls::crypto::ring::default_provider()
}

pub fn ensure_provider() {
    PROVIDER.call_once(|| {
        let _ = ring_provider().install_default();
    });
}

/// Records the chain and the platform verifier's verdict, and lets the
/// handshake complete so the chain can be shown even when it is not trusted.
#[derive(Debug)]
struct Recorder {
    inner: rustls_platform_verifier::Verifier,
    chain: Mutex<Vec<Vec<u8>>>,
    verdict: Mutex<Option<Result<(), String>>>,
}

impl ServerCertVerifier for Recorder {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let mut chain = vec![end_entity.to_vec()];
        chain.extend(intermediates.iter().map(|c| c.to_vec()));
        *self.chain.lock().unwrap() = chain;
        let v = self.inner.verify_server_cert(end_entity, intermediates, server_name, ocsp, now);
        *self.verdict.lock().unwrap() = Some(v.map(|_| ()).map_err(|e| e.to_string()));
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        m: &[u8],
        c: &CertificateDer<'_>,
        d: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.inner.verify_tls12_signature(m, c, d)
    }
    fn verify_tls13_signature(
        &self,
        m: &[u8],
        c: &CertificateDer<'_>,
        d: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.inner.verify_tls13_signature(m, c, d)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.inner.supported_verify_schemes()
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CertInfo {
    pub subject: String,
    pub issuer: String,
    pub serial: String,
    pub not_before: String,
    pub not_after: String,
    pub days_left: i64,
    pub san: Vec<String>,
    pub signature_algorithm: String,
    pub public_key: String,
    pub sha256: String,
    pub is_ca: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TlsReport {
    pub host: String,
    pub port: u16,
    pub address: String,
    pub trusted: bool,
    pub trust_error: Option<String>,
    pub protocol: String,
    pub cipher_suite: String,
    pub alpn: Option<String>,
    pub chain: Vec<CertInfo>,
    pub elapsed_ms: u128,
}

pub fn describe(der: &[u8]) -> AppResult<CertInfo> {
    use x509_parser::prelude::*;
    let (_, cert) =
        X509Certificate::from_der(der).map_err(|e| AppError::Other(format!("cannot parse certificate: {e}")))?;
    let san = cert
        .subject_alternative_name()
        .ok()
        .flatten()
        .map(|ext| {
            ext.value
                .general_names
                .iter()
                .map(|n| match n {
                    GeneralName::DNSName(d) => d.to_string(),
                    GeneralName::IPAddress(ip) => match ip.len() {
                        4 => std::net::Ipv4Addr::from(<[u8; 4]>::try_from(*ip).unwrap()).to_string(),
                        16 => std::net::Ipv6Addr::from(<[u8; 16]>::try_from(*ip).unwrap()).to_string(),
                        _ => format!("{ip:?}"),
                    },
                    other => other.to_string(),
                })
                .collect()
        })
        .unwrap_or_default();
    let not_after = cert.validity().not_after;
    let days_left = (not_after.timestamp() - chrono::Utc::now().timestamp()) / 86_400;
    let pk = cert.public_key();
    let public_key = match pk.parsed() {
        Ok(x509_parser::public_key::PublicKey::RSA(r)) => format!("RSA {} bits", r.key_size()),
        Ok(x509_parser::public_key::PublicKey::EC(e)) => format!("EC {} bits", e.key_size()),
        _ => pk.algorithm.algorithm.to_id_string(),
    };
    let sig = cert.signature_algorithm.algorithm.clone();
    let signature_algorithm = x509_parser::objects::oid2sn(&sig, x509_parser::objects::oid_registry())
        .map(str::to_string)
        .unwrap_or_else(|_| sig.to_id_string());
    Ok(CertInfo {
        subject: cert.subject().to_string(),
        issuer: cert.issuer().to_string(),
        serial: cert.raw_serial_as_string(),
        not_before: cert.validity().not_before.to_datetime().to_string(),
        not_after: not_after.to_datetime().to_string(),
        days_left,
        san,
        signature_algorithm,
        public_key,
        sha256: Sha256::digest(der).iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(":"),
        is_ca: cert.is_ca(),
    })
}

pub async fn inspect(host: &str, port: u16, sni: Option<&str>) -> AppResult<TlsReport> {
    ensure_provider();
    let host = super::target(host)?;
    let sni = match sni.map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => super::target(s)?,
        None => host.clone(),
    };
    let provider = Arc::new(ring_provider());
    let recorder = Arc::new(Recorder {
        inner: rustls_platform_verifier::Verifier::new(provider.clone()).map_err(|e| AppError::Other(e.to_string()))?,
        chain: Mutex::new(vec![]),
        verdict: Mutex::new(None),
    });
    let mut cfg = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| AppError::Other(e.to_string()))?
        .dangerous()
        .with_custom_certificate_verifier(recorder.clone())
        .with_no_client_auth();
    cfg.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    let connector = tokio_rustls::TlsConnector::from(Arc::new(cfg));
    let server_name = ServerName::try_from(sni.clone())
        .map_err(|_| AppError::Validation(format!("'{sni}' is not a valid TLS server name")))?;

    let started = Instant::now();
    let addr = super::resolve_one(&host, port).await?;
    let tcp = tokio::time::timeout(Duration::from_secs(10), tokio::net::TcpStream::connect(addr))
        .await
        .map_err(|_| AppError::Other(format!("connection to {addr} timed out")))?
        .map_err(|e| AppError::Other(format!("cannot connect to {addr}: {e}")))?;
    let tls = tokio::time::timeout(Duration::from_secs(10), connector.connect(server_name, tcp))
        .await
        .map_err(|_| AppError::Other("TLS handshake timed out".into()))?
        .map_err(|e| AppError::Other(format!("TLS handshake failed: {e}")))?;
    let (_, conn) = tls.get_ref();
    let protocol = conn.protocol_version().map(|v| format!("{v:?}").replace('_', ".")).unwrap_or_default();
    let cipher_suite = conn.negotiated_cipher_suite().map(|c| format!("{:?}", c.suite())).unwrap_or_default();
    let alpn = conn.alpn_protocol().map(|a| String::from_utf8_lossy(a).into_owned());
    let elapsed_ms = started.elapsed().as_millis();
    drop(tls);

    let chain = recorder.chain.lock().unwrap().iter().map(|d| describe(d)).collect::<AppResult<Vec<_>>>()?;
    let verdict = recorder.verdict.lock().unwrap().clone().unwrap_or(Err("no certificate".into()));
    Ok(TlsReport {
        host,
        port,
        address: addr.to_string(),
        trusted: verdict.is_ok(),
        trust_error: verdict.err(),
        protocol,
        cipher_suite,
        alpn,
        chain,
        elapsed_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rustls::pki_types::pem::PemObject;
    use rustls::pki_types::PrivateKeyDer;

    #[tokio::test]
    async fn inspects_an_untrusted_self_signed_certificate() {
        if which::which("openssl").is_err() {
            eprintln!("skipping: openssl not installed");
            return;
        }
        ensure_provider();
        let dir = tempfile::tempdir().unwrap();
        let (cert, key) = (dir.path().join("c.pem"), dir.path().join("k.pem"));
        let st = std::process::Command::new("openssl")
            .args([
                "req",
                "-x509",
                "-newkey",
                "ec",
                "-pkeyopt",
                "ec_paramgen_curve:P-256",
                "-nodes",
                "-days",
                "30",
                "-subj",
                "/CN=nexterm-test",
            ])
            .args(["-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"])
            .arg("-keyout")
            .arg(&key)
            .arg("-out")
            .arg(&cert)
            .output()
            .unwrap();
        assert!(st.status.success(), "{}", String::from_utf8_lossy(&st.stderr));
        let certs = vec![CertificateDer::from_pem_file(&cert).unwrap()];
        let key = PrivateKeyDer::from_pem_file(&key).unwrap();
        let cfg = rustls::ServerConfig::builder_with_provider(Arc::new(ring_provider()))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(certs, key)
            .unwrap();
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(cfg));
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (s, _) = l.accept().await.unwrap();
            let _ = acceptor.accept(s).await;
        });
        let r = inspect("127.0.0.1", port, Some("localhost")).await.unwrap();
        assert!(!r.trusted);
        assert!(r.trust_error.is_some());
        assert_eq!(r.protocol, "TLSv1.3");
        assert_eq!(r.chain.len(), 1);
        let c = &r.chain[0];
        assert!(c.subject.contains("CN=nexterm-test"));
        assert!(c.san.contains(&"localhost".to_string()) && c.san.contains(&"127.0.0.1".to_string()));
        assert!((28..=30).contains(&c.days_left));
        assert_eq!(c.sha256.len(), 32 * 3 - 1);
    }
}
