//! Telnet client (RFC 854) with the options a modern terminal needs:
//! suppress-go-ahead, echo, terminal type (RFC 1091) and window size
//! (NAWS, RFC 1073). Everything else is refused.

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;

use super::{ConnectionStatus, OutputSink, TermInput, TerminalEvent, Utf8Decoder};

const IAC: u8 = 255;
const DONT: u8 = 254;
const DO: u8 = 253;
const WONT: u8 = 252;
const WILL: u8 = 251;
const SB: u8 = 250;
const SE: u8 = 240;
const OPT_ECHO: u8 = 1;
const OPT_SGA: u8 = 3;
const OPT_TTYPE: u8 = 24;
const OPT_NAWS: u8 = 31;

#[derive(Default)]
enum ParseState {
    #[default]
    Data,
    Iac,
    Cmd(u8),
    Sub(Vec<u8>),
    SubIac(Vec<u8>),
}

/// Telnet protocol state: splits incoming bytes into terminal data and the
/// replies to send back.
pub struct Telnet {
    state: ParseState,
    term: String,
    size: (u16, u16),
    naws: bool,
}

impl Telnet {
    pub fn new(term: &str, cols: u16, rows: u16) -> Self {
        Self { state: ParseState::Data, term: term.to_string(), size: (cols, rows), naws: false }
    }

    fn naws_msg(&self) -> Vec<u8> {
        let mut m = vec![IAC, SB, OPT_NAWS];
        for b in self.size.0.to_be_bytes().into_iter().chain(self.size.1.to_be_bytes()) {
            m.push(b);
            if b == IAC {
                m.push(IAC);
            }
        }
        m.extend_from_slice(&[IAC, SE]);
        m
    }

    /// Returns the NAWS update to send after a resize, if the server asked for it.
    pub fn resize(&mut self, cols: u16, rows: u16) -> Option<Vec<u8>> {
        self.size = (cols, rows);
        self.naws.then(|| self.naws_msg())
    }

    /// Processes incoming bytes. Returns (terminal data, replies).
    pub fn input(&mut self, bytes: &[u8]) -> (Vec<u8>, Vec<u8>) {
        let mut data = Vec::with_capacity(bytes.len());
        let mut reply = Vec::new();
        for &b in bytes {
            self.state = match std::mem::take(&mut self.state) {
                ParseState::Data if b == IAC => ParseState::Iac,
                ParseState::Data => {
                    data.push(b);
                    ParseState::Data
                }
                ParseState::Iac => match b {
                    IAC => {
                        data.push(IAC);
                        ParseState::Data
                    }
                    DO | DONT | WILL | WONT => ParseState::Cmd(b),
                    SB => ParseState::Sub(Vec::new()),
                    _ => ParseState::Data,
                },
                ParseState::Cmd(cmd) => {
                    match (cmd, b) {
                        (DO, OPT_TTYPE) | (DO, OPT_SGA) => reply.extend_from_slice(&[IAC, WILL, b]),
                        (DO, OPT_NAWS) => {
                            self.naws = true;
                            reply.extend_from_slice(&[IAC, WILL, OPT_NAWS]);
                            reply.extend(self.naws_msg());
                        }
                        (DO, opt) => reply.extend_from_slice(&[IAC, WONT, opt]),
                        (WILL, OPT_ECHO) | (WILL, OPT_SGA) => reply.extend_from_slice(&[IAC, DO, b]),
                        (WILL, opt) => reply.extend_from_slice(&[IAC, DONT, opt]),
                        (DONT, OPT_NAWS) => self.naws = false,
                        _ => {}
                    }
                    ParseState::Data
                }
                ParseState::Sub(mut buf) => {
                    if b == IAC {
                        ParseState::SubIac(buf)
                    } else {
                        if buf.len() < 256 {
                            buf.push(b);
                        }
                        ParseState::Sub(buf)
                    }
                }
                ParseState::SubIac(mut buf) => match b {
                    SE => {
                        // TTYPE SEND → TTYPE IS <term>
                        if buf.first() == Some(&OPT_TTYPE) && buf.get(1) == Some(&1) {
                            reply.extend_from_slice(&[IAC, SB, OPT_TTYPE, 0]);
                            reply.extend_from_slice(self.term.as_bytes());
                            reply.extend_from_slice(&[IAC, SE]);
                        }
                        ParseState::Data
                    }
                    IAC => {
                        buf.push(IAC);
                        ParseState::Sub(buf)
                    }
                    _ => ParseState::Data,
                },
            };
        }
        (data, reply)
    }
}

/// Escapes outgoing user input: IAC is doubled and a bare CR becomes CR NUL.
pub fn encode_output(input: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(input.len() + 4);
    for (i, &b) in input.iter().enumerate() {
        match b {
            IAC => out.extend_from_slice(&[IAC, IAC]),
            b'\r' if input.get(i + 1) != Some(&b'\n') => out.extend_from_slice(b"\r\0"),
            _ => out.push(b),
        }
    }
    out
}

/// Runs a telnet session over `stream` until either side closes it.
pub fn start<S: AsyncRead + AsyncWrite + Send + 'static>(
    stream: S,
    term: String,
    cols: u16,
    rows: u16,
    sink: OutputSink,
) -> mpsc::UnboundedSender<TermInput> {
    let (tx, mut rx) = mpsc::unbounded_channel::<TermInput>();
    let (mut rd, mut wr) = tokio::io::split(stream);
    let proto = std::sync::Arc::new(std::sync::Mutex::new(Telnet::new(&term, cols, rows)));
    let (reply_tx, mut reply_rx) = mpsc::unbounded_channel::<Vec<u8>>();

    let wproto = proto.clone();
    tokio::spawn(async move {
        loop {
            let bytes = tokio::select! {
                r = reply_rx.recv() => match r { Some(b) => b, None => break },
                m = rx.recv() => match m {
                    Some(TermInput::Data(d)) => encode_output(&d),
                    Some(TermInput::Resize { cols, rows }) => match wproto.lock().unwrap().resize(cols, rows) {
                        Some(m) => m,
                        None => continue,
                    },
                    Some(TermInput::Close) | None => break,
                },
            };
            if wr.write_all(&bytes).await.is_err() {
                break;
            }
        }
        let _ = wr.shutdown().await;
    });

    sink(TerminalEvent::Status { status: ConnectionStatus::Connected, message: None });
    tokio::spawn(async move {
        let mut buf = vec![0u8; 16 * 1024];
        let mut dec = Utf8Decoder::default();
        loop {
            match rd.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let (data, reply) = proto.lock().unwrap().input(&buf[..n]);
                    if !reply.is_empty() && reply_tx.send(reply).is_err() {
                        break;
                    }
                    if !data.is_empty() {
                        let s = dec.decode(&data);
                        if !s.is_empty() {
                            sink(TerminalEvent::Data { data: s });
                        }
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
    fn negotiates_options() {
        let mut t = Telnet::new("xterm-256color", 80, 24);
        let (data, reply) = t.input(&[b'h', IAC, DO, OPT_TTYPE, IAC, WILL, OPT_ECHO, IAC, DO, 39, b'i', IAC, IAC]);
        assert_eq!(data, [b'h', b'i', IAC]);
        assert_eq!(reply, [IAC, WILL, OPT_TTYPE, IAC, DO, OPT_ECHO, IAC, WONT, 39]);
        let (_, reply) = t.input(&[IAC, SB, OPT_TTYPE, 1, IAC, SE]);
        let mut want = vec![IAC, SB, OPT_TTYPE, 0];
        want.extend_from_slice(b"xterm-256color");
        want.extend_from_slice(&[IAC, SE]);
        assert_eq!(reply, want);
    }

    #[test]
    fn window_size() {
        let mut t = Telnet::new("xterm", 80, 24);
        assert!(t.resize(100, 30).is_none(), "no NAWS before the server asks");
        let (_, reply) = t.input(&[IAC, DO, OPT_NAWS]);
        assert_eq!(reply, [IAC, WILL, OPT_NAWS, IAC, SB, OPT_NAWS, 0, 100, 0, 30, IAC, SE]);
        assert_eq!(t.resize(255, 40).unwrap(), [IAC, SB, OPT_NAWS, 0, 255, 255, 0, 40, IAC, SE]);
    }

    #[test]
    fn escapes_output() {
        assert_eq!(encode_output(b"ls\r"), b"ls\r\0");
        assert_eq!(encode_output(b"a\r\nb"), b"a\r\nb");
        assert_eq!(encode_output(&[IAC]), [IAC, IAC]);
    }
}
