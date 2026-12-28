//! End-to-end SSH tests against a throwaway local OpenSSH server.
//!
//! The test starts `sshd` on a random localhost port with temporary host and
//! user keys. It is skipped (not failed) when `sshd` or `ssh-keygen` are not
//! installed. No real credentials are ever used.

use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use nexterm_lib::database::Db;
use nexterm_lib::error::AppError;
use nexterm_lib::ssh::{self, ShellOptions, SshAuth, SshTarget};
use nexterm_lib::terminal::{OutputSink, TermInput, TerminalEvent};

struct Sshd {
    child: Child,
    port: u16,
    dir: tempfile::TempDir,
    user: String,
}

impl Drop for Sshd {
    fn drop(&mut self) {
        kill_sshd(&mut self.child);
    }
}

impl Sshd {
    /// Kills the server, including any forked per-connection children, so
    /// forwarded connections actually drop.
    fn kill_now(&mut self) {
        kill_sshd(&mut self.child);
    }

    /// Brings the server back up on the same port and config, so a dropped
    /// connection can be re-established.
    fn respawn(&mut self) {
        let sshd = find("sshd", &["/usr/sbin/sshd"]).expect("sshd");
        self.child = spawn_sshd_child(&sshd, &self.dir.path().join("sshd_config")).expect("respawn sshd");
        let deadline = Instant::now() + Duration::from_secs(10);
        while std::net::TcpStream::connect(("127.0.0.1", self.port)).is_err() {
            assert!(Instant::now() < deadline, "sshd did not come back up on port {}", self.port);
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

/// Spawns `sshd -D` for the given config. On Unix it runs in its own process
/// group so the master and every forked per-connection child can be killed
/// together (a plain kill of the master leaves connection children running).
fn spawn_sshd_child(sshd: &Path, config: &Path) -> Option<Child> {
    let mut cmd = Command::new(sshd);
    cmd.args(["-D", "-e", "-f"]).arg(config).stdout(Stdio::null()).stderr(Stdio::inherit());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    cmd.spawn().ok()
}

/// Kills an sshd started by [`spawn_sshd_child`], along with every forked
/// per-connection child. sshd's connection children call `setsid`, so they leave
/// the master's process group; a plain kill (or killpg) of the master would leave
/// the forwarded connection alive. Instead we walk `/proc` for the whole
/// descendant tree (while the master is still alive to keep the ppid links) and
/// SIGKILL all of it, so forwarded connections actually drop.
fn kill_sshd(child: &mut Child) {
    #[cfg(unix)]
    {
        let master = child.id() as i32;
        let mut victims = descendant_pids(master);
        victims.push(master);
        for pid in victims {
            unsafe {
                libc::kill(pid, libc::SIGKILL);
            }
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Collects every descendant pid of `root` by reading `PPid` from `/proc`.
#[cfg(unix)]
fn descendant_pids(root: i32) -> Vec<i32> {
    use std::collections::HashMap;
    let mut children: HashMap<i32, Vec<i32>> = HashMap::new();
    if let Ok(rd) = std::fs::read_dir("/proc") {
        for entry in rd.flatten() {
            let Some(pid) = entry.file_name().to_str().and_then(|s| s.parse::<i32>().ok()) else { continue };
            if let Ok(status) = std::fs::read_to_string(format!("/proc/{pid}/status")) {
                if let Some(ppid) =
                    status.lines().find_map(|l| l.strip_prefix("PPid:")).and_then(|v| v.trim().parse::<i32>().ok())
                {
                    children.entry(ppid).or_default().push(pid);
                }
            }
        }
    }
    let mut out = Vec::new();
    let mut stack = vec![root];
    while let Some(p) = stack.pop() {
        if let Some(cs) = children.get(&p) {
            for &c in cs {
                out.push(c);
                stack.push(c);
            }
        }
    }
    out
}

fn find(bin: &str, extra: &[&str]) -> Option<PathBuf> {
    which::which(bin).ok().or_else(|| extra.iter().map(PathBuf::from).find(|p| p.exists()))
}

fn keygen(keygen: &Path, path: &Path, passphrase: &str) {
    let ok = Command::new(keygen)
        .args(["-q", "-t", "ed25519", "-N", passphrase, "-C", "nexterm-test", "-f"])
        .arg(path)
        .status()
        .unwrap()
        .success();
    assert!(ok);
}

fn start_sshd() -> Option<Sshd> {
    if !cfg!(unix) {
        return None;
    }
    let sshd = find("sshd", &["/usr/sbin/sshd"])?;
    let kg = find("ssh-keygen", &[])?;
    let user = std::env::var("USER").ok().or_else(|| {
        Command::new("id").arg("-un").output().ok().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
    })?;
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    keygen(&kg, &d.join("host_ed25519"), "");
    keygen(&kg, &d.join("id_plain"), "");
    keygen(&kg, &d.join("id_enc"), "correct horse");
    let mut auth = std::fs::read_to_string(d.join("id_plain.pub")).unwrap();
    auth.push_str(&std::fs::read_to_string(d.join("id_enc.pub")).unwrap());
    std::fs::write(d.join("authorized_keys"), auth).unwrap();
    let _ = std::fs::create_dir_all("/run/sshd");

    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let config = format!(
        "Port {port}\nListenAddress 127.0.0.1\nHostKey {d}/host_ed25519\nPidFile {d}/sshd.pid\n\
         AuthorizedKeysFile {d}/authorized_keys\nStrictModes no\nUsePAM no\nPasswordAuthentication no\n\
         KbdInteractiveAuthentication no\nPubkeyAuthentication yes\nPermitRootLogin prohibit-password\n\
         AllowTcpForwarding yes\nX11Forwarding yes\nX11UseLocalhost yes\nMaxStartups 100\nAcceptEnv NEXTERM_*\nSubsystem sftp internal-sftp\nLogLevel ERROR\n",
        d = d.display()
    );
    std::fs::write(d.join("sshd_config"), config).unwrap();
    let child = spawn_sshd_child(&sshd, &d.join("sshd_config"))?;
    let deadline = Instant::now() + Duration::from_secs(10);
    while std::net::TcpStream::connect(("127.0.0.1", port)).is_err() {
        if Instant::now() > deadline {
            return None;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Some(Sshd { child, port, dir, user })
}

fn target(s: &Sshd, key: &str, passphrase: Option<&str>) -> SshTarget {
    SshTarget {
        host: "127.0.0.1".into(),
        port: s.port,
        username: s.user.clone(),
        auth: SshAuth::Key {
            path: s.dir.path().join(key).to_string_lossy().into_owned(),
            passphrase: passphrase.map(String::from),
        },
        connect_timeout: Duration::from_secs(10),
        keepalive: Some(Duration::from_secs(30)),
        agent_forwarding: false,
        x11: None,
        compression: false,
    }
}

async fn trust_first(db: &Db, s: &Sshd) {
    match ssh::connect(db, target(s, "id_plain", None), None).await {
        Err(AppError::HostKeyUnknown(prompt)) => {
            assert_eq!(prompt.port, s.port);
            assert!(prompt.fingerprint.starts_with("SHA256:"));
            assert_eq!(prompt.key_type, "ssh-ed25519");
            db.trust_host_key(&prompt).await.unwrap();
        }
        Err(e) => panic!("expected an unknown host key prompt, got {e}"),
        Ok(_) => panic!("an unknown host must never be trusted silently"),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn ssh_end_to_end() {
    let Some(server) = start_sshd() else {
        eprintln!("sshd not available — skipping SSH integration test");
        return;
    };
    let db = Db::open_memory().await.unwrap();

    // 1. Unknown host keys are reported, then trusted explicitly.
    trust_first(&db, &server).await;

    // 2. Key authentication + remote command execution.
    let (h, _) = ssh::connect(&db, target(&server, "id_plain", None), None).await.unwrap();
    let (code, out) = ssh::exec(&h, "echo nexterm-ok", 1024).await.unwrap();
    assert_eq!(code, Some(0));
    assert_eq!(out.trim(), "nexterm-ok");

    // 3. Encrypted keys require the passphrase.
    let err = match ssh::connect(&db, target(&server, "id_enc", None), None).await {
        Err(e) => e.to_string(),
        Ok(_) => panic!("encrypted key without passphrase must fail"),
    };
    assert!(err.contains("passphrase is required"), "{err}");
    assert!(ssh::connect(&db, target(&server, "id_enc", Some("wrong")), None).await.is_err());
    let (h2, _) = ssh::connect(&db, target(&server, "id_enc", Some("correct horse")), None).await.unwrap();
    assert_eq!(ssh::exec(&h2, "true", 16).await.unwrap().0, Some(0));

    // 4. Interactive shell with PTY, resize and exit status.
    let events = Arc::new(Mutex::new(Vec::<TerminalEvent>::new()));
    let ev = events.clone();
    let sink: OutputSink = Arc::new(move |e| ev.lock().unwrap().push(e));
    let (h3, _) = ssh::connect(&db, target(&server, "id_plain", None), None).await.unwrap();
    let h3 = Arc::new(h3);
    let tx = ssh::start_shell(
        h3.clone(),
        Vec::new(),
        ShellOptions {
            term: "xterm-256color".into(),
            cols: 80,
            rows: 24,
            env: vec![("NEXTERM_TEST".into(), "env-ok".into())],
            startup_command: Some("echo startup-ok".into()),
            agent_forwarding: false,
            x11: None,
        },
        sink,
    )
    .await
    .unwrap();
    tx.send(TermInput::Resize { cols: 120, rows: 40 }).unwrap();
    // The side SFTP browser reuses the terminal's connection (no second login),
    // and closing it leaves the shell running.
    let side =
        nexterm_lib::sftp::SftpConn::open_shared("side".into(), "s1".into(), "test".into(), h3.clone()).await.unwrap();
    let listing = side.list(&side.home).await.unwrap();
    assert_eq!(listing.path, side.home);
    side.close().await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    tx.send(TermInput::Data(b"echo calc=$((6*7)) $NEXTERM_TEST; stty size; exit 5\n".to_vec())).unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        if events.lock().unwrap().iter().any(|e| matches!(e, TerminalEvent::Exit { .. })) || Instant::now() > deadline {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let evs = events.lock().unwrap().clone();
    let out: String = evs
        .iter()
        .filter_map(|e| if let TerminalEvent::Data { data } = e { Some(data.as_str()) } else { None })
        .collect();
    assert!(out.contains("startup-ok"), "{out}");
    assert!(out.contains("calc=42 env-ok"), "{out}");
    assert!(out.contains("40 120"), "window change not applied: {out}");
    assert!(evs.iter().any(|e| matches!(e, TerminalEvent::Exit { code: Some(5) })), "{evs:?}");

    // 5. Jump host: tunnel through the same server to itself.
    let (h4, jump) =
        ssh::connect(&db, target(&server, "id_plain", None), Some(target(&server, "id_plain", None))).await.unwrap();
    assert!(jump.is_some());
    let (_, out) = ssh::exec(&h4, "echo via-bastion", 64).await.unwrap();
    assert_eq!(out.trim(), "via-bastion");

    // 6. A changed host key is refused (possible MITM).
    let db2 = Db::open_memory().await.unwrap();
    db2.trust_host_key(&nexterm_lib::models::HostKeyPrompt {
        host: "127.0.0.1".into(),
        port: server.port,
        key_type: "ssh-ed25519".into(),
        fingerprint: "SHA256:forged".into(),
        public_key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIForgedKeyForgedKeyForgedKeyForgedKey00".into(),
    })
    .await
    .unwrap();
    match ssh::connect(&db2, target(&server, "id_plain", None), None).await {
        Err(AppError::HostKeyMismatch(_)) => {}
        Err(e) => panic!("expected host key mismatch, got {e}"),
        Ok(_) => panic!("connection with a changed host key must be refused"),
    }

    // 7. Wrong user key is rejected with a clear message.
    keygen(&find("ssh-keygen", &[]).unwrap(), &server.dir.path().join("id_other"), "");
    let err = match ssh::connect(&db, target(&server, "id_other", None), None).await {
        Err(e) => e.to_string(),
        Ok(_) => panic!("unauthorized key accepted"),
    };
    assert!(err.contains("rejected"), "{err}");
}

/// Multi-hop ProxyJump: reach target B through jump A over a real 2-hop chain.
/// Every hop's host key is verified independently, and a forged key on a hop
/// is refused.
#[tokio::test(flavor = "multi_thread")]
async fn two_hop_chain_end_to_end() {
    let (Some(server_a), Some(server_b)) = (start_sshd(), start_sshd()) else {
        eprintln!("sshd not available — skipping 2-hop chain test");
        return;
    };
    let db = Db::open_memory().await.unwrap();
    // Each hop's host key is trusted on its own (A and B listen on different ports).
    trust_first(&db, &server_a).await;
    trust_first(&db, &server_b).await;

    // Target is B, reached through the single jump A.
    let (h, keep) =
        ssh::connect_chain(&db, target(&server_b, "id_plain", None), vec![target(&server_a, "id_plain", None)])
            .await
            .unwrap();
    assert_eq!(keep.len(), 1, "exactly one hop handle is kept alive");
    let (code, out) = ssh::exec(&h, "echo two-hop-ok", 64).await.unwrap();
    assert_eq!(code, Some(0));
    assert_eq!(out.trim(), "two-hop-ok");
    let _ = h.disconnect(russh::Disconnect::ByApplication, "", "en").await;
    for j in keep {
        let _ = j.disconnect(russh::Disconnect::ByApplication, "", "en").await;
    }

    // A forged host key on hop 1 (the bastion) is refused: the chain dials A
    // first, so its key is checked before anything is tunnelled to B.
    let db2 = Db::open_memory().await.unwrap();
    trust_first(&db2, &server_b).await;
    db2.trust_host_key(&nexterm_lib::models::HostKeyPrompt {
        host: "127.0.0.1".into(),
        port: server_a.port,
        key_type: "ssh-ed25519".into(),
        fingerprint: "SHA256:forged".into(),
        public_key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIForgedKeyForgedKeyForgedKeyForgedKey00".into(),
    })
    .await
    .unwrap();
    match ssh::connect_chain(&db2, target(&server_b, "id_plain", None), vec![target(&server_a, "id_plain", None)]).await
    {
        Err(AppError::HostKeyMismatch(_)) => {}
        Err(e) => panic!("expected a host key mismatch on the bastion, got {e}"),
        Ok(_) => panic!("a forged host key on a hop must be refused"),
    }
}

/// Zlib transport compression (russh `flate2` feature) negotiates against a
/// real server and carries a command through end to end.
#[tokio::test(flavor = "multi_thread")]
async fn compression_end_to_end() {
    let Some(server) = start_sshd() else {
        eprintln!("sshd not available — skipping compression test");
        return;
    };
    let db = Db::open_memory().await.unwrap();
    trust_first(&db, &server).await;
    let mut t = target(&server, "id_plain", None);
    t.compression = true;
    let (h, _) = ssh::connect(&db, t, None).await.unwrap();
    let (code, out) = ssh::exec(&h, "echo compressed-ok", 64).await.unwrap();
    assert_eq!(code, Some(0));
    assert_eq!(out.trim(), "compressed-ok");
}

#[tokio::test(flavor = "multi_thread")]
async fn sftp_end_to_end() {
    use nexterm_lib::sftp::{RemoteConn, SftpConn};
    use nexterm_lib::transfer::{ConflictPolicy, Direction, TransferManager, TransferStatus};

    let Some(server) = start_sshd() else {
        eprintln!("sshd not available — skipping SFTP integration test");
        return;
    };
    let db = Db::open_memory().await.unwrap();
    trust_first(&db, &server).await;
    let (h, _) = ssh::connect(&db, target(&server, "id_plain", None), None).await.unwrap();
    let conn = SftpConn::open("c1".into(), "s1".into(), "test".into(), h, Vec::new()).await.unwrap();
    let conn = std::sync::Arc::new(conn);
    // The transfer queue drives either protocol through `RemoteConn`.
    let rconn = std::sync::Arc::new(RemoteConn::Sftp(conn.clone()));

    let remote = tempfile::tempdir().unwrap();
    let rdir = remote.path().to_string_lossy().into_owned();

    // Directory operations.
    conn.mkdir(&rdir, "sub").await.unwrap();
    assert!(conn.mkdir(&rdir, "sub").await.is_err(), "mkdir must not succeed twice");
    let f = conn.create_file(&rdir, "a.txt").await.unwrap();
    assert!(conn.create_file(&rdir, "a.txt").await.is_err(), "create must never truncate an existing file");
    assert!(conn.mkdir(&rdir, "../escape").await.is_err());
    conn.write_text(&f.path, b"hello\n").await.unwrap();
    let (data, entry) = conn.read_text(&f.path, 1024).await.unwrap();
    assert_eq!(data, b"hello\n");
    assert_eq!(entry.size, 6);
    conn.chmod(&f.path, 0o640, false).await.unwrap();
    assert_eq!(conn.stat(&f.path).await.unwrap().permissions, Some(0o640));
    let listing = conn.list(&rdir).await.unwrap();
    let mut names: Vec<_> = listing.entries.iter().map(|e| e.name.clone()).collect();
    names.sort();
    assert_eq!(names, vec!["a.txt", "sub"]);
    let renamed = conn.rename(&f.path, Some(&format!("{rdir}/sub")), "b.txt").await.unwrap();
    assert!(renamed.path.ends_with("sub/b.txt"));
    conn.copy(&format!("{rdir}/sub"), &rdir).await.expect_err("copy onto itself must conflict");

    // Drag out: files are staged locally under safe names; folders are refused.
    {
        use nexterm_lib::dragout;
        let root = tempfile::tempdir().unwrap();
        conn.write_text(&renamed.path, b"hello\n").await.unwrap();
        let odd = conn.create_file(&rdir, "CON.txt").await.unwrap();
        let files = dragout::stage(&conn, root.path(), "d1", &[renamed.path.clone(), odd.path.clone()]).await.unwrap();
        let names: Vec<_> = files.iter().map(|p| p.file_name().unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!(names, vec!["b.txt", "_CON.txt"]);
        assert_eq!(std::fs::read(&files[0]).unwrap(), b"hello\n");
        assert_eq!(dragout::staged_files(root.path(), "d1").unwrap().len(), 2);
        assert!(dragout::stage(&conn, root.path(), "d2", &[format!("{rdir}/sub")]).await.is_err());
        assert!(dragout::staged_files(root.path(), "d2").is_err());
        assert!(dragout::stage(&conn, root.path(), "../x", std::slice::from_ref(&renamed.path)).await.is_err());
        conn.remove(&odd.path).await.unwrap();
    }

    // Transfers: upload a folder, download it back, check contents.
    let local = tempfile::tempdir().unwrap();
    let src = local.path().join("payload");
    std::fs::create_dir_all(src.join("nested")).unwrap();
    let big: Vec<u8> = (0..1_500_000u32).map(|i| (i % 251) as u8).collect();
    std::fs::write(src.join("big.bin"), &big).unwrap();
    std::fs::write(src.join("nested/small.txt"), b"small").unwrap();

    let tm = TransferManager::new(None);
    let wait = |tm: &TransferManager, ids: &[String]| {
        let tm = tm.clone();
        let ids = ids.to_vec();
        async move {
            let deadline = Instant::now() + Duration::from_secs(30);
            loop {
                let all = tm.list();
                let done: Vec<_> = all
                    .iter()
                    .filter(|t| ids.contains(&t.id))
                    .filter(|t| !matches!(t.status, TransferStatus::Queued | TransferStatus::Running))
                    .cloned()
                    .collect();
                if done.len() == ids.len() {
                    return done;
                }
                assert!(Instant::now() < deadline, "transfer timed out: {all:?}");
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
    };

    let ids = tm
        .enqueue(
            rconn.clone(),
            Direction::Upload,
            vec![src.to_string_lossy().into_owned()],
            rdir.clone(),
            ConflictPolicy::Skip,
            false,
        )
        .unwrap();
    let done = wait(&tm, &ids).await;
    assert_eq!(done[0].status, TransferStatus::Completed, "{:?}", done[0].error);
    assert_eq!(done[0].files_done, 2);
    assert_eq!(done[0].transferred_bytes, big.len() as u64 + 5);
    assert_eq!(std::fs::read(remote.path().join("payload/big.bin")).unwrap(), big);
    assert!(!remote.path().join("payload/big.bin.nxpart").exists());

    // Same upload with "skip": nothing is rewritten.
    let ids = tm
        .enqueue(
            rconn.clone(),
            Direction::Upload,
            vec![src.to_string_lossy().into_owned()],
            rdir.clone(),
            ConflictPolicy::Skip,
            false,
        )
        .unwrap();
    let done = wait(&tm, &ids).await;
    assert_eq!(done[0].files_skipped, 2);

    // "rename": a second copy appears next to the first.
    let ids = tm
        .enqueue(
            rconn.clone(),
            Direction::Upload,
            vec![src.join("big.bin").to_string_lossy().into_owned()],
            format!("{rdir}/payload"),
            ConflictPolicy::Rename,
            false,
        )
        .unwrap();
    let done = wait(&tm, &ids).await;
    assert!(done[0].destination.ends_with("big (1).bin"), "{}", done[0].destination);
    assert_eq!(std::fs::read(remote.path().join("payload/big (1).bin")).unwrap(), big);

    // Download back.
    let dl = tempfile::tempdir().unwrap();
    let ids = tm
        .enqueue(
            rconn.clone(),
            Direction::Download,
            vec![format!("{rdir}/payload")],
            dl.path().to_string_lossy().into_owned(),
            ConflictPolicy::Replace,
            false,
        )
        .unwrap();
    let done = wait(&tm, &ids).await;
    assert_eq!(done[0].status, TransferStatus::Completed, "{:?}", done[0].error);
    assert_eq!(std::fs::read(dl.path().join("payload/big.bin")).unwrap(), big);
    assert_eq!(std::fs::read(dl.path().join("payload/nested/small.txt")).unwrap(), b"small");

    // Recursive delete.
    conn.remove(&format!("{rdir}/payload")).await.unwrap();
    assert!(!remote.path().join("payload").exists());
    conn.close().await;
}

/// Local SHA-256 of a file, lowercase hex (mirrors the engine's hashing).
fn sha256_file(path: &std::path::Path) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(std::fs::read(path).unwrap());
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// Waits for the given transfer ids to leave the active states.
async fn wait_transfers(
    tm: &nexterm_lib::transfer::TransferManager,
    ids: &[String],
) -> Vec<nexterm_lib::transfer::TransferInfo> {
    use nexterm_lib::transfer::TransferStatus;
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let done: Vec<_> = tm
            .list()
            .into_iter()
            .filter(|t| ids.contains(&t.id) && !matches!(t.status, TransferStatus::Queued | TransferStatus::Running))
            .collect();
        if done.len() == ids.len() {
            return done;
        }
        assert!(Instant::now() < deadline, "transfer timed out");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// Post-transfer SHA-256 verification: a clean upload verifies, and a corrupted
/// remote copy is detected as a mismatch through the real remote hashing path.
#[tokio::test(flavor = "multi_thread")]
async fn sftp_verify_checksum_end_to_end() {
    use nexterm_lib::sftp::{RemoteConn, SftpConn};
    use nexterm_lib::transfer::{checksums_match, ConflictPolicy, Direction, TransferManager, TransferStatus};

    let Some(server) = start_sshd() else {
        eprintln!("sshd not available — skipping SFTP verify test");
        return;
    };
    let db = Db::open_memory().await.unwrap();
    trust_first(&db, &server).await;
    let (h, _) = ssh::connect(&db, target(&server, "id_plain", None), None).await.unwrap();
    let conn =
        std::sync::Arc::new(SftpConn::open("c1".into(), "s1".into(), "verify".into(), h, Vec::new()).await.unwrap());
    let rconn = std::sync::Arc::new(RemoteConn::Sftp(conn.clone()));

    let remote = tempfile::tempdir().unwrap();
    let rdir = remote.path().to_string_lossy().into_owned();
    let local = tempfile::tempdir().unwrap();
    let file = local.path().join("report.bin");
    let payload: Vec<u8> = (0..300_000u32).map(|i| (i * 7 % 253) as u8).collect();
    std::fs::write(&file, &payload).unwrap();

    // 1. Upload with verification on: completes and is marked verified.
    let tm = TransferManager::new(None);
    let ids = tm
        .enqueue(
            rconn.clone(),
            Direction::Upload,
            vec![file.to_string_lossy().into_owned()],
            rdir.clone(),
            ConflictPolicy::Replace,
            true,
        )
        .unwrap();
    let done = wait_transfers(&tm, &ids).await;
    assert_eq!(done[0].status, TransferStatus::Completed, "{:?}", done[0].error);
    assert_eq!(done[0].verified, Some(true), "a matching upload must be marked verified");

    // 2. The server's own hash matches the local file's hash.
    let remote_path = format!("{rdir}/report.bin");
    let remote_hash = conn.remote_sha256(&remote_path).await.unwrap();
    assert_eq!(remote_hash, sha256_file(&file), "remote hash must match the local file");
    assert_eq!(remote_hash.len(), 64);

    // 3. Corrupt the remote copy: its hash no longer matches — detectable.
    conn.write_text(&remote_path, b"corrupted contents").await.unwrap();
    let corrupted_hash = conn.remote_sha256(&remote_path).await.unwrap();
    assert!(!checksums_match(&corrupted_hash, &sha256_file(&file)), "corruption must be detected as a mismatch");

    conn.close().await;
}

/// One-way directory sync: plan then run, idempotent second run, size-based
/// update, and opt-in extraneous deletion.
#[tokio::test(flavor = "multi_thread")]
async fn sftp_sync_end_to_end() {
    use nexterm_lib::sftp::{RemoteConn, SftpConn};
    use nexterm_lib::transfer::{Direction, TransferManager, TransferStatus};

    let Some(server) = start_sshd() else {
        eprintln!("sshd not available — skipping SFTP sync test");
        return;
    };
    let db = Db::open_memory().await.unwrap();
    trust_first(&db, &server).await;
    let (h, _) = ssh::connect(&db, target(&server, "id_plain", None), None).await.unwrap();
    let conn =
        std::sync::Arc::new(SftpConn::open("c1".into(), "s1".into(), "sync".into(), h, Vec::new()).await.unwrap());
    let rconn = std::sync::Arc::new(RemoteConn::Sftp(conn.clone()));
    let tm = TransferManager::new(None);

    // Local source tree: a.txt and sub/b.txt.
    let local = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(local.path().join("sub")).unwrap();
    std::fs::write(local.path().join("a.txt"), b"alpha").unwrap();
    std::fs::write(local.path().join("sub/b.txt"), b"bravo").unwrap();
    let ldir = local.path().to_string_lossy().into_owned();

    let remote = tempfile::tempdir().unwrap();
    let rdir = remote.path().to_string_lossy().into_owned();

    // 1. First plan: both files are new copies, nothing extraneous.
    let plan = tm.sync_plan(rconn.clone(), Direction::Upload, ldir.clone(), rdir.clone(), 2).await.unwrap();
    assert_eq!((plan.to_copy, plan.to_update, plan.extraneous), (2, 0, 0));

    // 2. Run it: one transfer copies both files into place.
    let res = tm.sync_run(rconn.clone(), Direction::Upload, ldir.clone(), rdir.clone(), false, 2).await.unwrap();
    assert_eq!(res.to_copy, 2);
    let done = wait_transfers(&tm, &res.transfer_ids).await;
    assert_eq!(done[0].status, TransferStatus::Completed, "{:?}", done[0].error);
    assert_eq!(std::fs::read(remote.path().join("a.txt")).unwrap(), b"alpha");
    assert_eq!(std::fs::read(remote.path().join("sub/b.txt")).unwrap(), b"bravo");

    // 3. Second run with no changes: nothing to do, no transfer started.
    let res = tm.sync_run(rconn.clone(), Direction::Upload, ldir.clone(), rdir.clone(), false, 2).await.unwrap();
    assert_eq!((res.to_copy, res.to_update), (0, 0));
    assert!(res.transfer_ids.is_empty(), "an identical tree must not start a transfer");

    // 4. Change a file's size: it is planned as an update and re-copied.
    std::fs::write(local.path().join("a.txt"), b"alpha-extended").unwrap();
    let plan = tm.sync_plan(rconn.clone(), Direction::Upload, ldir.clone(), rdir.clone(), 2).await.unwrap();
    assert_eq!((plan.to_copy, plan.to_update), (0, 1));
    let res = tm.sync_run(rconn.clone(), Direction::Upload, ldir.clone(), rdir.clone(), false, 2).await.unwrap();
    wait_transfers(&tm, &res.transfer_ids).await;
    assert_eq!(std::fs::read(remote.path().join("a.txt")).unwrap(), b"alpha-extended");

    // 5. Extraneous file on the destination: left alone by default, removed with
    //    delete_extraneous. The source files are never touched.
    std::fs::write(remote.path().join("stale.txt"), b"old").unwrap();
    let plan = tm.sync_plan(rconn.clone(), Direction::Upload, ldir.clone(), rdir.clone(), 2).await.unwrap();
    assert_eq!(plan.extraneous, 1);
    // Safe default: no deletion.
    let res = tm.sync_run(rconn.clone(), Direction::Upload, ldir.clone(), rdir.clone(), false, 2).await.unwrap();
    assert_eq!(res.deleted, 0);
    assert!(remote.path().join("stale.txt").exists(), "safe mirror must not delete by default");
    // Opt in: the extraneous file is removed, the mirrored files remain.
    let res = tm.sync_run(rconn.clone(), Direction::Upload, ldir.clone(), rdir.clone(), true, 2).await.unwrap();
    assert_eq!(res.deleted, 1);
    assert!(!remote.path().join("stale.txt").exists());
    assert!(remote.path().join("a.txt").exists() && remote.path().join("sub/b.txt").exists());

    conn.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn tunnels_end_to_end() {
    use nexterm_lib::models::{Tunnel, TunnelKind};
    use nexterm_lib::ssh::ForwardMap;
    use nexterm_lib::tunnels::{TunnelManager, TunnelState};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let Some(server) = start_sshd() else {
        eprintln!("sshd not available — skipping tunnel integration test");
        return;
    };
    let db = Db::open_memory().await.unwrap();
    trust_first(&db, &server).await;

    // A local echo service stands in for "MySQL on the server".
    let echo = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let echo_port = echo.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let (mut s, _) = echo.accept().await.unwrap();
            tokio::spawn(async move {
                let mut buf = [0u8; 1024];
                while let Ok(n) = s.read(&mut buf).await {
                    if n == 0 || s.write_all(&buf[..n]).await.is_err() {
                        break;
                    }
                }
            });
        }
    });
    let free_port = || std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let tunnel = |id: &str, kind, bind_port, target_port: Option<u16>| Tunnel {
        id: id.into(),
        name: id.into(),
        session_id: "s".into(),
        kind,
        bind_address: "127.0.0.1".into(),
        bind_port,
        target_host: target_port.map(|_| "127.0.0.1".into()),
        target_port,
        auto_start: false,
        created_at: String::new(),
        updated_at: String::new(),
    };
    async fn roundtrip(port: u16, msg: &[u8]) -> Vec<u8> {
        let mut c = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        c.write_all(msg).await.unwrap();
        let mut buf = vec![0u8; msg.len()];
        c.read_exact(&mut buf).await.unwrap();
        buf
    }
    let tm = TunnelManager::default();

    // 1. Local forward.
    let lport = free_port();
    let t = tunnel("local", TunnelKind::Local, lport, Some(echo_port));
    let listener = TunnelManager::bind_local(&t).await.unwrap();
    // Port conflict is reported clearly.
    let clash = TunnelManager::bind_local(&t).await;
    assert!(matches!(clash, Err(AppError::Conflict(_))), "{:?}", clash.err());
    let (h, _) = ssh::connect(&db, target(&server, "id_plain", None), None).await.unwrap();
    tm.start(t, Some(listener), h, Vec::new(), ForwardMap::default(), None).await.unwrap();
    assert_eq!(roundtrip(lport, b"hello-local").await, b"hello-local");

    // 2. Dynamic SOCKS5.
    let sport = free_port();
    let t = tunnel("socks", TunnelKind::Dynamic, sport, None);
    let listener = TunnelManager::bind_local(&t).await.unwrap();
    let (h, _) = ssh::connect(&db, target(&server, "id_plain", None), None).await.unwrap();
    tm.start(t, Some(listener), h, Vec::new(), ForwardMap::default(), None).await.unwrap();
    let mut c = tokio::net::TcpStream::connect(("127.0.0.1", sport)).await.unwrap();
    c.write_all(&[5, 1, 0]).await.unwrap();
    let mut r = [0u8; 2];
    c.read_exact(&mut r).await.unwrap();
    assert_eq!(r, [5, 0]);
    let mut req = vec![5, 1, 0, 3, 9];
    req.extend_from_slice(b"127.0.0.1");
    req.extend_from_slice(&echo_port.to_be_bytes());
    c.write_all(&req).await.unwrap();
    let mut rep = [0u8; 10];
    c.read_exact(&mut rep).await.unwrap();
    assert_eq!(rep[1], 0, "SOCKS CONNECT must succeed");
    c.write_all(b"via-socks").await.unwrap();
    let mut buf = [0u8; 9];
    c.read_exact(&mut buf).await.unwrap();
    assert_eq!(&buf, b"via-socks");

    // 3. Remote forward: the server listens, connections reach our echo service.
    let rport = free_port();
    let t = tunnel("remote", TunnelKind::Remote, rport, Some(echo_port));
    let forwards = ForwardMap::default();
    let (h, _) =
        ssh::connect_with_forwards(&db, target(&server, "id_plain", None), None, forwards.clone()).await.unwrap();
    tm.start(t, None, h, Vec::new(), forwards, None).await.unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(roundtrip(rport, b"hello-remote").await, b"hello-remote");

    let st = tm.statuses();
    assert_eq!(st.iter().filter(|s| s.state == TunnelState::Running).count(), 3);
    assert!(st.iter().find(|s| s.id == "local").unwrap().total_connections >= 1);

    // Stopping releases the local port.
    tm.stop("local");
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(tokio::net::TcpListener::bind(("127.0.0.1", lport)).await.is_ok());
    tm.stop_all();
}

/// Auto-reconnect: a local forward against a real sshd recovers when the server
/// dies and comes back, and a user stop is never resurrected.
#[tokio::test(flavor = "multi_thread")]
async fn tunnel_auto_reconnect_end_to_end() {
    use nexterm_lib::models::{Tunnel, TunnelKind};
    use nexterm_lib::ssh::ForwardMap;
    use nexterm_lib::tunnels::{ReconnectCtx, TunnelManager, TunnelState};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let Some(mut server) = start_sshd() else {
        eprintln!("sshd not available — skipping tunnel reconnect test");
        return;
    };
    let db = Db::open_memory().await.unwrap();
    trust_first(&db, &server).await;

    // A local echo service standing in for a server-reachable TCP service.
    let echo = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let echo_port = echo.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let Ok((mut s, _)) = echo.accept().await else { break };
            tokio::spawn(async move {
                let mut buf = [0u8; 1024];
                while let Ok(n) = s.read(&mut buf).await {
                    if n == 0 || s.write_all(&buf[..n]).await.is_err() {
                        break;
                    }
                }
            });
        }
    });

    async fn roundtrip(port: u16, msg: &[u8]) -> Option<Vec<u8>> {
        let mut c = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.ok()?;
        c.write_all(msg).await.ok()?;
        let mut buf = vec![0u8; msg.len()];
        c.read_exact(&mut buf).await.ok()?;
        Some(buf)
    }
    // Polls the manager until the tunnel reaches a state the predicate accepts.
    async fn wait_state(tm: &TunnelManager, id: &str, secs: u64, want: impl Fn(TunnelState) -> bool) -> bool {
        let deadline = Instant::now() + Duration::from_secs(secs);
        loop {
            if tm.statuses().iter().find(|s| s.id == id).map(|s| want(s.state)).unwrap_or(false) {
                return true;
            }
            if Instant::now() > deadline {
                return false;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    let free_port = || std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let lport = free_port();
    let t = Tunnel {
        id: "reconnect".into(),
        name: "reconnect".into(),
        session_id: "s".into(),
        kind: TunnelKind::Local,
        bind_address: "127.0.0.1".into(),
        bind_port: lport,
        target_host: Some("127.0.0.1".into()),
        target_port: Some(echo_port),
        auto_start: false,
        created_at: String::new(),
        updated_at: String::new(),
    };

    // Short keepalive so a dead server is detected within a few seconds.
    let mut tgt = target(&server, "id_plain", None);
    tgt.keepalive = Some(Duration::from_secs(1));

    let listener = TunnelManager::bind_local(&t).await.unwrap();
    let forwards = ForwardMap::default();
    let (h, jumps) = ssh::connect_chain_with_forwards(&db, tgt.clone(), Vec::new(), forwards.clone()).await.unwrap();
    let ctx = ReconnectCtx { db: db.clone(), target: tgt.clone(), jumps: Vec::new() };
    let tm = TunnelManager::default();
    tm.start(t.clone(), Some(listener), h, jumps, forwards, Some(ctx)).await.unwrap();

    // 1. The tunnel forwards before any disruption.
    assert_eq!(roundtrip(lport, b"before").await.as_deref(), Some(&b"before"[..]));

    // 2. Kill the server (whole group): the tunnel must notice and reconnect.
    server.kill_now();
    assert!(
        wait_state(&tm, &t.id, 30, |s| s == TunnelState::Reconnecting).await,
        "tunnel did not enter reconnecting after the server died"
    );

    // 3. Bring the server back on the same port: the tunnel recovers to running
    //    and forwards again (budget is 1+2+4+8+16 s, so recovery fits well inside).
    server.respawn();
    assert!(
        wait_state(&tm, &t.id, 60, |s| s == TunnelState::Running).await,
        "tunnel did not recover to running after the server returned"
    );
    assert_eq!(
        roundtrip(lport, b"after").await.as_deref(),
        Some(&b"after"[..]),
        "tunnel did not forward after recovery"
    );

    // 4. A user stop must never resurrect the tunnel, even if the server dies.
    tm.stop(&t.id);
    assert!(wait_state(&tm, &t.id, 5, |s| s == TunnelState::Stopped).await, "stop did not take effect");
    tokio::time::sleep(Duration::from_millis(300)).await;
    server.kill_now();
    tokio::time::sleep(Duration::from_secs(4)).await;
    let state = tm.statuses().iter().find(|s| s.id == t.id).map(|s| s.state);
    assert_eq!(state, Some(TunnelState::Stopped), "a user-stopped tunnel must not reconnect");

    tm.stop_all();
}

/// Telnet against a scripted server: option negotiation, terminal type,
/// window size, data in both directions.
#[tokio::test]
async fn telnet_end_to_end() {
    use nexterm_lib::terminal::{telnet, TermInput, TerminalEvent};
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let (mut s, _) = listener.accept().await.unwrap();
        // DO TTYPE, DO NAWS, WILL ECHO
        s.write_all(&[255, 253, 24, 255, 253, 31, 255, 251, 1]).await.unwrap();
        let mut got = Vec::new();
        let mut buf = [0u8; 256];
        while !got.windows(3).any(|w| w == [255, 253, 1]) {
            let n = s.read(&mut buf).await.unwrap();
            got.extend_from_slice(&buf[..n]);
        }
        // TTYPE SEND
        s.write_all(&[255, 250, 24, 1, 255, 240]).await.unwrap();
        s.write_all(b"login: ").await.unwrap();
        let mut rest = Vec::new();
        while !rest.windows(5).any(|w| w == b"admin") || !rest.windows(5).any(|w| w == b"xterm") {
            let n = s.read(&mut buf).await.unwrap();
            rest.extend_from_slice(&buf[..n]);
        }
        (got, rest)
    });

    let sock = tokio::net::TcpStream::connect(addr).await.unwrap();
    let out = Arc::new(Mutex::new(String::new()));
    let o = out.clone();
    let tx = telnet::start(
        sock,
        "xterm-256color".into(),
        120,
        40,
        Arc::new(move |e| {
            if let TerminalEvent::Data { data } = e {
                o.lock().unwrap().push_str(&data);
            }
        }),
    );
    for _ in 0..50 {
        if out.lock().unwrap().contains("login: ") {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(out.lock().unwrap().as_str(), "login: ");
    tx.send(TermInput::Data(b"admin\r".to_vec())).unwrap();
    let (got, rest) = tokio::time::timeout(std::time::Duration::from_secs(5), server).await.unwrap().unwrap();
    // WILL TTYPE, WILL NAWS + size 120x40, DO ECHO
    assert!(got.windows(3).any(|w| w == [255, 251, 24]));
    assert!(got.windows(9).any(|w| w == [255, 250, 31, 0, 120, 0, 40, 255, 240]));
    assert!(got.windows(3).any(|w| w == [255, 253, 1]));
    assert!(rest.windows(14).any(|w| w == b"xterm-256color"));
    assert!(rest.windows(7).any(|w| w == b"admin\r\0"));
    tx.send(TermInput::Close).unwrap();
}

/// Monitoring probe against a real Linux host over SSH: values come from the
/// server, CPU usage only appears from the second sample.
#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread")]
async fn monitoring_end_to_end() {
    use nexterm_lib::monitoring::{MonitorEvent, MonitorManager};
    use std::sync::{Arc, Mutex};

    let Some(server) = start_sshd() else {
        eprintln!("sshd not available — skipping monitoring integration test");
        return;
    };
    let db = Db::open_memory().await.unwrap();
    trust_first(&db, &server).await;
    let (h, _) = ssh::connect(&db, target(&server, "id_plain", None), None).await.unwrap();
    let mgr = MonitorManager::default();
    let events = Arc::new(Mutex::new(Vec::new()));
    let ev = events.clone();
    mgr.start("m1".into(), "s1".into(), h, Vec::new(), Duration::from_millis(300), move |e| ev.lock().unwrap().push(e));
    for _ in 0..100 {
        if events.lock().unwrap().iter().filter(|e| matches!(e, MonitorEvent::Sample { .. })).count() >= 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let samples: Vec<_> = events
        .lock()
        .unwrap()
        .iter()
        .filter_map(|e| if let MonitorEvent::Sample { sample } = e { Some(sample.clone()) } else { None })
        .collect();
    assert!(samples.len() >= 2, "events: {:?}", events.lock().unwrap());
    let (a, b) = (&samples[0], &samples[1]);
    assert!(a.cpu_percent.is_none());
    assert!(b.cpu_percent.is_some_and(|c| (0.0..=100.0).contains(&c)));
    assert!(a.mem_total_kb > 0 && a.mem_available_kb <= a.mem_total_kb);
    assert!(a.cpus >= 1);
    assert!(!a.hostname.is_empty() && !a.kernel.is_empty());
    assert!(a.uptime_secs > 0);
    assert!(!a.processes.is_empty());
    assert_eq!(mgr.summaries().len(), 1);
    assert!(mgr.stop("m1"));
    for _ in 0..50 {
        if events.lock().unwrap().iter().any(|e| matches!(e, MonitorEvent::Stopped)) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(events.lock().unwrap().iter().any(|e| matches!(e, MonitorEvent::Stopped)));
    assert!(mgr.summaries().is_empty());
}

/// Runs a shell command in a fresh PTY shell and returns its output.
async fn shell_output(handle: ssh::SshHandle, agent: bool, command: &str) -> String {
    shell_output_x11(handle, agent, None, command).await
}

async fn shell_output_x11(
    handle: ssh::SshHandle,
    agent: bool,
    x11: Option<Arc<ssh::x11::X11Forward>>,
    command: &str,
) -> String {
    let events = Arc::new(Mutex::new(Vec::<TerminalEvent>::new()));
    let ev = events.clone();
    let sink: OutputSink = Arc::new(move |e| ev.lock().unwrap().push(e));
    let opts = ShellOptions {
        term: "dumb".into(),
        cols: 200,
        rows: 24,
        env: vec![],
        startup_command: None,
        agent_forwarding: agent,
        x11,
    };
    let tx = ssh::start_shell(Arc::new(handle), Vec::new(), opts, sink).await.unwrap();
    tx.send(TermInput::Data(format!("{command}; exit\n").into_bytes())).unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    while !events.lock().unwrap().iter().any(|e| matches!(e, TerminalEvent::Exit { .. })) && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let evs = events.lock().unwrap();
    evs.iter().filter_map(|e| if let TerminalEvent::Data { data } = e { Some(data.clone()) } else { None }).collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn agent_forwarding_end_to_end() {
    let (Some(server), Some(agent_bin), Some(add)) = (start_sshd(), find("ssh-agent", &[]), find("ssh-add", &[]))
    else {
        eprintln!("sshd/ssh-agent not available — skipping agent forwarding test");
        return;
    };
    let sock = server.dir.path().join("agent.sock");
    struct KillOnDrop(std::process::Child);
    impl Drop for KillOnDrop {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let _agent = KillOnDrop(
        Command::new(agent_bin)
            .arg("-D")
            .arg("-a")
            .arg(&sock)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    while !sock.exists() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    let added = Command::new(add)
        .arg(server.dir.path().join("id_plain"))
        .env("SSH_AUTH_SOCK", &sock)
        .stderr(Stdio::null())
        .status()
        .unwrap();
    assert!(added.success());
    // No other test in this binary reads SSH_AUTH_SOCK.
    std::env::set_var("SSH_AUTH_SOCK", &sock);

    let db = Db::open_memory().await.unwrap();
    trust_first(&db, &server).await;
    // `ssh-add -L` run on the server lists the local agent's keys only when forwarded.
    // The markers must not appear in the echoed command line itself.
    let probe = "ssh-add -L >/dev/null 2>&1; echo AGENT-RC=$?";

    let mut t = target(&server, "id_plain", None);
    t.agent_forwarding = true;
    let (h, _) = ssh::connect(&db, t, None).await.unwrap();
    let out = shell_output(h, true, probe).await;
    assert!(out.contains("AGENT-RC=0"), "agent was not forwarded: {out}");

    // Not enabled for the session: the server never reaches the agent.
    let (h, _) = ssh::connect(&db, target(&server, "id_plain", None), None).await.unwrap();
    let out = shell_output(h, true, probe).await;
    assert!(out.contains("AGENT-RC=") && !out.contains("AGENT-RC=0"), "agent channel must be refused: {out}");
}

fn rss_kib() -> Option<u64> {
    let s = std::fs::read_to_string("/proc/self/status").ok()?;
    s.lines().find(|l| l.starts_with("VmRSS:"))?.split_whitespace().nth(1)?.parse().ok()
}

/// Performance check for the "20+ simultaneous SSH connections" design target.
/// Not part of the normal suite: run with
/// `cargo test --release --test ssh perf_concurrent_shells -- --ignored --nocapture`.
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn perf_concurrent_shells() {
    let Some(server) = start_sshd() else {
        eprintln!("sshd not available — skipping");
        return;
    };
    let db = Db::open_memory().await.unwrap();
    trust_first(&db, &server).await;
    let n: usize = std::env::var("NEXTERM_PERF_CONNECTIONS").ok().and_then(|v| v.parse().ok()).unwrap_or(25);
    let rss_before = rss_kib();
    let started = Instant::now();
    let mut tasks = Vec::new();
    for i in 0..n {
        let db = db.clone();
        let t = target(&server, "id_plain", None);
        tasks.push(tokio::spawn(async move {
            let t0 = Instant::now();
            let (h, _) = ssh::connect(&db, t, None).await.unwrap();
            let connected = t0.elapsed();
            let events = Arc::new(Mutex::new(Vec::<TerminalEvent>::new()));
            let ev = events.clone();
            let sink: OutputSink = Arc::new(move |e| ev.lock().unwrap().push(e));
            let opts = ShellOptions {
                term: "dumb".into(),
                cols: 120,
                rows: 30,
                env: vec![],
                startup_command: None,
                agent_forwarding: false,
                x11: None,
            };
            let tx = ssh::start_shell(Arc::new(h), Vec::new(), opts, sink).await.unwrap();
            tx.send(TermInput::Data(format!("echo PERF-$(( {i} + 1000 ))\n").into_bytes())).unwrap();
            let marker = format!("PERF-{}", i + 1000);
            let deadline = Instant::now() + Duration::from_secs(30);
            loop {
                let got = events.lock().unwrap().iter().any(|e| match e {
                    TerminalEvent::Data { data } => data.contains(&marker),
                    _ => false,
                });
                if got || Instant::now() > deadline {
                    assert!(got, "shell {i} never answered");
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            (connected, t0.elapsed(), tx)
        }));
    }
    let mut results = Vec::new();
    for t in tasks {
        results.push(t.await.unwrap());
    }
    let total = started.elapsed();
    let rss_open = rss_kib();
    let mut connect: Vec<_> = results.iter().map(|r| r.0.as_millis()).collect();
    let mut ready: Vec<_> = results.iter().map(|r| r.1.as_millis()).collect();
    connect.sort();
    ready.sort();
    eprintln!(
        "PERF {n} concurrent SSH shells: all ready in {} ms; connect p50 {} ms / max {} ms; \
         first output p50 {} ms / max {} ms; RSS {:?} KiB -> {:?} KiB",
        total.as_millis(),
        connect[n / 2],
        connect[n - 1],
        ready[n / 2],
        ready[n - 1],
        rss_before,
        rss_open
    );
    for (_, _, tx) in results {
        let _ = tx.send(TermInput::Data(b"exit\n".to_vec()));
    }
}

/// The status bar samples over the terminal's own connection and leaves it open.
#[tokio::test(flavor = "multi_thread")]
async fn status_bar_monitor_shares_the_connection() {
    use nexterm_lib::monitoring::{MonitorEvent, MonitorManager};
    if !cfg!(target_os = "linux") {
        return; // the probe reads /proc
    }
    let Some(server) = start_sshd() else {
        eprintln!("sshd not available — skipping");
        return;
    };
    let db = Db::open_memory().await.unwrap();
    trust_first(&db, &server).await;
    let (h, _) = ssh::connect(&db, target(&server, "id_plain", None), None).await.unwrap();
    let handle = Arc::new(h);
    let events = Arc::new(Mutex::new(Vec::<MonitorEvent>::new()));
    let ev = events.clone();
    let mgr = MonitorManager::default();
    mgr.start_shared("m1".into(), "s1".into(), handle.clone(), Duration::from_secs(2), move |e| {
        ev.lock().unwrap().push(e)
    });
    let deadline = Instant::now() + Duration::from_secs(20);
    let samples = || {
        events
            .lock()
            .unwrap()
            .iter()
            .filter_map(|e| if let MonitorEvent::Sample { sample } = e { Some((**sample).clone()) } else { None })
            .collect::<Vec<_>>()
    };
    while samples().len() < 2 && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let s = samples();
    assert!(s.len() >= 2, "expected two samples, got {:?}", events.lock().unwrap());
    let last = s.last().unwrap();
    assert!(last.cpu_percent.is_some(), "CPU needs two readings");
    assert!(last.mem_total_kb > 0 && last.uptime_secs > 0);
    assert_eq!(last.user, server.user);
    assert!(!last.disks.is_empty());
    assert!(mgr.summaries().is_empty(), "status-bar monitors are not listed as monitoring jobs");

    assert!(mgr.stop("m1"));
    let deadline = Instant::now() + Duration::from_secs(5);
    while !events.lock().unwrap().iter().any(|e| matches!(e, MonitorEvent::Stopped)) && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(!handle.is_closed(), "stopping the status bar must not close the terminal's connection");
    let (code, out) = ssh::exec(&handle, "echo still-open", 1024).await.unwrap();
    assert_eq!((code, out.trim()), (Some(0), "still-open"));
}

/// Kills a helper process when the test ends, whatever happens.
struct Reap(std::process::Child);
impl Drop for Reap {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// A real X server (Xvfb) with access control on: only clients presenting
/// its MIT cookie get in. A remote `xdpyinfo` can only reach it if NexTerm
/// swaps the fake cookie it gave the server for the real one.
#[tokio::test(flavor = "multi_thread")]
async fn x11_forwarding_end_to_end() {
    let (Some(server), Some(xvfb), Some(xauth)) = (start_sshd(), find("Xvfb", &[]), find("xauth", &[])) else {
        eprintln!("sshd/Xvfb/xauth not available — skipping X11 forwarding test");
        return;
    };
    if find("xdpyinfo", &[]).is_none() {
        eprintln!("xdpyinfo not available — skipping X11 forwarding test");
        return;
    }
    let n = (60..99).find(|n| !Path::new(&format!("/tmp/.X11-unix/X{n}")).exists()).unwrap();
    let auth = server.dir.path().join("xauthority");
    let cookie: String = (0..16).map(|i| format!("{:02x}", (i * 37 + 11) % 256)).collect();
    assert!(Command::new(&xauth)
        .arg("-f")
        .arg(&auth)
        .args(["add", &format!(":{n}"), ".", &cookie])
        .status()
        .unwrap()
        .success());
    let _x = Reap(
        Command::new(xvfb)
            .arg(format!(":{n}"))
            .arg("-auth")
            .arg(&auth)
            .args(["-nolisten", "tcp"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let sock = format!("/tmp/.X11-unix/X{n}");
    let deadline = Instant::now() + Duration::from_secs(10);
    while !Path::new(&sock).exists() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    // `xauth list` (run by NexTerm to read the real cookie) uses XAUTHORITY.
    std::env::set_var("XAUTHORITY", &auth);

    let db = Db::open_memory().await.unwrap();
    trust_first(&db, &server).await;
    let probe = "xdpyinfo >/dev/null 2>&1; echo X11-RC=$?; echo DISP=$DISPLAY";

    let fw = ssh::x11::X11Forward::new(ssh::x11::parse_display(&format!(":{n}")).unwrap());
    let mut t = target(&server, "id_plain", None);
    t.x11 = Some(fw.clone());
    let (h, _) = ssh::connect(&db, t, None).await.unwrap();
    let out = shell_output_x11(h, false, Some(fw), probe).await;
    assert!(out.contains("X11-RC=0"), "remote X client could not reach the local X server: {out}");
    assert!(out.contains("DISP=localhost:"), "DISPLAY not set by the server: {out}");

    // Not enabled: no DISPLAY on the server, nothing reaches the X server.
    let (h, _) = ssh::connect(&db, target(&server, "id_plain", None), None).await.unwrap();
    let out = shell_output(h, false, probe).await;
    assert!(out.contains("X11-RC=") && !out.contains("X11-RC=0"), "X11 must not be forwarded: {out}");
}

/// Logs in over SSH, starts the real mosh-server, then runs the real
/// mosh-client in a pseudo-terminal and types a command through it.
#[tokio::test(flavor = "multi_thread")]
async fn mosh_end_to_end() {
    let Some(server) = start_sshd() else {
        eprintln!("sshd not available — skipping mosh test");
        return;
    };
    let (Some(_), Ok(client)) = (find("mosh-server", &[]), ssh::mosh::find_client()) else {
        eprintln!("mosh not installed — skipping mosh test");
        return;
    };
    let db = Db::open_memory().await.unwrap();
    trust_first(&db, &server).await;
    let (h, _) = ssh::connect(&db, target(&server, "id_plain", None), None).await.unwrap();
    let connect = match ssh::mosh::start_server(&h).await {
        Ok(c) => c,
        Err(e) if e.to_string().contains("locale") => {
            eprintln!("no UTF-8 locale for mosh-server here — skipping: {e}");
            return;
        }
        Err(e) => panic!("mosh-server: {e}"),
    };
    let _ = h.disconnect(russh::Disconnect::ByApplication, "", "en").await;

    let events = Arc::new(Mutex::new(Vec::<TerminalEvent>::new()));
    let ev = events.clone();
    let sink: OutputSink = Arc::new(move |e| ev.lock().unwrap().push(e));
    let tx = nexterm_lib::terminal::local::spawn_local(
        nexterm_lib::terminal::local::LocalSpawn {
            program: client.to_string_lossy().into_owned(),
            args: vec!["127.0.0.1".into(), connect.port.to_string()],
            cwd: None,
            env: [vec![("MOSH_KEY".to_string(), connect.key)], ssh::mosh::client_locale_env()].concat(),
            cols: 120,
            rows: 30,
        },
        sink,
        Box::new(|| {}),
    )
    .unwrap();
    let text = || -> String {
        events
            .lock()
            .unwrap()
            .iter()
            .filter_map(|e| if let TerminalEvent::Data { data } = e { Some(data.clone()) } else { None })
            .collect()
    };
    tokio::time::sleep(Duration::from_secs(2)).await;
    tx.send(TermInput::Data(b"echo MOSH-$((40+2))\n".to_vec())).unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    while !text().contains("MOSH-42") && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(text().contains("MOSH-42"), "no output through mosh: {}", text());
    tx.send(TermInput::Data(b"exit\n".to_vec())).unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    while !events.lock().unwrap().iter().any(|e| matches!(e, TerminalEvent::Exit { .. })) && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(events.lock().unwrap().iter().any(|e| matches!(e, TerminalEvent::Exit { .. })), "mosh-client did not exit");
}

/// Concurrency limit: with `transfer.maxConcurrent = 1` several queued SFTP
/// uploads must run strictly one at a time. A modest global bandwidth cap makes
/// each upload last long enough that the serialisation is observable by polling.
#[tokio::test(flavor = "multi_thread")]
async fn sftp_max_concurrent_serialises_transfers() {
    use nexterm_lib::sftp::{RemoteConn, SftpConn};
    use nexterm_lib::transfer::{ConflictPolicy, Direction, TransferManager, TransferStatus};

    let Some(server) = start_sshd() else {
        eprintln!("sshd not available — skipping SFTP max-concurrent test");
        return;
    };
    let db = Db::open_memory().await.unwrap();
    trust_first(&db, &server).await;

    // One concurrent copy; ~4 MB/s aggregate cap so uploads are observably slow.
    let mut s = std::collections::HashMap::new();
    s.insert("transfer.maxConcurrent".to_string(), serde_json::json!(1));
    s.insert("transfer.maxBytesPerSec".to_string(), serde_json::json!(4_000_000u64));
    db.set_settings(s).await.unwrap();

    let (h, _) = ssh::connect(&db, target(&server, "id_plain", None), None).await.unwrap();
    let conn = Arc::new(SftpConn::open("c1".into(), "s1".into(), "conc".into(), h, Vec::new()).await.unwrap());
    let rconn = Arc::new(RemoteConn::Sftp(conn.clone()));
    let tm = TransferManager::new(Some(db.clone()));

    let local = tempfile::tempdir().unwrap();
    let remote = tempfile::tempdir().unwrap();
    let rdir = remote.path().to_string_lossy().into_owned();
    let payload: Vec<u8> = (0..1_000_000u32).map(|i| (i % 251) as u8).collect();
    let mut sources = Vec::new();
    for i in 0..4 {
        let p = local.path().join(format!("f{i}.bin"));
        std::fs::write(&p, &payload).unwrap();
        sources.push(p.to_string_lossy().into_owned());
    }
    let ids =
        tm.enqueue(rconn.clone(), Direction::Upload, sources, rdir.clone(), ConflictPolicy::Replace, false).unwrap();

    // Poll while the batch runs, recording the peak number simultaneously Running.
    let mut max_running = 0usize;
    let deadline = Instant::now() + Duration::from_secs(90);
    loop {
        let all = tm.list();
        let running = all.iter().filter(|t| ids.contains(&t.id) && t.status == TransferStatus::Running).count();
        max_running = max_running.max(running);
        let finished = all
            .iter()
            .filter(|t| {
                ids.contains(&t.id)
                    && matches!(
                        t.status,
                        TransferStatus::Completed | TransferStatus::Failed | TransferStatus::Cancelled
                    )
            })
            .count();
        if finished == ids.len() {
            break;
        }
        assert!(Instant::now() < deadline, "transfers timed out: {all:?}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let done = wait_transfers(&tm, &ids).await;
    for d in &done {
        assert_eq!(d.status, TransferStatus::Completed, "{:?}", d.error);
    }
    assert_eq!(max_running, 1, "maxConcurrent=1 must serialise transfers, observed {max_running} at once");
    conn.close().await;
}

/// Global bandwidth cap: several concurrent SFTP uploads sharing one 2 MB/s
/// token bucket must take noticeably longer than the unthrottled time — i.e. the
/// cap applies to the *aggregate*, not per transfer.
#[tokio::test(flavor = "multi_thread")]
async fn sftp_bandwidth_cap_bounds_aggregate_throughput() {
    use nexterm_lib::sftp::{RemoteConn, SftpConn};
    use nexterm_lib::transfer::{ConflictPolicy, Direction, TransferManager, TransferStatus};

    let Some(server) = start_sshd() else {
        eprintln!("sshd not available — skipping SFTP bandwidth-cap test");
        return;
    };
    let db = Db::open_memory().await.unwrap();
    trust_first(&db, &server).await;

    // Allow 3 concurrent copies but cap the shared throughput at 2 MB/s.
    let mut s = std::collections::HashMap::new();
    s.insert("transfer.maxConcurrent".to_string(), serde_json::json!(3));
    s.insert("transfer.maxBytesPerSec".to_string(), serde_json::json!(2_000_000u64));
    db.set_settings(s).await.unwrap();

    let (h, _) = ssh::connect(&db, target(&server, "id_plain", None), None).await.unwrap();
    let conn = Arc::new(SftpConn::open("c1".into(), "s1".into(), "bw".into(), h, Vec::new()).await.unwrap());
    let rconn = Arc::new(RemoteConn::Sftp(conn.clone()));
    let tm = TransferManager::new(Some(db.clone()));

    let local = tempfile::tempdir().unwrap();
    let remote = tempfile::tempdir().unwrap();
    let rdir = remote.path().to_string_lossy().into_owned();
    let payload: Vec<u8> = (0..1_000_000u32).map(|i| (i % 251) as u8).collect();
    let mut sources = Vec::new();
    for i in 0..3 {
        let p = local.path().join(format!("b{i}.bin"));
        std::fs::write(&p, &payload).unwrap();
        sources.push(p.to_string_lossy().into_owned());
    }

    let start = Instant::now();
    let ids =
        tm.enqueue(rconn.clone(), Direction::Upload, sources, rdir.clone(), ConflictPolicy::Replace, false).unwrap();
    let done = wait_transfers(&tm, &ids).await;
    let elapsed = start.elapsed();
    for d in &done {
        assert_eq!(d.status, TransferStatus::Completed, "{:?}", d.error);
    }
    // 3 MB at 2 MB/s is ~1.5 s (minus the ~0.5 MB initial burst); well above the
    // sub-200 ms an unthrottled loopback transfer would take. A per-transfer cap
    // would finish ~3x faster, so this lower bound proves the cap is aggregate.
    assert!(elapsed >= Duration::from_millis(600), "bandwidth cap not enforced on the aggregate: {elapsed:?}");
    conn.close().await;
}
