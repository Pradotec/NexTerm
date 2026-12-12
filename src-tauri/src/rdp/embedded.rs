//! Embedded RDP client (IronRDP): the remote desktop is drawn in a NexTerm
//! tab, like VNC, instead of an external window.
//!
//! Security:
//! * The server certificate is checked before any credential is sent. A
//!   certificate the operating system trusts (e.g. issued by the domain's
//!   CA) is accepted; any other one must be confirmed once by the user, then
//!   is pinned by its SHA-256 fingerprint in NexTerm's known-hosts store,
//!   exactly like an SSH host key. A changed certificate is refused.
//! * Network Level Authentication (CredSSP/NTLM) is used when the server
//!   offers it. Kerberos is not attempted, so no KDC is ever contacted.
//! * The password lives only in the connector configuration during the
//!   handshake and is never logged.
//! * Clipboard redirection is plain text only (no files, no images), capped
//!   at [`MAX_CLIPBOARD`], and only while the viewer has it turned on.

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use ironrdp_cliprdr::backend::{ClipboardMessage, CliprdrBackend};
use ironrdp_cliprdr::pdu::{
    ClipboardFormat, ClipboardFormatId, ClipboardGeneralCapabilityFlags, FileContentsRequest, FileContentsResponse,
    FormatDataRequest, FormatDataResponse, LockDataId, OwnedFormatDataResponse,
};
use ironrdp_cliprdr::{Cliprdr, CliprdrClient};
use ironrdp_connector::{self as connector, ConnectionResult, Credentials, DesktopSize};
use ironrdp_graphics::image_processing::PixelFormat;
use ironrdp_input::{Database, MouseButton, MousePosition, Operation, Scancode, WheelRotations};
use ironrdp_pdu::gcc::{ConnectionType, KeyboardType};
use ironrdp_pdu::rdp::capability_sets::{MajorPlatformType, RailSupportLevel};
use ironrdp_pdu::rdp::client_info::{PerformanceFlags, TimezoneInfo};
use ironrdp_session::image::DecodedImage;
use ironrdp_session::{ActiveStage, ActiveStageBuilder, ActiveStageOutput};
use ironrdp_tokio::{FramedWrite as _, TokioFramed};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, SignatureScheme};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::database::known_hosts::HostKeyStatus;
use crate::database::Db;
use crate::error::{AppError, AppResult};
use crate::models::HostKeyPrompt;
use crate::vnc::rfb::FrameBatch;
use crate::vnc::Stream;

/// Key type recorded in the known-hosts store for RDP certificates.
pub const CERT_KEY_TYPE: &str = "rdp-tls-certificate";
const MAX_DIM: u16 = 8192;
/// Largest clipboard text exchanged with the server, in characters.
pub const MAX_CLIPBOARD: usize = 1 << 20;

fn rdp_err(e: impl std::fmt::Display) -> AppError {
    AppError::RemoteDesktop(e.to_string())
}

pub struct EmbedParams {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    pub domain: Option<String>,
    pub width: u16,
    pub height: u16,
    /// Opens the clipboard channel (text only).
    pub clipboard: bool,
}

impl std::fmt::Debug for EmbedParams {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EmbedParams")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("username", &self.username)
            .field("domain", &self.domain)
            .field("size", &(self.width, self.height))
            .finish_non_exhaustive()
    }
}

/// Input from the viewer. Keys are physical keys (`KeyboardEvent.code`):
/// the server applies its own keyboard layout, as with any RDP client.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum RdpInput {
    /// `buttons`: 1 left, 2 middle, 4 right (same mask as VNC).
    Pointer {
        x: u16,
        y: u16,
        buttons: u8,
    },
    /// Positive = away from the user (scroll up).
    Wheel {
        x: u16,
        y: u16,
        delta: i16,
    },
    Key {
        code: String,
        down: bool,
    },
    /// Text typed through an input method or pasted: sent as Unicode keys.
    Text {
        text: String,
    },
    /// Releases every pressed key and button (focus lost).
    ReleaseAll,
    /// The local clipboard changed: offered to the server as text.
    Clipboard {
        text: String,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum RdpViewEvent {
    Closed {
        reason: Option<String>,
    },
    /// Text copied on the remote desktop.
    Clipboard {
        text: String,
    },
}

enum Msg {
    Input(RdpInput),
    /// Raised by the clipboard backend, processed on the session task.
    Clip(ClipboardMessage),
    RemoteText(String),
    Close,
}

/// Text-only clipboard backend. It runs inside the session task, so it only
/// queues messages; the loop turns them into PDUs or viewer events.
#[derive(Debug)]
struct TextClipboard {
    tx: mpsc::UnboundedSender<Msg>,
    local: Arc<Mutex<Option<String>>>,
}

ironrdp_core::impl_as_any!(TextClipboard);

fn text_formats() -> Vec<ClipboardFormat> {
    vec![ClipboardFormat::new(ClipboardFormatId::CF_UNICODETEXT)]
}

impl CliprdrBackend for TextClipboard {
    fn temporary_directory(&self) -> &str {
        ""
    }
    fn client_capabilities(&self) -> ClipboardGeneralCapabilityFlags {
        ClipboardGeneralCapabilityFlags::empty()
    }
    fn on_ready(&mut self) {}
    fn on_request_format_list(&mut self) {
        let has_text = self.local.lock().map(|l| l.is_some()).unwrap_or(false);
        let formats = if has_text { text_formats() } else { Vec::new() };
        let _ = self.tx.send(Msg::Clip(ClipboardMessage::SendInitiateCopy(formats)));
    }
    fn on_process_negotiated_capabilities(&mut self, _: ClipboardGeneralCapabilityFlags) {}
    fn on_remote_copy(&mut self, formats: &[ClipboardFormat]) {
        if formats.iter().any(|f| f.id() == ClipboardFormatId::CF_UNICODETEXT) {
            let _ = self.tx.send(Msg::Clip(ClipboardMessage::SendInitiatePaste(ClipboardFormatId::CF_UNICODETEXT)));
        }
    }
    fn on_format_data_request(&mut self, request: FormatDataRequest) {
        let text = self.local.lock().ok().and_then(|l| l.clone());
        let response = match text {
            Some(t) if request.format == ClipboardFormatId::CF_UNICODETEXT => {
                OwnedFormatDataResponse::new_unicode_string(&t)
            }
            _ => OwnedFormatDataResponse::new_error(),
        };
        let _ = self.tx.send(Msg::Clip(ClipboardMessage::SendFormatData(response)));
    }
    fn on_format_data_response(&mut self, response: FormatDataResponse<'_>) {
        if response.is_error() {
            return;
        }
        if let Ok(text) = response.to_unicode_string() {
            if text.chars().count() <= MAX_CLIPBOARD {
                let _ = self.tx.send(Msg::RemoteText(text));
            }
        }
    }
    fn on_file_contents_request(&mut self, _: FileContentsRequest) {}
    fn on_file_contents_response(&mut self, _: FileContentsResponse<'_>) {}
    fn on_lock(&mut self, _: LockDataId) {}
    fn on_unlock(&mut self, _: LockDataId) {}
}

/// Turns a backend request into PDUs for the server.
fn clipboard_frame(stage: &mut ActiveStage, msg: ClipboardMessage) -> Option<Vec<u8>> {
    let cliprdr = stage.get_svc_processor_mut::<CliprdrClient>()?;
    let needs_ready = !matches!(msg, ClipboardMessage::SendInitiateCopy(_));
    if needs_ready && !cliprdr.is_ready() {
        return None;
    }
    let messages = match msg {
        ClipboardMessage::SendInitiateCopy(f) => cliprdr.initiate_copy(&f),
        ClipboardMessage::SendFormatData(r) => cliprdr.submit_format_data(r),
        ClipboardMessage::SendInitiatePaste(f) => cliprdr.initiate_paste(f),
        _ => return None,
    };
    match messages {
        Ok(m) => stage.process_svc_processor_messages(m).ok().filter(|f| !f.is_empty()),
        Err(e) => {
            tracing::debug!("RDP clipboard message dropped: {e}");
            None
        }
    }
}

pub struct RdpEmbedded {
    tx: mpsc::UnboundedSender<Msg>,
    task: Mutex<Option<JoinHandle<()>>>,
    _keepalive: Option<Box<dyn std::any::Any + Send + Sync>>,
}

impl Drop for RdpEmbedded {
    fn drop(&mut self) {
        // Ask for a graceful logoff-free disconnect; the task stops by itself.
        if self.tx.send(Msg::Close).is_err() {
            if let Some(t) = self.task.lock().unwrap().take() {
                t.abort();
            }
        }
    }
}

impl RdpEmbedded {
    pub fn send(&self, input: RdpInput) -> AppResult<()> {
        self.tx.send(Msg::Input(input)).map_err(|_| AppError::RemoteDesktop("the RDP connection is closed".into()))
    }
}

/// Embedded RDP connections by id.
#[derive(Default, Clone)]
pub struct RdpViewManager {
    inner: Arc<Mutex<std::collections::HashMap<String, Arc<RdpEmbedded>>>>,
}

impl RdpViewManager {
    pub fn insert(&self, id: String, c: RdpEmbedded) {
        self.inner.lock().unwrap().insert(id, Arc::new(c));
    }
    pub fn get(&self, id: &str) -> AppResult<Arc<RdpEmbedded>> {
        self.inner.lock().unwrap().get(id).cloned().ok_or_else(|| AppError::NotFound(format!("RDP connection {id}")))
    }
    pub fn remove(&self, id: &str) -> bool {
        self.inner.lock().unwrap().remove(id).is_some()
    }
    pub fn close_all(&self) {
        self.inner.lock().unwrap().clear();
    }
}

// ------------------------------------------------------------ certificate ---

/// Lets the handshake finish whatever the certificate, and records it and
/// the platform's verdict; the pinning decision is taken right after,
/// before any credential is sent.
#[derive(Debug)]
struct Recorder {
    inner: rustls_platform_verifier::Verifier,
    cert: Mutex<Option<Vec<u8>>>,
    os_trusted: Mutex<bool>,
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
        *self.cert.lock().unwrap() = Some(end_entity.to_vec());
        *self.os_trusted.lock().unwrap() =
            self.inner.verify_server_cert(end_entity, intermediates, server_name, ocsp, now).is_ok();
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

/// The prompt shown for an RDP certificate: SHA-256 of the DER certificate.
pub fn cert_prompt(host: &str, port: u16, der: &[u8]) -> HostKeyPrompt {
    let digest = Sha256::digest(der);
    HostKeyPrompt {
        host: host.to_lowercase(),
        port,
        key_type: CERT_KEY_TYPE.into(),
        fingerprint: format!("SHA256:{}", base64::engine::general_purpose::STANDARD_NO_PAD.encode(digest)),
        public_key: format!("{CERT_KEY_TYPE} {}", digest.iter().map(|b| format!("{b:02x}")).collect::<String>()),
    }
}

/// Accepts OS-trusted certificates; otherwise requires a pinned one.
pub async fn check_cert(db: &Db, host: &str, port: u16, der: &[u8], os_trusted: bool) -> AppResult<()> {
    let prompt = cert_prompt(host, port, der);
    match db.check_host_key(&prompt.host, prompt.port, &prompt.key_type, &prompt.public_key).await? {
        HostKeyStatus::Trusted => Ok(()),
        HostKeyStatus::Unknown if os_trusted => Ok(()),
        HostKeyStatus::Unknown => Err(AppError::HostKeyUnknown(prompt)),
        HostKeyStatus::Mismatch => Err(AppError::HostKeyMismatch(format!(
            "{}:{} (RDP certificate changed, now {})",
            prompt.host, prompt.port, prompt.fingerprint
        ))),
    }
}

fn subject_public_key(der: &[u8]) -> AppResult<Vec<u8>> {
    use x509_cert::der::Decode as _;
    let cert =
        x509_cert::Certificate::from_der(der).map_err(|e| rdp_err(format!("invalid server certificate: {e}")))?;
    cert.tbs_certificate
        .subject_public_key_info
        .subject_public_key
        .as_bytes()
        .map(<[u8]>::to_vec)
        .ok_or_else(|| rdp_err("invalid server certificate public key"))
}

/// NTLM needs no network access; Kerberos is not offered.
struct NoNetwork;

impl ironrdp_tokio::NetworkClient for NoNetwork {
    async fn send(
        &mut self,
        _request: &ironrdp_connector::sspi::generator::NetworkRequest,
    ) -> connector::ConnectorResult<Vec<u8>> {
        Err(connector::general_err!("Kerberos is not supported by NexTerm's RDP client; NTLM is used"))
    }
}

fn config(p: &EmbedParams) -> connector::Config {
    #[allow(deprecated)]
    connector::Config {
        credentials: Credentials::UsernamePassword { username: p.username.clone(), password: p.password.clone() },
        domain: p.domain.clone(),
        enable_tls: true,
        enable_credssp: true,
        enable_standard_rdp_security: false,
        keyboard_type: KeyboardType::IBM_ENHANCED,
        keyboard_subtype: 0,
        // 0: the server's default layout. Keys are sent as physical scancodes.
        keyboard_layout: 0,
        keyboard_functional_keys_count: 12,
        connection_type: ConnectionType::Lan,
        ime_file_name: String::new(),
        dig_product_id: String::new(),
        desktop_size: DesktopSize { width: p.width, height: p.height },
        monitor_layout: None,
        bitmap: None,
        client_build: 0,
        client_name: "NexTerm".to_owned(),
        client_dir: "C:\\Windows\\System32\\mstscax.dll".to_owned(),
        platform: if cfg!(windows) {
            MajorPlatformType::WINDOWS
        } else if cfg!(target_os = "macos") {
            MajorPlatformType::MACINTOSH
        } else {
            MajorPlatformType::UNIX
        },
        enable_server_pointer: false,
        request_data: None,
        // Credentials are in the client info: log on without the server's dialog.
        autologon: true,
        enable_audio_playback: false,
        enable_audio_capture: false,
        audio_playback_mode: None,
        compression_type: None,
        pointer_software_rendering: true,
        multitransport_flags: None,
        support_dyn_vc_gfx_protocol: false,
        rdp_version: ironrdp_pdu::gcc::RdpVersion::V5_PLUS,
        performance_flags: PerformanceFlags::default(),
        desktop_scale_factor: 0,
        desktop_physical_size: None,
        desktop_orientation: None,
        device_scale_factor: None,
        monitor_extended_layout: None,
        relative_mouse_input: false,
        hardware_id: None,
        license_cache: None,
        timezone_info: TimezoneInfo::default(),
        alternate_shell: String::new(),
        work_dir: String::new(),
        remote_application_mode: false,
        rail_support_level: RailSupportLevel::empty(),
    }
}

/// IronRDP wants `Sync` streams. The wrapped stream is only ever reached
/// through `&mut` (poll methods), so sharing `&SyncStream` across threads
/// exposes nothing: the same reasoning as the `sync_wrapper` crate.
pub struct SyncStream(Box<dyn Stream>);
// SAFETY: no method takes `&self`; every access goes through `Pin<&mut Self>`.
unsafe impl Sync for SyncStream {}

impl tokio::io::AsyncRead for SyncStream {
    fn poll_read(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut *self.0).poll_read(cx, buf)
    }
}

impl tokio::io::AsyncWrite for SyncStream {
    fn poll_write(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        std::pin::Pin::new(&mut *self.0).poll_write(cx, buf)
    }
    fn poll_flush(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut *self.0).poll_flush(cx)
    }
    fn poll_shutdown(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut *self.0).poll_shutdown(cx)
    }
}

type Upgraded = TokioFramed<tokio_rustls::client::TlsStream<SyncStream>>;

/// X.224 negotiation, TLS, certificate check, then CredSSP and the
/// connection sequence.
async fn handshake(
    db: &Db,
    stream: Box<dyn Stream>,
    client_addr: SocketAddr,
    p: &EmbedParams,
    clipboard: Option<TextClipboard>,
) -> AppResult<(ConnectionResult, Upgraded)> {
    crate::network::tls::ensure_provider();
    let mut framed = TokioFramed::new(SyncStream(stream));
    let mut conn = connector::ClientConnector::new(config(p), client_addr);
    if let Some(backend) = clipboard {
        conn.attach_static_channel(Cliprdr::new(Box::new(backend)));
    }
    let should_upgrade = ironrdp_tokio::connect_begin(&mut framed, &mut conn).await.map_err(rdp_err)?;
    let raw = framed.into_inner_no_leftover();

    let recorder = Arc::new(Recorder {
        inner: rustls_platform_verifier::Verifier::new(Arc::new(crate::network::tls::ring_provider()))
            .map_err(rdp_err)?,
        cert: Mutex::new(None),
        os_trusted: Mutex::new(false),
    });
    let mut tls = rustls::ClientConfig::builder()
        .dangerous()
        .with_custom_certificate_verifier(recorder.clone())
        .with_no_client_auth();
    // CredSSP does not support TLS session resumption.
    tls.resumption = rustls::client::Resumption::disabled();
    let name = ServerName::try_from(p.host.trim_start_matches('[').trim_end_matches(']').to_string())
        .map_err(|e| rdp_err(format!("invalid host name: {e}")))?;
    let tls_stream = tokio_rustls::TlsConnector::from(Arc::new(tls))
        .connect(name, raw)
        .await
        .map_err(|e| rdp_err(format!("TLS handshake failed: {e}")))?;
    let der = recorder.cert.lock().unwrap().clone().ok_or_else(|| rdp_err("the server sent no certificate"))?;
    let os_trusted = *recorder.os_trusted.lock().unwrap();
    // Before any credential leaves this computer.
    check_cert(db, &p.host, p.port, &der, os_trusted).await?;
    let server_public_key = subject_public_key(&der)?;

    let upgraded = ironrdp_tokio::mark_as_upgraded(should_upgrade, &mut conn);
    let mut framed = TokioFramed::new(tls_stream);
    let outcome = ironrdp_tokio::connect_finalize(
        upgraded,
        conn,
        &mut framed,
        &mut NoNetwork,
        p.host.clone().into(),
        server_public_key,
        None,
    )
    .await
    .map_err(|e| rdp_err(explain(&e.to_string())))?;
    let result = outcome.into_connected().map_err(rdp_err)?;
    Ok((result, framed))
}

/// Turns connector errors into something a user can act on.
fn explain(e: &str) -> String {
    let l = e.to_lowercase();
    if l.contains("standard_rdp_security") {
        format!(
            "the server only offers legacy RDP security, which is not encrypted with TLS and cannot be verified. \
             Enable TLS or NLA on the server, or use the external client ({e})"
        )
    } else if l.contains("logon") || l.contains("authentication") || l.contains("credssp") || l.contains("ntlm") {
        format!("the server rejected the user name or password ({e})")
    } else {
        e.to_string()
    }
}

impl RdpEmbedded {
    /// Connects and starts streaming. Frames use the VNC viewer's format, so
    /// the same canvas code draws both.
    pub async fn start(
        db: &Db,
        stream: Box<dyn Stream>,
        client_addr: SocketAddr,
        params: EmbedParams,
        mut on_frame: impl FnMut(Vec<u8>) + Send + 'static,
        mut on_event: impl FnMut(RdpViewEvent) + Send + 'static,
        keepalive: Option<Box<dyn std::any::Any + Send + Sync>>,
    ) -> AppResult<(DesktopSize, Self)> {
        let (tx, mut rx) = mpsc::unbounded_channel::<Msg>();
        let local_clip = Arc::new(Mutex::new(None::<String>));
        let backend = params.clipboard.then(|| TextClipboard { tx: tx.clone(), local: local_clip.clone() });
        let (result, mut framed) = handshake(db, stream, client_addr, &params, backend).await?;
        drop(params);
        let size = result.desktop_size;
        if size.width == 0 || size.height == 0 || size.width > MAX_DIM || size.height > MAX_DIM {
            return Err(rdp_err(format!("unsupported desktop size {}×{}", size.width, size.height)));
        }
        let task = tokio::spawn(async move {
            let factory = result.activation_factory.clone();
            let mut stage = ActiveStageBuilder {
                static_channels: result.static_channels,
                user_channel_id: result.user_channel_id,
                io_channel_id: result.io_channel_id,
                message_channel_id: result.message_channel_id,
                share_id: result.share_id,
                compression_type: result.compression_type,
                enable_server_pointer: result.enable_server_pointer,
                pointer_software_rendering: result.pointer_software_rendering,
            }
            .build();
            let mut image = DecodedImage::new(PixelFormat::RgbA32, size.width, size.height);
            let mut input = Database::new();
            let mut buttons = 0u8;
            let reason: Option<String> = loop {
                tokio::select! {
                    pdu = framed.read_pdu() => {
                        let (action, payload) = match pdu {
                            Ok(v) => v,
                            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => break None,
                            Err(e) => break Some(e.to_string()),
                        };
                        let outputs = match stage.process(&mut image, action, &payload, None) {
                            Ok(o) => o,
                            Err(e) => break Some(e.to_string()),
                        };
                        let mut batch = FrameBatch::default();
                        let mut stop = None;
                        for out in outputs {
                            match out {
                                ActiveStageOutput::ResponseFrame(f) => {
                                    if let Err(e) = framed.write_all(&f).await {
                                        stop = Some(Some(e.to_string()));
                                        break;
                                    }
                                }
                                ActiveStageOutput::GraphicsUpdate(r) => push_rect(&mut batch, &image, r.left, r.top, r.right, r.bottom),
                                ActiveStageOutput::Terminate(reason) => {
                                    stop = Some(match reason {
                                        ironrdp_session::GracefulDisconnectReason::UserInitiated => None,
                                        other => Some(format!("the server ended the session ({other})")),
                                    });
                                    break;
                                }
                                ActiveStageOutput::DeactivateAll => {
                                    match reactivate(&mut framed, &factory, &mut stage).await {
                                        Ok(new_size) => {
                                            image = DecodedImage::new(PixelFormat::RgbA32, new_size.width, new_size.height);
                                            batch.resize(new_size.width, new_size.height);
                                        }
                                        Err(e) => {
                                            stop = Some(Some(e));
                                            break;
                                        }
                                    }
                                }
                                _ => {}
                            }
                        }
                        if !batch.is_empty() {
                            on_frame(batch.finish());
                        }
                        if let Some(r) = stop {
                            break r;
                        }
                    }
                    msg = rx.recv() => match msg {
                        Some(Msg::Input(RdpInput::Clipboard { text })) => {
                            if let Ok(mut l) = local_clip.lock() {
                                *l = Some(text);
                            }
                            if let Some(f) = clipboard_frame(&mut stage, ClipboardMessage::SendInitiateCopy(text_formats())) {
                                if framed.write_all(&f).await.is_err() {
                                    break Some("the connection was lost".into());
                                }
                            }
                        }
                        Some(Msg::Clip(m)) => {
                            if let Some(f) = clipboard_frame(&mut stage, m) {
                                if framed.write_all(&f).await.is_err() {
                                    break Some("the connection was lost".into());
                                }
                            }
                        }
                        Some(Msg::RemoteText(text)) => on_event(RdpViewEvent::Clipboard { text }),
                        Some(Msg::Input(i)) => {
                            let ops = operations(i, &mut buttons, &mut input);
                            let events = input.apply(ops);
                            if events.is_empty() {
                                continue;
                            }
                            match stage.process_fastpath_input(&mut image, &events) {
                                Ok(outs) => {
                                    for out in outs {
                                        if let ActiveStageOutput::ResponseFrame(f) = out {
                                            if framed.write_all(&f).await.is_err() {
                                                break;
                                            }
                                        }
                                    }
                                }
                                Err(e) => tracing::debug!("RDP input dropped: {e}"),
                            }
                        }
                        Some(Msg::Close) | None => {
                            if let Ok(outs) = stage.graceful_shutdown() {
                                for out in outs {
                                    if let ActiveStageOutput::ResponseFrame(f) = out {
                                        let _ = framed.write_all(&f).await;
                                    }
                                }
                            }
                            break None;
                        }
                    }
                }
            };
            on_event(RdpViewEvent::Closed { reason });
        });
        Ok((size, Self { tx, task: Mutex::new(Some(task)), _keepalive: keepalive }))
    }
}

/// Deactivation-Reactivation Sequence (the server changed the desktop, e.g.
/// once the user's session has started).
async fn reactivate(
    framed: &mut Upgraded,
    factory: &connector::connection_activation::ConnectionActivationFactory,
    stage: &mut ActiveStage,
) -> Result<DesktopSize, String> {
    use connector::connection_activation::ConnectionActivationState;
    let mut seq = factory.create();
    let mut buf = ironrdp_pdu::WriteBuf::new();
    loop {
        let written =
            ironrdp_tokio::single_sequence_step_read(framed, &mut seq, &mut buf).await.map_err(|e| e.to_string())?;
        if written.size().is_some() {
            framed.write_all(buf.filled()).await.map_err(|e| e.to_string())?;
        }
        match seq.connection_activation_state() {
            ConnectionActivationState::Finalized {
                desktop_size,
                share_id,
                enable_server_pointer,
                pointer_software_rendering,
                static_channel_chunk_size,
                ..
            } => {
                if desktop_size.width == 0
                    || desktop_size.height == 0
                    || desktop_size.width > MAX_DIM
                    || desktop_size.height > MAX_DIM
                {
                    return Err(format!("unsupported desktop size {}×{}", desktop_size.width, desktop_size.height));
                }
                if !stage.reactivate(
                    seq.io_channel_id(),
                    seq.user_channel_id(),
                    share_id,
                    enable_server_pointer,
                    pointer_software_rendering,
                    static_channel_chunk_size,
                ) {
                    return Err("invalid channel configuration after reactivation".into());
                }
                return Ok(desktop_size);
            }
            ConnectionActivationState::Redirected { .. } => {
                return Err("the server redirected the session, which is not supported".into())
            }
            _ => {}
        }
    }
}

/// Copies an inclusive rectangle of the decoded image into the batch (opaque RGBA).
fn push_rect(batch: &mut FrameBatch, image: &DecodedImage, left: u16, top: u16, right: u16, bottom: u16) {
    let (iw, ih) = (image.width(), image.height());
    if left >= iw || top >= ih {
        return;
    }
    let (right, bottom) = (right.min(iw - 1), bottom.min(ih - 1));
    if right < left || bottom < top {
        return;
    }
    let (w, h) = (right - left + 1, bottom - top + 1);
    let stride = usize::from(iw) * 4;
    let data = image.data();
    let mut rgba = Vec::with_capacity(usize::from(w) * usize::from(h) * 4);
    for y in top..=bottom {
        let start = usize::from(y) * stride + usize::from(left) * 4;
        rgba.extend_from_slice(&data[start..start + usize::from(w) * 4]);
    }
    for px in rgba.chunks_exact_mut(4) {
        px[3] = 255;
    }
    batch.pixels(left, top, w, h, &rgba);
}

fn operations(input: RdpInput, buttons: &mut u8, db: &mut Database) -> Vec<Operation> {
    match input {
        RdpInput::Pointer { x, y, buttons: mask } => {
            let mut ops = vec![Operation::MouseMove(MousePosition { x, y })];
            for (bit, b) in [(1u8, MouseButton::Left), (2, MouseButton::Middle), (4, MouseButton::Right)] {
                match (*buttons & bit != 0, mask & bit != 0) {
                    (false, true) => ops.push(Operation::MouseButtonPressed(b)),
                    (true, false) => ops.push(Operation::MouseButtonReleased(b)),
                    _ => {}
                }
            }
            *buttons = mask & 7;
            ops
        }
        RdpInput::Wheel { x, y, delta } => vec![
            Operation::MouseMove(MousePosition { x, y }),
            Operation::WheelRotations(WheelRotations { is_vertical: true, rotation_units: delta.signum() * 120 }),
        ],
        RdpInput::Key { code, down } => match scancode(&code) {
            Some(sc) => vec![if down { Operation::KeyPressed(sc) } else { Operation::KeyReleased(sc) }],
            None => vec![],
        },
        RdpInput::Text { text } => text
            .chars()
            .take(4096)
            .flat_map(|c| [Operation::UnicodeKeyPressed(c), Operation::UnicodeKeyReleased(c)])
            .collect(),
        RdpInput::Clipboard { .. } => Vec::new(),
        RdpInput::ReleaseAll => {
            *buttons = 0;
            let mut ops = Vec::new();
            for b in [MouseButton::Left, MouseButton::Middle, MouseButton::Right] {
                if db.is_mouse_button_pressed(b) {
                    ops.push(Operation::MouseButtonReleased(b));
                }
            }
            for idx in 0..512usize {
                let sc = if idx >= 256 {
                    Scancode::from_u8(true, (idx - 256) as u8)
                } else {
                    Scancode::from_u8(false, idx as u8)
                };
                if db.is_key_pressed(sc) {
                    ops.push(Operation::KeyReleased(sc));
                }
            }
            ops
        }
    }
}

/// `KeyboardEvent.code` → PC/AT set-1 scancode (physical key position).
pub fn scancode(code: &str) -> Option<Scancode> {
    let plain = |c: u8| Some(Scancode::from_u8(false, c));
    let ext = |c: u8| Some(Scancode::from_u8(true, c));
    if let Some(l) = code.strip_prefix("Key") {
        const ROWS: &str = "QWERTYUIOP\0\0\0\0ASDFGHJKL\0\0\0\0\0ZXCVBNM";
        let ch = l.chars().next()?;
        if l.len() != 1 || !ch.is_ascii_uppercase() {
            return None;
        }
        let i = ROWS.find(ch)? as u8;
        return plain(0x10 + i);
    }
    if let Some(d) = code.strip_prefix("Digit") {
        let n: u8 = d.parse().ok().filter(|n| *n <= 9)?;
        return plain(if n == 0 { 0x0B } else { 0x01 + n });
    }
    if let Some(f) = code.strip_prefix('F') {
        if let Ok(n) = f.parse::<u8>() {
            return match n {
                1..=10 => plain(0x3A + n),
                11 => plain(0x57),
                12 => plain(0x58),
                _ => None,
            };
        }
    }
    match code {
        "Escape" => plain(0x01),
        "Minus" => plain(0x0C),
        "Equal" => plain(0x0D),
        "Backspace" => plain(0x0E),
        "Tab" => plain(0x0F),
        "BracketLeft" => plain(0x1A),
        "BracketRight" => plain(0x1B),
        "Enter" => plain(0x1C),
        "ControlLeft" => plain(0x1D),
        "Semicolon" => plain(0x27),
        "Quote" => plain(0x28),
        "Backquote" => plain(0x29),
        "ShiftLeft" => plain(0x2A),
        "Backslash" => plain(0x2B),
        "Comma" => plain(0x33),
        "Period" => plain(0x34),
        "Slash" => plain(0x35),
        "ShiftRight" => plain(0x36),
        "NumpadMultiply" => plain(0x37),
        "AltLeft" => plain(0x38),
        "Space" => plain(0x39),
        "CapsLock" => plain(0x3A),
        "NumLock" => plain(0x45),
        "ScrollLock" => plain(0x46),
        "Numpad7" => plain(0x47),
        "Numpad8" => plain(0x48),
        "Numpad9" => plain(0x49),
        "NumpadSubtract" => plain(0x4A),
        "Numpad4" => plain(0x4B),
        "Numpad5" => plain(0x4C),
        "Numpad6" => plain(0x4D),
        "NumpadAdd" => plain(0x4E),
        "Numpad1" => plain(0x4F),
        "Numpad2" => plain(0x50),
        "Numpad3" => plain(0x51),
        "Numpad0" => plain(0x52),
        "NumpadDecimal" => plain(0x53),
        "IntlBackslash" => plain(0x56),
        "NumpadEnter" => ext(0x1C),
        "ControlRight" => ext(0x1D),
        "NumpadDivide" => ext(0x35),
        "PrintScreen" => ext(0x37),
        "AltRight" => ext(0x38),
        "Home" => ext(0x47),
        "ArrowUp" => ext(0x48),
        "PageUp" => ext(0x49),
        "ArrowLeft" => ext(0x4B),
        "ArrowRight" => ext(0x4D),
        "End" => ext(0x4F),
        "ArrowDown" => ext(0x50),
        "PageDown" => ext(0x51),
        "Insert" => ext(0x52),
        "Delete" => ext(0x53),
        "MetaLeft" => ext(0x5B),
        "MetaRight" => ext(0x5C),
        "ContextMenu" => ext(0x5D),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_security_is_explained() {
        let m =
            explain("[Initiation] reason: client advertised SSL | HYBRID, but server selected STANDARD_RDP_SECURITY");
        assert!(m.contains("legacy RDP security"));
    }

    #[test]
    fn maps_physical_keys() {
        assert_eq!(scancode("KeyQ").unwrap().as_u16(), 0x10);
        assert_eq!(scancode("KeyP").unwrap().as_u16(), 0x19);
        assert_eq!(scancode("KeyA").unwrap().as_u16(), 0x1E);
        assert_eq!(scancode("KeyL").unwrap().as_u16(), 0x26);
        assert_eq!(scancode("KeyZ").unwrap().as_u16(), 0x2C);
        assert_eq!(scancode("KeyM").unwrap().as_u16(), 0x32);
        assert_eq!(scancode("Digit1").unwrap().as_u16(), 0x02);
        assert_eq!(scancode("Digit0").unwrap().as_u16(), 0x0B);
        assert_eq!(scancode("F1").unwrap().as_u16(), 0x3B);
        assert_eq!(scancode("F10").unwrap().as_u16(), 0x44);
        assert_eq!(scancode("F12").unwrap().as_u16(), 0x58);
        assert_eq!(scancode("ArrowUp").unwrap().as_u16(), 0xE048);
        assert_eq!(scancode("Delete").unwrap().as_u16(), 0xE053);
        assert!(scancode("KeyAA").is_none());
        assert!(scancode("Fn").is_none());
        assert!(scancode("Unidentified").is_none());
    }

    #[test]
    fn pointer_masks_become_press_and_release() {
        let mut db = Database::new();
        let mut b = 0;
        let ops = operations(RdpInput::Pointer { x: 5, y: 6, buttons: 1 }, &mut b, &mut db);
        assert!(matches!(ops[1], Operation::MouseButtonPressed(MouseButton::Left)));
        let ops = operations(RdpInput::Pointer { x: 5, y: 6, buttons: 4 }, &mut b, &mut db);
        assert!(matches!(ops[1], Operation::MouseButtonReleased(MouseButton::Left)));
        assert!(matches!(ops[2], Operation::MouseButtonPressed(MouseButton::Right)));
    }

    #[test]
    fn certificate_prompt_is_stable() {
        let p = cert_prompt("Srv.Example", 3389, b"cert");
        assert_eq!(p.host, "srv.example");
        assert_eq!(p.key_type, CERT_KEY_TYPE);
        assert!(p.fingerprint.starts_with("SHA256:"));
        assert_eq!(p, cert_prompt("srv.example", 3389, b"cert"));
        assert_ne!(p.public_key, cert_prompt("srv.example", 3389, b"other").public_key);
    }
}
