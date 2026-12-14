//! End-to-end FTP tests against a throwaway local `pyftpdlib` server.
//!
//! The test starts `python3 -m pyftpdlib` on a random localhost port serving a
//! temporary directory. It is skipped (not failed) when python3 or the
//! `pyftpdlib` module are not installed, mirroring how `ssh.rs` skips when
//! `sshd` is missing. Only dummy credentials are ever used.

use std::net::TcpStream;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use nexterm_lib::filesystem::EntryKind;
use nexterm_lib::ftp::FtpConn;

const USER: &str = "testuser";
// Dummy password for the throwaway server only — never a real secret.
const PASS: &str = "dummy-pass-1234";

struct Server {
    child: Child,
    port: u16,
    _dir: tempfile::TempDir,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// A python interpreter that can import pyftpdlib, or `None`.
fn python() -> Option<String> {
    for cand in ["python3", "python"] {
        let ok = Command::new(cand)
            .args(["-c", "import pyftpdlib"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if ok {
            return Some(cand.to_string());
        }
    }
    None
}

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

fn start() -> Option<Server> {
    let py = python()?;
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("hello.txt"), "hello ftp\n").unwrap();
    std::fs::create_dir(dir.path().join("sub")).unwrap();
    std::fs::write(dir.path().join("sub").join("inner.txt"), "inner\n").unwrap();

    let port = free_port();
    let child = Command::new(&py)
        .args(["-m", "pyftpdlib", "-i", "127.0.0.1", "-p"])
        .arg(port.to_string())
        .arg("-d")
        .arg(dir.path())
        .args(["-w", "-u", USER, "-P", PASS])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(10) {
        if TcpStream::connect(("127.0.0.1", port)).is_ok() {
            // Give the control greeting a moment to be ready.
            std::thread::sleep(Duration::from_millis(250));
            return Some(Server { child, port, _dir: dir });
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    None
}

#[tokio::test(flavor = "multi_thread")]
async fn ftp_end_to_end() {
    let Some(server) = start() else {
        eprintln!("skipping FTP test: python3 -m pyftpdlib is not available");
        return;
    };

    let conn = FtpConn::open(
        "id".into(),
        "sess".into(),
        "files".into(),
        "127.0.0.1",
        server.port,
        Some(USER),
        Some(PASS),
        false,
        Duration::from_secs(10),
    )
    .await
    .expect("connect & log in");

    let home = conn.info().home;

    // Listing returns the seeded entries with parsed kinds.
    let listing = conn.list(&home).await.expect("list");
    let names: Vec<&str> = listing.entries.iter().map(|e| e.name.as_str()).collect();
    assert!(names.contains(&"hello.txt"), "names: {names:?}");
    assert!(names.contains(&"sub"), "names: {names:?}");
    let sub = listing.entries.iter().find(|e| e.name == "sub").unwrap();
    assert_eq!(sub.kind, EntryKind::Dir);

    // stat + read a file.
    let hello = format!("{}/hello.txt", home.trim_end_matches('/'));
    let st = conn.stat(&hello).await.expect("stat");
    assert_eq!(st.kind, EntryKind::File);
    assert_eq!(st.size, "hello ftp\n".len() as u64);
    let (bytes, _) = conn.read_text(&hello, 4096).await.expect("read_text");
    assert_eq!(bytes, b"hello ftp\n");

    // mkdir / create / write / read round-trip.
    conn.mkdir(&home, "newdir").await.expect("mkdir");
    assert!(conn.exists(&format!("{}/newdir", home.trim_end_matches('/'))).await);

    conn.create_file(&home, "note.txt").await.expect("create_file");
    let note = format!("{}/note.txt", home.trim_end_matches('/'));
    conn.write_text(&note, b"written\n").await.expect("write_text");
    let (back, _) = conn.read_text(&note, 4096).await.expect("re-read");
    assert_eq!(back, b"written\n");

    // rename.
    conn.rename(&note, None, "renamed.txt").await.expect("rename");
    let renamed = format!("{}/renamed.txt", home.trim_end_matches('/'));
    assert!(conn.exists(&renamed).await);
    assert!(!conn.exists(&note).await);

    // remove a file and a directory tree.
    assert_eq!(conn.remove(&renamed).await.expect("rm file"), 1);
    let removed = conn.remove(&format!("{}/sub", home.trim_end_matches('/'))).await.expect("rm tree");
    assert!(removed >= 2, "removed {removed} entries");

    conn.close().await;
    drop(server);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs an FTPS server with a CA-trusted certificate; pyftpdlib's default cert is self-signed and is rejected by design"]
async fn ftps_explicit_tls_requires_trusted_cert() {
    // Explicit FTPS performs `AUTH TLS` and verifies the server certificate
    // against the platform trust store (see `ftp::tls_connector`). A self-signed
    // certificate is therefore rejected on purpose, so this path is only
    // exercised manually against a server with a trusted certificate rather than
    // by weakening verification in the test.
}
