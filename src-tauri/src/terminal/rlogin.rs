//! Rlogin client (BSD rlogin, RFC 1282).
//!
//! Rlogin is a thin, almost transparent protocol: the client opens a TCP
//! connection and sends a one-shot startup record, the server replies with a
//! single acknowledgement byte, and from then on it is a raw byte stream in
//! both directions. Unlike Telnet there is no in-band option negotiation and no
//! escaping of user input.
//!
//! Limitations, all deliberate:
//!
//! * **Privileged source port.** Traditional rlogin servers expect the client
//!   to connect from a privileged local port (512–1023), which requires
//!   elevated privileges to bind. This client connects from an ordinary
//!   ephemeral port, so strict servers that enforce the privileged-port rule
//!   will refuse the connection.
//! * **No local user.** There is no reliable notion of the local Unix user in a
//!   desktop GUI, so the session username is used for *both* the local-user and
//!   remote-user fields of the startup record.
//! * **No out-of-band / flow-control handling.** Rlogin uses TCP urgent data
//!   (OOB) for a few control messages (flush output, window-size requests, raw
//!   mode). Portable OOB handling is awkward and most servers work without it,
//!   so it is ignored here. The window-change control message is still sent
//!   in-band, which servers accept.
//!
//! The protocol is unencrypted, exactly like Telnet; the UI warns before
//! connecting without an SSH bastion.

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;

use super::{ConnectionStatus, OutputSink, TermInput, TerminalEvent, Utf8Decoder};

/// Terminal speed advertised in the startup record. Cosmetic: servers echo it
/// back as the `ispeed`/`ospeed` of the pseudo-terminal but it has no effect on
/// a TCP stream.
const DEFAULT_SPEED: u32 = 38400;

/// Window-change control message magic: `0xFF 0xFF 's' 's'`.
const WINDOW_MAGIC: [u8; 4] = [0xFF, 0xFF, b's', b's'];

/// Builds the rlogin startup record the client sends immediately after
/// connecting: a leading NUL byte, then three NUL-terminated strings —
/// `localuser`, `remoteuser` and `terminaltype/speed`.
pub fn startup_record(local_user: &str, remote_user: &str, term: &str, speed: u32) -> Vec<u8> {
    let mut m = Vec::with_capacity(local_user.len() + remote_user.len() + term.len() + 16);
    m.push(0);
    m.extend_from_slice(local_user.as_bytes());
    m.push(0);
    m.extend_from_slice(remote_user.as_bytes());
    m.push(0);
    m.extend_from_slice(term.as_bytes());
    m.push(b'/');
    m.extend_from_slice(speed.to_string().as_bytes());
    m.push(0);
    m
}

/// Builds the rlogin window-change control message: the magic bytes
/// `0xFF 0xFF 's' 's'` followed by `rows`, `cols`, `xpixels` and `ypixels`, each
/// a big-endian `u16`. Pixel sizes are always reported as zero.
pub fn window_change(cols: u16, rows: u16) -> Vec<u8> {
    let mut m = Vec::with_capacity(12);
    m.extend_from_slice(&WINDOW_MAGIC);
    m.extend_from_slice(&rows.to_be_bytes());
    m.extend_from_slice(&cols.to_be_bytes());
    m.extend_from_slice(&0u16.to_be_bytes()); // xpixels
    m.extend_from_slice(&0u16.to_be_bytes()); // ypixels
    m
}

/// The result of advancing the handshake with a chunk of bytes from the server.
#[derive(Debug, PartialEq, Eq)]
pub enum HandshakeStep {
    /// Not enough bytes yet: the acknowledgement is still awaited, or an error
    /// line has started but is not terminated.
    NeedMore,
    /// Login accepted. The payload holds any bytes that followed the `0x00`
    /// acknowledgement and should be treated as terminal data.
    Connected(Vec<u8>),
    /// Login refused, with the server's (lossy-UTF-8, trimmed) message.
    Refused(String),
}

/// Small state machine for the short rlogin handshake. After the server's
/// acknowledgement it is no longer used: the stream is passed straight through.
#[derive(Default)]
pub struct Handshake {
    /// `Some` once a `0x01` error marker has been seen; collects the error line.
    err: Option<Vec<u8>>,
}

impl Handshake {
    pub fn new() -> Self {
        Self::default()
    }

    /// Feeds server bytes received during the handshake phase.
    pub fn feed(&mut self, bytes: &[u8]) -> HandshakeStep {
        let mut iter = bytes.iter().copied();
        if self.err.is_none() {
            match iter.next() {
                None => return HandshakeStep::NeedMore,
                // Success acknowledgement: everything after it is terminal data.
                Some(0x00) => return HandshakeStep::Connected(iter.collect()),
                // Error marker: the rest, up to a newline, is the message.
                Some(0x01) => self.err = Some(Vec::new()),
                // Some servers omit the ack and start streaming straight away;
                // treat the whole chunk as terminal data.
                Some(other) => {
                    let mut data = vec![other];
                    data.extend(iter);
                    return HandshakeStep::Connected(data);
                }
            }
        }
        let buf = self.err.as_mut().expect("err buffer present once 0x01 seen");
        for b in iter {
            if b == b'\n' {
                return HandshakeStep::Refused(String::from_utf8_lossy(buf).trim().to_string());
            }
            buf.push(b);
        }
        HandshakeStep::NeedMore
    }
}

/// Runs an rlogin session over `stream` until either side closes it. The session
/// username is used for both the local-user and remote-user fields (see the
/// module docs).
pub fn start<S: AsyncRead + AsyncWrite + Send + 'static>(
    stream: S,
    local_user: String,
    remote_user: String,
    term: String,
    cols: u16,
    rows: u16,
    sink: OutputSink,
) -> mpsc::UnboundedSender<TermInput> {
    let (tx, mut rx) = mpsc::unbounded_channel::<TermInput>();
    let (mut rd, mut wr) = tokio::io::split(stream);
    // Control bytes the reader asks the writer to send (the initial window size).
    let (reply_tx, mut reply_rx) = mpsc::unbounded_channel::<Vec<u8>>();

    tokio::spawn(async move {
        // The startup record goes out before anything else.
        if wr.write_all(&startup_record(&local_user, &remote_user, &term, DEFAULT_SPEED)).await.is_err() {
            return;
        }
        loop {
            let bytes = tokio::select! {
                r = reply_rx.recv() => match r { Some(b) => b, None => break },
                m = rx.recv() => match m {
                    // User input is sent through unchanged (no escaping).
                    Some(TermInput::Data(d)) => d,
                    Some(TermInput::Resize { cols, rows }) => window_change(cols, rows),
                    Some(TermInput::Close) | None => break,
                },
            };
            if wr.write_all(&bytes).await.is_err() {
                break;
            }
        }
        let _ = wr.shutdown().await;
    });

    tokio::spawn(async move {
        let mut buf = vec![0u8; 16 * 1024];
        let mut dec = Utf8Decoder::default();

        // Handshake phase: read until the server accepts or refuses the login.
        let mut hs = Handshake::new();
        let leftover = loop {
            match rd.read(&mut buf).await {
                Ok(0) | Err(_) => {
                    sink(TerminalEvent::Status {
                        status: ConnectionStatus::Disconnected,
                        message: Some("connection closed before login".into()),
                    });
                    sink(TerminalEvent::Exit { code: None });
                    return;
                }
                Ok(n) => match hs.feed(&buf[..n]) {
                    HandshakeStep::NeedMore => continue,
                    HandshakeStep::Refused(msg) => {
                        sink(TerminalEvent::Status { status: ConnectionStatus::Disconnected, message: Some(msg) });
                        sink(TerminalEvent::Exit { code: None });
                        return;
                    }
                    HandshakeStep::Connected(rest) => break rest,
                },
            }
        };

        sink(TerminalEvent::Status { status: ConnectionStatus::Connected, message: None });
        // Announce the window size now that the login has succeeded.
        let _ = reply_tx.send(window_change(cols, rows));
        if !leftover.is_empty() {
            let s = dec.decode(&leftover);
            if !s.is_empty() {
                sink(TerminalEvent::Data { data: s });
            }
        }

        // Stream phase: raw passthrough.
        loop {
            match rd.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let s = dec.decode(&buf[..n]);
                    if !s.is_empty() {
                        sink(TerminalEvent::Data { data: s });
                    }
                }
            }
        }
        sink(TerminalEvent::Status {
            status: ConnectionStatus::Disconnected,
            message: Some("connection closed".into()),
        });
        sink(TerminalEvent::Exit { code: None });
    });
    tx
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_startup_record() {
        let m = startup_record("alice", "bob", "xterm-256color", 38400);
        let mut want = vec![0u8];
        want.extend_from_slice(b"alice\0bob\0xterm-256color/38400\0");
        assert_eq!(m, want);
    }

    #[test]
    fn window_change_encoding() {
        // rows then cols, each big-endian; pixels zero.
        assert_eq!(window_change(80, 24), [0xFF, 0xFF, b's', b's', 0, 24, 0, 80, 0, 0, 0, 0]);
        // 300 = 0x012C, 100 = 0x0064.
        assert_eq!(window_change(300, 100), [0xFF, 0xFF, b's', b's', 0, 100, 1, 44, 0, 0, 0, 0]);
    }

    #[test]
    fn handshake_success_passes_data_through() {
        let mut hs = Handshake::new();
        match hs.feed(&[0x00, b'h', b'i']) {
            HandshakeStep::Connected(rest) => assert_eq!(rest, b"hi"),
            other => panic!("expected Connected, got {other:?}"),
        }
    }

    #[test]
    fn handshake_error_is_surfaced() {
        let mut hs = Handshake::new();
        match hs.feed(b"\x01permission denied\n") {
            HandshakeStep::Refused(msg) => assert_eq!(msg, "permission denied"),
            other => panic!("expected Refused, got {other:?}"),
        }
    }

    #[test]
    fn handshake_error_spanning_reads() {
        let mut hs = Handshake::new();
        assert_eq!(hs.feed(&[0x01]), HandshakeStep::NeedMore);
        assert_eq!(hs.feed(b"access "), HandshakeStep::NeedMore);
        assert_eq!(hs.feed(b"denied\n"), HandshakeStep::Refused("access denied".into()));
    }

    #[test]
    fn handshake_ack_then_data_in_separate_reads() {
        let mut hs = Handshake::new();
        assert_eq!(hs.feed(&[0x00]), HandshakeStep::Connected(Vec::new()));
    }
}
