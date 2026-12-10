//! VNC sessions: a native RFB client whose frames are drawn in the app.

pub mod rfb;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::error::{AppError, AppResult};
use rfb::{FrameSink, Reader, ServerEvent, ServerInfo};

pub trait Stream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Stream for T {}

/// Input sent by the viewer.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum VncInput {
    Pointer { x: u16, y: u16, buttons: u8 },
    Key { keysym: u32, down: bool },
    Clipboard { text: String },
    Refresh,
}

/// Events other than frames.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum VncEvent {
    Bell,
    Clipboard { text: String },
    Closed { reason: Option<String> },
}

enum Out {
    Input(VncInput),
    NextUpdate,
}

struct Sink<F, E> {
    frame: F,
    event: E,
}

impl<F: FnMut(Vec<u8>) + Send, E: FnMut(VncEvent) + Send> FrameSink for Sink<F, E> {
    fn frame(&mut self, batch: Vec<u8>) {
        (self.frame)(batch)
    }
    fn event(&mut self, ev: ServerEvent) {
        (self.event)(match ev {
            ServerEvent::Bell => VncEvent::Bell,
            ServerEvent::CutText(text) => VncEvent::Clipboard { text },
        })
    }
}

/// A running VNC connection.
pub struct VncConnection {
    tx: mpsc::UnboundedSender<Out>,
    reader: JoinHandle<()>,
    writer: JoinHandle<()>,
    /// Keeps an SSH tunnel (or anything else) alive for the connection's lifetime.
    _keepalive: Option<Box<dyn std::any::Any + Send + Sync>>,
}

impl Drop for VncConnection {
    fn drop(&mut self) {
        self.reader.abort();
        self.writer.abort();
    }
}

impl VncConnection {
    /// Performs the handshake, then streams frames until the server closes the
    /// connection or the connection is dropped. `on_closed` runs exactly once.
    pub async fn start(
        mut stream: Box<dyn Stream>,
        password: Option<&str>,
        on_frame: impl FnMut(Vec<u8>) + Send + 'static,
        on_event: impl FnMut(VncEvent) + Send + 'static,
        keepalive: Option<Box<dyn std::any::Any + Send + Sync>>,
    ) -> AppResult<(ServerInfo, Self)> {
        let info = rfb::handshake(&mut stream, password).await?;
        let (mut rd, mut wr) = tokio::io::split(stream);
        let (tx, mut rx) = mpsc::unbounded_channel::<Out>();
        let size = Arc::new(Mutex::new((info.width, info.height)));

        let wsize = size.clone();
        let writer = tokio::spawn(async move {
            while let Some(msg) = rx.recv().await {
                let bytes: Vec<u8> = match msg {
                    Out::NextUpdate => {
                        let (w, h) = *wsize.lock().unwrap();
                        rfb::update_request(true, 0, 0, w, h).to_vec()
                    }
                    Out::Input(VncInput::Refresh) => {
                        let (w, h) = *wsize.lock().unwrap();
                        rfb::update_request(false, 0, 0, w, h).to_vec()
                    }
                    Out::Input(VncInput::Pointer { x, y, buttons }) => rfb::pointer_event(x, y, buttons).to_vec(),
                    Out::Input(VncInput::Key { keysym, down }) => rfb::key_event(keysym, down).to_vec(),
                    Out::Input(VncInput::Clipboard { text }) => rfb::cut_text(&text),
                };
                if wr.write_all(&bytes).await.is_err() || wr.flush().await.is_err() {
                    break;
                }
            }
            let _ = wr.shutdown().await;
        });

        let rtx = tx.clone();
        let mut reader = Reader::new(&info);
        let reader = tokio::spawn(async move {
            let events = Arc::new(Mutex::new(on_event));
            let ev2 = events.clone();
            let mut sink = Sink { frame: on_frame, event: move |e| (ev2.lock().unwrap())(e) };
            let reason = loop {
                match reader.next(&mut rd, &mut sink).await {
                    Ok(true) => {
                        *size.lock().unwrap() = reader.size();
                        if rtx.send(Out::NextUpdate).is_err() {
                            break None;
                        }
                    }
                    Ok(false) => {}
                    Err(AppError::Io(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break None,
                    Err(e) => break Some(e.to_string()),
                }
            };
            (events.lock().unwrap())(VncEvent::Closed { reason });
        });

        Ok((info, Self { tx, reader, writer, _keepalive: keepalive }))
    }

    pub fn send(&self, input: VncInput) -> AppResult<()> {
        self.tx.send(Out::Input(input)).map_err(|_| AppError::RemoteDesktop("the VNC connection is closed".into()))
    }
}

/// Open VNC connections by id.
#[derive(Default, Clone)]
pub struct VncManager {
    inner: Arc<Mutex<HashMap<String, Arc<VncConnection>>>>,
}

impl VncManager {
    pub fn insert(&self, id: String, c: VncConnection) {
        self.inner.lock().unwrap().insert(id, Arc::new(c));
    }
    pub fn get(&self, id: &str) -> AppResult<Arc<VncConnection>> {
        self.inner.lock().unwrap().get(id).cloned().ok_or_else(|| AppError::NotFound(format!("VNC connection {id}")))
    }
    pub fn remove(&self, id: &str) -> bool {
        self.inner.lock().unwrap().remove(id).is_some()
    }
    pub fn close_all(&self) {
        self.inner.lock().unwrap().clear();
    }
}
