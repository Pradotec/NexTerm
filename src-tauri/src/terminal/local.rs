//! Local terminal backed by the native pseudo-console:
//! ConPTY on Windows, openpty on Linux/macOS (via `portable-pty`).

use std::io::{Read, Write};

use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use tokio::sync::mpsc;

use super::{ConnectionStatus, OutputSink, TermInput, TerminalEvent, Utf8Decoder};
use crate::error::{AppError, AppResult};

pub struct LocalSpawn {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub env: Vec<(String, String)>,
    pub cols: u16,
    pub rows: u16,
}

/// Spawns the shell and returns the input sender. Output and exit are
/// reported through `sink`. `on_exit` runs once when the process ends.
pub fn spawn_local(
    spec: LocalSpawn,
    sink: OutputSink,
    on_exit: Box<dyn FnOnce() + Send>,
) -> AppResult<mpsc::UnboundedSender<TermInput>> {
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize { rows: spec.rows.max(1), cols: spec.cols.max(1), pixel_width: 0, pixel_height: 0 })
        .map_err(|e| AppError::Terminal(format!("cannot open pseudo-terminal: {e}")))?;

    let mut cmd = CommandBuilder::new(&spec.program);
    cmd.args(&spec.args);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "NexTerm");
    for (k, v) in &spec.env {
        cmd.env(k, v);
    }
    let cwd = spec
        .cwd
        .clone()
        .filter(|d| std::path::Path::new(d).is_dir())
        .or_else(|| std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).ok());
    if let Some(dir) = cwd {
        cmd.cwd(dir);
    }

    let mut child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| AppError::Terminal(format!("cannot start '{}': {e}", spec.program)))?;
    drop(pair.slave);

    let mut reader = pair.master.try_clone_reader().map_err(|e| AppError::Terminal(e.to_string()))?;
    let mut writer = pair.master.take_writer().map_err(|e| AppError::Terminal(e.to_string()))?;
    let master = pair.master;
    let mut killer = child.clone_killer();

    sink(TerminalEvent::Status { status: ConnectionStatus::Connected, message: None });

    // Reader thread: PTY → frontend.
    let out = sink.clone();
    std::thread::Builder::new()
        .name("nexterm-pty-read".into())
        .spawn(move || {
            let mut buf = [0u8; 16 * 1024];
            let mut dec = Utf8Decoder::default();
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let s = dec.decode(&buf[..n]);
                        if !s.is_empty() {
                            out(TerminalEvent::Data { data: s });
                        }
                    }
                }
            }
        })
        .map_err(|e| AppError::Terminal(e.to_string()))?;

    // Waiter thread: reports exit status.
    let out = sink.clone();
    std::thread::Builder::new()
        .name("nexterm-pty-wait".into())
        .spawn(move || {
            let code = child.wait().ok().map(|s| s.exit_code() as i32);
            out(TerminalEvent::Exit { code });
            on_exit();
        })
        .map_err(|e| AppError::Terminal(e.to_string()))?;

    // Writer thread: frontend → PTY, resize and close.
    let (tx, mut rx) = mpsc::unbounded_channel::<TermInput>();
    std::thread::Builder::new()
        .name("nexterm-pty-write".into())
        .spawn(move || {
            while let Some(msg) = rx.blocking_recv() {
                match msg {
                    TermInput::Data(d) => {
                        if writer.write_all(&d).and_then(|_| writer.flush()).is_err() {
                            break;
                        }
                    }
                    TermInput::Resize { cols, rows } => {
                        let _ = master.resize(PtySize {
                            rows: rows.max(1),
                            cols: cols.max(1),
                            pixel_width: 0,
                            pixel_height: 0,
                        });
                    }
                    TermInput::Close => {
                        let _ = killer.kill();
                        break;
                    }
                }
            }
            drop(master);
        })
        .map_err(|e| AppError::Terminal(e.to_string()))?;

    Ok(tx)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    #[test]
    fn runs_a_command_in_a_real_pty() {
        let events = Arc::new(Mutex::new(Vec::<TerminalEvent>::new()));
        let ev = events.clone();
        let sink: OutputSink = Arc::new(move |e| ev.lock().unwrap().push(e));
        let tx = spawn_local(
            LocalSpawn {
                program: "/bin/sh".into(),
                args: vec![],
                cwd: None,
                env: vec![("NEXTERM_TEST".into(), "pty-ok".into())],
                cols: 80,
                rows: 24,
            },
            sink,
            Box::new(|| {}),
        )
        .unwrap();
        tx.send(TermInput::Resize { cols: 100, rows: 30 }).unwrap();
        tx.send(TermInput::Data(b"echo \"$NEXTERM_TEST\"; stty size; exit 3\n".to_vec())).unwrap();

        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let done = events.lock().unwrap().iter().any(|e| matches!(e, TerminalEvent::Exit { .. }));
            if done || Instant::now() > deadline {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        std::thread::sleep(Duration::from_millis(100));
        let evs = events.lock().unwrap();
        let output: String = evs
            .iter()
            .filter_map(|e| match e {
                TerminalEvent::Data { data } => Some(data.as_str()),
                _ => None,
            })
            .collect();
        assert!(output.contains("pty-ok"), "output was: {output:?}");
        assert!(output.contains("30 100"), "resize not applied: {output:?}");
        assert!(evs.iter().any(|e| matches!(e, TerminalEvent::Exit { code: Some(3) })), "{evs:?}");
    }
}
