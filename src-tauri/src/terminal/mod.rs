//! Terminal engine: one registry for every interactive byte stream shown in
//! an xterm.js view (local PTY, SSH shell, later Telnet/Serial).
//!
//! Output flows Rust → frontend through a Tauri channel as already-decoded
//! UTF-8 strings; input flows frontend → Rust through `terminal_write`.

pub mod local;
pub mod logging;
pub mod rlogin;
pub mod serial;
pub mod shells;
pub mod telnet;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tokio::sync::mpsc;

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TerminalEvent {
    Data { data: String },
    Status { status: ConnectionStatus, message: Option<String> },
    Exit { code: Option<i32> },
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ConnectionStatus {
    Connecting,
    Connected,
    Disconnected,
    Error,
}

/// Where terminal output is delivered. In the app this wraps a Tauri channel;
/// tests use a closure collecting events.
pub type OutputSink = Arc<dyn Fn(TerminalEvent) + Send + Sync>;

#[derive(Debug)]
pub enum TermInput {
    Data(Vec<u8>),
    Resize { cols: u16, rows: u16 },
    Close,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInfo {
    pub id: String,
    pub kind: String,
    pub session_id: Option<String>,
    pub title: String,
}

struct Entry {
    tx: mpsc::UnboundedSender<TermInput>,
    info: TerminalInfo,
    /// The authenticated connection behind an SSH terminal, so other
    /// channels (the side SFTP browser) can reuse it without logging in again.
    ssh: Option<Arc<crate::ssh::SshHandle>>,
}

#[derive(Default, Clone)]
pub struct TerminalManager {
    inner: Arc<Mutex<HashMap<String, Entry>>>,
}

impl TerminalManager {
    pub fn register(&self, info: TerminalInfo, tx: mpsc::UnboundedSender<TermInput>) {
        self.inner.lock().unwrap().insert(info.id.clone(), Entry { tx, info, ssh: None });
    }

    pub fn register_ssh(
        &self,
        info: TerminalInfo,
        tx: mpsc::UnboundedSender<TermInput>,
        ssh: Arc<crate::ssh::SshHandle>,
    ) {
        self.inner.lock().unwrap().insert(info.id.clone(), Entry { tx, info, ssh: Some(ssh) });
    }

    /// The live SSH connection of a terminal and its session id.
    pub fn ssh_connection(&self, id: &str) -> AppResult<(Arc<crate::ssh::SshHandle>, Option<String>, String)> {
        let map = self.inner.lock().unwrap();
        let e = map.get(id).ok_or_else(|| AppError::NotFound("this terminal is not connected".into()))?;
        let h = e.ssh.clone().ok_or_else(|| AppError::Validation("this terminal is not an SSH connection".into()))?;
        Ok((h, e.info.session_id.clone(), e.info.title.clone()))
    }

    pub fn unregister(&self, id: &str) {
        self.inner.lock().unwrap().remove(id);
    }

    pub fn send(&self, id: &str, input: TermInput) -> AppResult<()> {
        let map = self.inner.lock().unwrap();
        let entry = map.get(id).ok_or_else(|| AppError::NotFound(format!("terminal {id}")))?;
        entry.tx.send(input).map_err(|_| AppError::Terminal("terminal is closed".into()))
    }

    pub fn close(&self, id: &str) {
        if let Some(e) = self.inner.lock().unwrap().remove(id) {
            let _ = e.tx.send(TermInput::Close);
        }
    }

    pub fn close_all(&self) {
        let entries: Vec<Entry> = self.inner.lock().unwrap().drain().map(|(_, e)| e).collect();
        for e in entries {
            let _ = e.tx.send(TermInput::Close);
        }
    }

    pub fn list(&self) -> Vec<TerminalInfo> {
        self.inner.lock().unwrap().values().map(|e| e.info.clone()).collect()
    }

    pub fn ids_for_session(&self, session_id: &str) -> Vec<String> {
        self.inner
            .lock()
            .unwrap()
            .values()
            .filter(|e| e.info.session_id.as_deref() == Some(session_id))
            .map(|e| e.info.id.clone())
            .collect()
    }
}

/// Incremental UTF-8 decoder: keeps incomplete multi-byte sequences between
/// chunks so characters split across reads are not corrupted.
#[derive(Default)]
pub struct Utf8Decoder {
    pending: Vec<u8>,
}

impl Utf8Decoder {
    pub fn decode(&mut self, chunk: &[u8]) -> String {
        self.pending.extend_from_slice(chunk);
        let mut out = String::with_capacity(self.pending.len());
        let mut start = 0;
        loop {
            match std::str::from_utf8(&self.pending[start..]) {
                Ok(s) => {
                    out.push_str(s);
                    self.pending.clear();
                    return out;
                }
                Err(e) => {
                    let valid = e.valid_up_to();
                    out.push_str(std::str::from_utf8(&self.pending[start..start + valid]).unwrap());
                    start += valid;
                    match e.error_len() {
                        Some(n) => {
                            out.push('\u{FFFD}');
                            start += n;
                        }
                        None => {
                            // Incomplete sequence at the end: keep it for next time.
                            self.pending.drain(..start);
                            return out;
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf8_decoder_handles_split_sequences() {
        let mut d = Utf8Decoder::default();
        let bytes = "héllo ✓".as_bytes();
        let (a, b) = bytes.split_at(2); // split inside 'é'
        let mut s = d.decode(a);
        s.push_str(&d.decode(b));
        assert_eq!(s, "héllo ✓");
        let check = "✓".as_bytes();
        assert_eq!(d.decode(&check[..1]), "");
        assert_eq!(d.decode(&check[1..2]), "");
        assert_eq!(d.decode(&check[2..]), "✓");
    }

    #[test]
    fn utf8_decoder_replaces_invalid_bytes() {
        let mut d = Utf8Decoder::default();
        assert_eq!(d.decode(&[b'a', 0xFF, b'b']), "a\u{FFFD}b");
    }

    #[test]
    fn manager_register_send_close() {
        let m = TerminalManager::default();
        let (tx, mut rx) = mpsc::unbounded_channel();
        m.register(
            TerminalInfo { id: "t1".into(), kind: "local".into(), session_id: Some("s".into()), title: "x".into() },
            tx,
        );
        m.send("t1", TermInput::Data(b"ls\n".to_vec())).unwrap();
        assert!(matches!(rx.try_recv(), Ok(TermInput::Data(_))));
        assert_eq!(m.ids_for_session("s"), vec!["t1".to_string()]);
        m.close("t1");
        assert!(matches!(rx.try_recv(), Ok(TermInput::Close)));
        assert!(m.send("t1", TermInput::Close).is_err());
    }
}
