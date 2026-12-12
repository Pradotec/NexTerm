//! Embedded RDP client against a real RDP server.
//!
//! Runs only when `NEXTERM_RDP_TEST_HOST`, `NEXTERM_RDP_TEST_USER` and
//! `NEXTERM_RDP_TEST_PASSWORD` are set (CI starts a throwaway xrdp with a
//! throwaway local account). Never point it at a production server.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use nexterm_lib::database::Db;
use nexterm_lib::error::AppError;
use nexterm_lib::rdp::embedded::{EmbedParams, RdpEmbedded, RdpInput, RdpViewEvent, CERT_KEY_TYPE};

fn env() -> Option<(String, u16, String, String)> {
    let host = std::env::var("NEXTERM_RDP_TEST_HOST").ok()?;
    let port = std::env::var("NEXTERM_RDP_TEST_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(3389);
    Some((host, port, std::env::var("NEXTERM_RDP_TEST_USER").ok()?, std::env::var("NEXTERM_RDP_TEST_PASSWORD").ok()?))
}

async fn open(
    db: &Db,
    host: &str,
    port: u16,
    user: &str,
    password: &str,
    frames: Arc<Mutex<Vec<Vec<u8>>>>,
    closed: Arc<Mutex<Option<Option<String>>>>,
) -> Result<RdpEmbedded, AppError> {
    let sock = tokio::net::TcpStream::connect((host, port)).await.unwrap();
    let local = sock.local_addr().unwrap();
    let (size, conn) = RdpEmbedded::start(
        db,
        Box::new(sock),
        local,
        EmbedParams {
            host: host.into(),
            port,
            username: user.into(),
            password: password.into(),
            domain: None,
            width: 1024,
            height: 768,
        },
        move |b| frames.lock().unwrap().push(b),
        move |RdpViewEvent::Closed { reason }| *closed.lock().unwrap() = Some(reason),
        None,
    )
    .await?;
    assert!(size.width > 0 && size.height > 0);
    Ok(conn)
}

/// Counts drawn pixels that are not black in the batches received so far.
fn lit_pixels(frames: &[Vec<u8>]) -> usize {
    let mut lit = 0;
    for b in frames {
        let count = u16::from_le_bytes([b[0], b[1]]);
        let mut i = 2;
        for _ in 0..count {
            let kind = b[i];
            let w = u16::from_le_bytes([b[i + 5], b[i + 6]]) as usize;
            let h = u16::from_le_bytes([b[i + 7], b[i + 8]]) as usize;
            i += 9;
            match kind {
                0 => {
                    lit += b[i..i + w * h * 4].chunks_exact(4).filter(|p| p[0] > 16 || p[1] > 16 || p[2] > 16).count();
                    i += w * h * 4;
                }
                1 => i += 4,
                _ => {}
            }
        }
    }
    lit
}

#[tokio::test(flavor = "multi_thread")]
async fn rdp_end_to_end() {
    let Some((host, port, user, password)) = env() else {
        eprintln!("NEXTERM_RDP_TEST_* not set — skipping RDP test");
        return;
    };
    let db = Db::open_memory().await.unwrap();
    let frames = Arc::new(Mutex::new(Vec::new()));
    let closed = Arc::new(Mutex::new(None));

    // A self-signed certificate is never trusted silently.
    match open(&db, &host, port, &user, &password, frames.clone(), closed.clone()).await {
        Err(AppError::HostKeyUnknown(prompt)) => {
            assert_eq!(prompt.key_type, CERT_KEY_TYPE);
            assert!(prompt.fingerprint.starts_with("SHA256:"));
            db.trust_host_key(&prompt).await.unwrap();
        }
        Err(e) => panic!("expected a certificate prompt, got {e}"),
        Ok(_) => panic!("an unknown RDP certificate must not be trusted silently"),
    }
    assert!(frames.lock().unwrap().is_empty(), "nothing may be drawn before the certificate is accepted");

    let conn = open(&db, &host, port, &user, &password, frames.clone(), closed.clone()).await.unwrap();
    let deadline = Instant::now() + Duration::from_secs(30);
    while lit_pixels(&frames.lock().unwrap()) < 1000 && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    let lit = lit_pixels(&frames.lock().unwrap());
    assert!(lit >= 1000, "the remote desktop was not drawn ({lit} lit pixels, closed: {:?})", closed.lock().unwrap());

    // Input reaches the server without breaking the session.
    conn.send(RdpInput::Pointer { x: 100, y: 100, buttons: 0 }).unwrap();
    conn.send(RdpInput::Key { code: "ShiftLeft".into(), down: true }).unwrap();
    conn.send(RdpInput::Key { code: "ShiftLeft".into(), down: false }).unwrap();
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(closed.lock().unwrap().is_none(), "session closed after input: {:?}", closed.lock().unwrap());

    // Typing in the focused window makes the server redraw it.
    conn.send(RdpInput::Pointer { x: 200, y: 150, buttons: 0 }).unwrap();
    let before = frames.lock().unwrap().len();
    for code in ["KeyE", "KeyC", "KeyH", "KeyO"] {
        conn.send(RdpInput::Key { code: code.into(), down: true }).unwrap();
        conn.send(RdpInput::Key { code: code.into(), down: false }).unwrap();
    }
    let deadline = Instant::now() + Duration::from_secs(10);
    while frames.lock().unwrap().len() == before && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(frames.lock().unwrap().len() > before, "typed keys produced no screen update");
    tokio::time::sleep(Duration::from_millis(500)).await;
    if let Ok(path) = std::env::var("NEXTERM_RDP_TEST_SNAPSHOT") {
        std::fs::write(path, compose(&frames.lock().unwrap(), 1024, 768)).unwrap();
    }

    drop(conn);
    let deadline = Instant::now() + Duration::from_secs(10);
    while closed.lock().unwrap().is_none() && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(*closed.lock().unwrap(), Some(None), "disconnect should be clean");
}

/// Replays the batches into a PPM image (debugging aid).
fn compose(frames: &[Vec<u8>], mut fw: usize, mut fh: usize) -> Vec<u8> {
    let mut fb = vec![0u8; fw * fh * 3];
    for b in frames {
        let count = u16::from_le_bytes([b[0], b[1]]);
        let mut i = 2;
        for _ in 0..count {
            let kind = b[i];
            let rd = |o: usize| u16::from_le_bytes([b[i + o], b[i + o + 1]]) as usize;
            let (x, y, w, h) = (rd(1), rd(3), rd(5), rd(7));
            i += 9;
            match kind {
                0 => {
                    for r in 0..h {
                        for c in 0..w {
                            let (px, py) = (x + c, y + r);
                            if px < fw && py < fh {
                                let s = i + (r * w + c) * 4;
                                fb[(py * fw + px) * 3..][..3].copy_from_slice(&b[s..s + 3]);
                            }
                        }
                    }
                    i += w * h * 4;
                }
                1 => i += 4,
                _ => {
                    fw = w;
                    fh = h;
                    fb = vec![0u8; fw * fh * 3];
                }
            }
        }
    }
    let mut out = format!("P6 {fw} {fh} 255\n").into_bytes();
    out.extend_from_slice(&fb);
    out
}
