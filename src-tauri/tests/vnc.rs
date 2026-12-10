//! End-to-end VNC test against a real server (Xvfb + x11vnc).
//! Skipped when those programs are not installed.

use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use nexterm_lib::error::AppError;
use nexterm_lib::vnc::rfb;
use nexterm_lib::vnc::{VncConnection, VncEvent, VncInput};
use tokio::net::TcpStream;

struct Kill(Vec<Child>);
impl Drop for Kill {
    fn drop(&mut self) {
        for c in &mut self.0 {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

fn have(bin: &str) -> bool {
    which::which(bin).is_ok()
}

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

async fn wait_port(port: u16) {
    for _ in 0..100 {
        if TcpStream::connect(("127.0.0.1", port)).await.is_ok() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("VNC server did not start");
}

#[tokio::test]
async fn vnc_end_to_end() {
    if !have("Xvfb") || !have("x11vnc") {
        eprintln!("skipping: Xvfb/x11vnc not installed");
        return;
    }
    let display = format!(":{}", 50 + (std::process::id() % 40));
    let xvfb = Command::new("Xvfb")
        .args([display.as_str(), "-screen", "0", "320x200x24", "-nolisten", "tcp"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    tokio::time::sleep(Duration::from_millis(800)).await;
    let port = free_port();
    let dir = tempfile::tempdir().unwrap();
    let pwfile = dir.path().join("passwd");
    let st = Command::new("x11vnc").args(["-storepasswd", "s3cret-pw", pwfile.to_str().unwrap()]).output().unwrap();
    assert!(st.status.success());
    let vnc = Command::new("x11vnc")
        .args([
            "-display",
            display.as_str(),
            "-rfbport",
            &port.to_string(),
            "-localhost",
            "-forever",
            "-shared",
            "-rfbauth",
            pwfile.to_str().unwrap(),
            "-quiet",
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let _guard = Kill(vec![vnc, xvfb]);
    wait_port(port).await;

    // No password: the server asks for one.
    let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let e = rfb::handshake(&mut s, None).await.unwrap_err();
    assert!(matches!(e, AppError::AuthRequired(_)), "{e:?}");

    // Wrong password is rejected.
    let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let e = rfb::handshake(&mut s, Some("wrong")).await.unwrap_err();
    assert!(e.to_string().contains("authentication failed"), "{e}");

    // Right password: frames arrive.
    let s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let frames = Arc::new(Mutex::new(Vec::<Vec<u8>>::new()));
    let events = Arc::new(Mutex::new(Vec::<VncEvent>::new()));
    let (f, e) = (frames.clone(), events.clone());
    let (info, conn) = VncConnection::start(
        Box::new(s),
        Some("s3cret-pw"),
        move |b| f.lock().unwrap().push(b),
        move |ev| e.lock().unwrap().push(ev),
        None,
    )
    .await
    .unwrap();
    assert_eq!((info.width, info.height), (320, 200));

    for _ in 0..50 {
        if !frames.lock().unwrap().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    // The first update covers the whole screen with pixel rectangles.
    let covered: u64 = {
        let frames = frames.lock().unwrap();
        assert!(!frames.is_empty(), "no framebuffer update received");
        let b = &frames[0];
        let count = u16::from_le_bytes([b[0], b[1]]);
        let mut pos = 2;
        let mut area = 0u64;
        for _ in 0..count {
            let kind = b[pos];
            let w = u16::from_le_bytes([b[pos + 5], b[pos + 6]]) as usize;
            let h = u16::from_le_bytes([b[pos + 7], b[pos + 8]]) as usize;
            pos += 9;
            match kind {
                0 => {
                    let px = &b[pos..pos + w * h * 4];
                    assert!(px.chunks(4).all(|p| p[3] == 255), "alpha must be opaque");
                    // Xvfb's default root window is a black/white weave.
                    assert!(px.chunks(4).any(|p| p[..3] == [0, 0, 0]), "expected black pixels");
                    assert!(px.chunks(4).any(|p| p[..3] == [255, 255, 255]), "expected white pixels");
                    pos += w * h * 4;
                    area += (w * h) as u64;
                }
                1 => pos += 4,
                _ => {}
            }
        }
        assert_eq!(pos, b.len(), "frame batch fully parsed");
        area
    };
    assert_eq!(covered, 320 * 200);

    // Input and refresh are accepted; a full refresh produces another frame.
    let before = frames.lock().unwrap().len();
    conn.send(VncInput::Pointer { x: 10, y: 10, buttons: 0 }).unwrap();
    conn.send(VncInput::Key { keysym: 0xffe1, down: true }).unwrap();
    conn.send(VncInput::Key { keysym: 0xffe1, down: false }).unwrap();
    conn.send(VncInput::Clipboard { text: "hello from nexterm".into() }).unwrap();
    conn.send(VncInput::Refresh).unwrap();
    for _ in 0..50 {
        if frames.lock().unwrap().len() > before {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(frames.lock().unwrap().len() > before, "refresh produced no update");

    // Closing the connection is clean.
    drop(conn);
    assert!(!events.lock().unwrap().iter().any(|e| matches!(e, VncEvent::Closed { reason: Some(_) })));
}
