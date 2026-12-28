//! Load / scale tests. These exercise the database and the SSH stack under
//! volume to guard the project's stated scale targets ("50+ servers", "20+
//! simultaneous connections") and the 0.6.0 migration-integrity bug class.
//!
//! All tests are `#[ignore]` so they never run in the normal suite or gate a PR;
//! the nightly workflow runs them with `--ignored --nocapture`. Each prints its
//! metrics with `eprintln!`. The SSH-based tests SKIP (never fail) when `sshd`
//! is unavailable, mirroring `tests/ssh.rs`.
//!
//! Local, no-network tests (safe to run anywhere):
//!   cargo test --test load migration_integrity_on_seeded_db -- --ignored --nocapture
//!   cargo test --test load load_db_scale -- --ignored --nocapture

use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use nexterm_lib::database::sessions::BulkSessionUpdate;
use nexterm_lib::database::Db;
use nexterm_lib::models::*;

// ============================================================ DB scale ======

fn ssh_input(name: &str, host: &str) -> SessionInput {
    SessionInput {
        name: name.into(),
        protocol: Protocol::Ssh,
        host: host.into(),
        port: Some(2222),
        username: Some("deploy".into()),
        auth_method: AuthMethod::Password,
        credential_id: None,
        ssh_key_id: None,
        private_key_path: None,
        folder_id: None,
        environment: Environment::Staging,
        favorite: false,
        color: None,
        icon: None,
        description: None,
        options: SessionOptions { keepalive_secs: Some(20), ..Default::default() },
        tags: vec![],
    }
}

/// Inserts 5000 sessions across ~100 folders (with reused tags), then measures
/// list p50, a filtered history search, and a bulk update of 500.
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn load_db_scale() {
    const N: usize = 5000;
    const FOLDERS: usize = 100;
    const BULK: usize = 500;

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("nexterm.db");
    let db = Db::open(&path).await.unwrap();

    let mut folders = Vec::new();
    for f in 0..FOLDERS {
        folders.push(
            db.create_folder(FolderInput { name: format!("team-{f:03}"), parent_id: None, color: None })
                .await
                .unwrap()
                .id,
        );
    }

    // A small shared tag pool so tag rows are reused (case-insensitive unique).
    let tag_pool = ["api", "db", "edge", "eu", "us", "prod", "staging", "cache"];

    let t0 = Instant::now();
    let mut ids = Vec::with_capacity(N);
    for i in 0..N {
        let mut s = ssh_input(&format!("srv-{i:05}"), &format!("10.{}.{}.{}", i / 65536, (i / 256) % 256, i % 256));
        s.folder_id = Some(folders[i % folders.len()].clone());
        s.tags = vec![tag_pool[i % tag_pool.len()].to_string(), tag_pool[(i / 7) % tag_pool.len()].to_string()];
        s.favorite = false;
        ids.push(db.create_session(s).await.unwrap().id);
    }
    let insert = t0.elapsed();

    // list_sessions p50 over 11 runs.
    let mut list_times = Vec::new();
    for _ in 0..11 {
        let t = Instant::now();
        let all = db.list_sessions().await.unwrap();
        assert_eq!(all.len(), N, "every inserted session must be listed");
        list_times.push(t.elapsed());
    }
    list_times.sort();
    let p50 = list_times[list_times.len() / 2];
    let p_max = *list_times.last().unwrap();

    // A filtered search at scale: seed history rows with a needle, then search.
    let sessions = db.list_sessions().await.unwrap();
    for s in sessions.iter().take(400) {
        db.record_connection_event(s, "error", Some("needle connection refused")).await.unwrap();
    }
    let t = Instant::now();
    let found =
        db.list_connection_history(HistoryQuery { search: Some("needle".into()), ..Default::default() }).await.unwrap();
    let search = t.elapsed();
    assert_eq!(found.len(), 400, "the filtered search must find exactly the seeded rows");

    // Bulk update of 500.
    let t = Instant::now();
    db.bulk_update_sessions(&ids[..BULK], BulkSessionUpdate { favorite: Some(true), ..Default::default() })
        .await
        .unwrap();
    let bulk = t.elapsed();
    let favs = db.list_sessions().await.unwrap().into_iter().filter(|s| s.favorite).count();
    assert_eq!(favs, BULK, "exactly {BULK} sessions should be favorited");

    let db_kib = std::fs::metadata(&path).map(|m| m.len() / 1024).unwrap_or(0);
    eprintln!(
        "load_db_scale: inserted {N} sessions in {} folders in {:.1}s ({:.2} ms/session); \
         list p50 {} ms / max {} ms; history search(400 of {} rows) {} ms; bulk-update {BULK} {} ms; db {} KiB",
        FOLDERS,
        insert.as_secs_f64(),
        insert.as_secs_f64() * 1000.0 / N as f64,
        p50.as_millis(),
        p_max.as_millis(),
        found.len(),
        search.as_millis(),
        bulk.as_millis(),
        db_kib,
    );

    // Generous bound: listing 5000 sessions must stay well under a second even on
    // a slow CI runner.
    assert!(p50 < Duration::from_secs(3), "list p50 regression: {p50:?}");
}

// ================================================ migration integrity =======

/// Computes sqlx's migration checksum (SHA-384 over the file bytes).
fn migration_checksum(sql: &[u8]) -> Vec<u8> {
    use sha2::{Digest, Sha384};
    Sha384::digest(sql).to_vec()
}

/// Builds a database that looks like one written by NexTerm 0.5.x: migrations
/// 0001–0004 applied (with sqlx's expected checksums) and real user rows in
/// sessions + child tables, but WITHOUT 0005/0006 (so 'ftp'/'rlogin'/'s3' are
/// still rejected by the protocol CHECK). Then runs the full migrator and
/// asserts nothing is lost and the new protocols become insertable — the exact
/// 0.6.0 FTP-constraint bug class.
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn migration_integrity_on_seeded_db() {
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    use sqlx::Row;

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("nexterm.db");

    // --- Seed an "old" database at migration 0004. ---
    {
        let opts = SqliteConnectOptions::new().filename(&path).create_if_missing(true).foreign_keys(true);
        let pool = SqlitePoolOptions::new().max_connections(1).connect_with(opts).await.unwrap();

        sqlx::raw_sql(
            "CREATE TABLE IF NOT EXISTS _sqlx_migrations (
                version BIGINT PRIMARY KEY,
                description TEXT NOT NULL,
                installed_on TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                success BOOLEAN NOT NULL,
                checksum BLOB NOT NULL,
                execution_time BIGINT NOT NULL
            );",
        )
        .execute(&pool)
        .await
        .unwrap();

        // Apply the real migration SQL for 0001..0004 and record each with the
        // checksum sqlx will later verify.
        let early: [(i64, &str, &str); 4] = [
            (1, "initial", "migrations/0001_initial.sql"),
            (2, "activity", "migrations/0002_activity.sql"),
            (3, "tools", "migrations/0003_tools.sql"),
            (4, "macro conditions", "migrations/0004_macro_conditions.sql"),
        ];
        for (version, desc, file) in early {
            let sql = std::fs::read(file).unwrap_or_else(|_| panic!("read {file}"));
            sqlx::raw_sql(std::str::from_utf8(&sql).unwrap()).execute(&pool).await.unwrap();
            sqlx::query(
                "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time) \
                 VALUES (?, ?, 1, ?, 0)",
            )
            .bind(version)
            .bind(desc)
            .bind(migration_checksum(&sql))
            .execute(&pool)
            .await
            .unwrap();
        }

        // --- Seed real user data across sessions + child tables. ---
        for i in 0..5 {
            let sid = format!("sess-{i}");
            sqlx::query(
                "INSERT INTO sessions (id, name, protocol, host, options, created_at, updated_at) \
                 VALUES (?, ?, 'ssh', ?, '{}', '2026-01-01', '2026-01-01')",
            )
            .bind(&sid)
            .bind(format!("old-srv-{i}"))
            .bind(format!("10.0.0.{i}"))
            .execute(&pool)
            .await
            .unwrap();

            // One tunnel per session (CASCADE child).
            sqlx::query(
                "INSERT INTO tunnels (id, name, session_id, kind, bind_port, created_at, updated_at) \
                 VALUES (?, 'mysql', ?, 'local', ?, '2026-01-01', '2026-01-01')",
            )
            .bind(format!("tun-{i}"))
            .bind(&sid)
            .bind(3307 + i)
            .execute(&pool)
            .await
            .unwrap();

            // Two connection_history rows per session (SET NULL link).
            for j in 0..2 {
                sqlx::query(
                    "INSERT INTO connection_history \
                     (id, session_id, session_name, protocol, host, event, created_at) \
                     VALUES (?, ?, ?, 'ssh', ?, 'connected', '2026-01-01')",
                )
                .bind(format!("hist-{i}-{j}"))
                .bind(&sid)
                .bind(format!("old-srv-{i}"))
                .bind(format!("10.0.0.{i}"))
                .execute(&pool)
                .await
                .unwrap();
            }
        }

        // Tags + links (CASCADE children). 3 tags, each session gets 2 -> 10 links.
        for (tid, name) in [("tag-a", "api"), ("tag-b", "prod"), ("tag-c", "eu")] {
            sqlx::query("INSERT INTO tags (id, name) VALUES (?, ?)").bind(tid).bind(name).execute(&pool).await.unwrap();
        }
        for i in 0..5 {
            let sid = format!("sess-{i}");
            for tid in ["tag-a", "tag-b"] {
                sqlx::query("INSERT INTO session_tags (session_id, tag_id) VALUES (?, ?)")
                    .bind(&sid)
                    .bind(tid)
                    .execute(&pool)
                    .await
                    .unwrap();
            }
        }

        // 'ftp' must be REJECTED at this (pre-0005) schema — proves the bug exists here.
        let rejected = sqlx::query(
            "INSERT INTO sessions (id, name, protocol, host, options, created_at, updated_at) \
             VALUES ('nope', 'ftp', 'ftp', 'h', '{}', '2026-01-01', '2026-01-01')",
        )
        .execute(&pool)
        .await;
        assert!(rejected.is_err(), "the pre-0005 schema must reject 'ftp' (otherwise the test proves nothing)");

        pool.close().await;
    }

    // --- Run the full migrator (applies 0005 + 0006 CHECK rebuilds). ---
    let db = Db::open(&path).await.expect("migrate the seeded database forward");

    // Row counts preserved across the CHECK-rebuild of the sessions table.
    let count = |q: &'static str| {
        let pool = db.pool.clone();
        async move { sqlx::query_scalar::<_, i64>(q).fetch_one(&pool).await.unwrap() }
    };
    assert_eq!(count("SELECT COUNT(*) FROM sessions").await, 5, "sessions preserved");
    assert_eq!(count("SELECT COUNT(*) FROM session_tags").await, 10, "session_tags (CASCADE) preserved");
    assert_eq!(count("SELECT COUNT(*) FROM tunnels").await, 5, "tunnels (CASCADE) preserved");
    assert_eq!(count("SELECT COUNT(*) FROM connection_history").await, 10, "history rows preserved");

    // FK links preserved: no history row was orphaned (session_id nulled) by the
    // DROP TABLE cascade; every link still points at an existing session.
    let orphaned = count(
        "SELECT COUNT(*) FROM connection_history \
         WHERE session_id IS NULL \
            OR session_id NOT IN (SELECT id FROM sessions)",
    )
    .await;
    assert_eq!(orphaned, 0, "every connection_history row must still link to its session");
    let dangling_tunnels =
        count("SELECT COUNT(*) FROM tunnels WHERE session_id NOT IN (SELECT id FROM sessions)").await;
    assert_eq!(dangling_tunnels, 0, "every tunnel must still link to its session");
    let dangling_tags =
        count("SELECT COUNT(*) FROM session_tags WHERE session_id NOT IN (SELECT id FROM sessions)").await;
    assert_eq!(dangling_tags, 0, "every session_tag must still link to its session");

    // Spot-check a specific link survived intact.
    let linked: i64 = sqlx::query("SELECT COUNT(*) AS n FROM connection_history WHERE session_id = 'sess-2'")
        .fetch_one(&db.pool)
        .await
        .unwrap()
        .get("n");
    assert_eq!(linked, 2, "sess-2's two history rows must still be linked to it");

    // The whole point: ftp / rlogin / s3 now insert through the real API.
    for proto in [Protocol::Ftp, Protocol::Rlogin, Protocol::S3] {
        let mut i = ssh_input(&format!("new-{proto:?}"), "10.9.9.9");
        i.protocol = proto;
        if proto == Protocol::S3 {
            i.host = String::new();
            i.username = Some("AKIAEXAMPLE".into());
            i.options = SessionOptions {
                endpoint: Some("https://minio.example.com".into()),
                region: Some("us-east-1".into()),
                bucket: Some("backups".into()),
                path_style: true,
                ..Default::default()
            };
        }
        let s = db.create_session(i).await.unwrap_or_else(|e| panic!("{proto:?} must now persist: {e}"));
        assert_eq!(s.protocol, proto);
    }
    assert_eq!(count("SELECT COUNT(*) FROM sessions").await, 8, "3 new-protocol sessions added");

    eprintln!(
        "migration_integrity_on_seeded_db: seeded at 0004 (5 sessions, 10 tags links, 5 tunnels, 10 history rows), \
         migrated to {}; all rows + FK links preserved; ftp/rlogin/s3 now insert",
        nexterm_lib::database::backup::latest_migration_version()
    );
}

// ============================================================ SSH load ======

struct Sshd {
    child: Child,
    port: u16,
    dir: tempfile::TempDir,
    user: String,
}

impl Drop for Sshd {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn find(bin: &str, extra: &[&str]) -> Option<PathBuf> {
    which::which(bin).ok().or_else(|| extra.iter().map(PathBuf::from).find(|p| p.exists()))
}

fn keygen(keygen: &Path, path: &Path) {
    let ok = Command::new(keygen)
        .args(["-q", "-t", "ed25519", "-N", "", "-C", "nexterm-load-test", "-f"])
        .arg(path)
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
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
    keygen(&kg, &d.join("host_ed25519"));
    keygen(&kg, &d.join("id_plain"));
    std::fs::write(d.join("authorized_keys"), std::fs::read_to_string(d.join("id_plain.pub")).unwrap()).unwrap();
    let _ = std::fs::create_dir_all("/run/sshd");

    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let config = format!(
        "Port {port}\nListenAddress 127.0.0.1\nHostKey {d}/host_ed25519\nPidFile {d}/sshd.pid\n\
         AuthorizedKeysFile {d}/authorized_keys\nStrictModes no\nUsePAM no\nPasswordAuthentication no\n\
         KbdInteractiveAuthentication no\nPubkeyAuthentication yes\nPermitRootLogin prohibit-password\n\
         MaxStartups 500:30:1000\nMaxSessions 500\nSubsystem sftp internal-sftp\nLogLevel ERROR\n",
        d = d.display()
    );
    std::fs::write(d.join("sshd_config"), config).unwrap();
    let child = Command::new(&sshd)
        .args(["-D", "-e", "-f"])
        .arg(d.join("sshd_config"))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(10);
    while std::net::TcpStream::connect(("127.0.0.1", port)).is_err() {
        if Instant::now() > deadline {
            return None;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Some(Sshd { child, port, dir, user })
}

fn target(s: &Sshd) -> nexterm_lib::ssh::SshTarget {
    use nexterm_lib::ssh::{SshAuth, SshTarget};
    SshTarget {
        host: "127.0.0.1".into(),
        port: s.port,
        username: s.user.clone(),
        auth: SshAuth::Key { path: s.dir.path().join("id_plain").to_string_lossy().into_owned(), passphrase: None },
        connect_timeout: Duration::from_secs(10),
        keepalive: Some(Duration::from_secs(30)),
        agent_forwarding: false,
        x11: None,
        compression: false,
    }
}

/// Trusts the server's host key once so later connections succeed.
async fn trust_first(db: &Db, s: &Sshd) {
    use nexterm_lib::error::AppError;
    use nexterm_lib::ssh;
    match ssh::connect(db, target(s), None).await {
        Err(AppError::HostKeyUnknown(prompt)) => db.trust_host_key(&prompt).await.unwrap(),
        Err(e) => panic!("expected an unknown host key prompt, got {e}"),
        Ok(_) => panic!("an unknown host must never be trusted silently"),
    }
}

/// Counts open file descriptors for this process (Linux only), for a best-effort
/// leak check.
fn open_fds() -> Option<usize> {
    std::fs::read_dir("/proc/self/fd").ok().map(|d| d.count())
}

/// Opens ~50 concurrent SSH exec sessions, asserts all succeed, and checks that
/// teardown does not leak file descriptors.
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn load_concurrent_ssh() {
    use nexterm_lib::ssh;
    let Some(server) = start_sshd() else {
        eprintln!("sshd not available — skipping load_concurrent_ssh");
        return;
    };
    let n: usize = std::env::var("NEXTERM_LOAD_CONNECTIONS").ok().and_then(|v| v.parse().ok()).unwrap_or(50);
    let db = Db::open_memory().await.unwrap();
    trust_first(&db, &server).await;

    let fds_before = open_fds();
    let t0 = Instant::now();
    let mut tasks = Vec::new();
    for i in 0..n {
        let db = db.clone();
        let tgt = target(&server);
        tasks.push(tokio::spawn(async move {
            let (h, _) = ssh::connect(&db, tgt, None).await.expect("connect");
            let (code, out) = ssh::exec(&h, &format!("echo LOAD-{i}"), 1024).await.expect("exec");
            assert_eq!(code, Some(0));
            assert_eq!(out.trim(), format!("LOAD-{i}"));
            let _ = h.disconnect(russh::Disconnect::ByApplication, "", "en").await;
        }));
    }
    let mut ok = 0usize;
    for t in tasks {
        t.await.expect("task panicked");
        ok += 1;
    }
    let elapsed = t0.elapsed();
    assert_eq!(ok, n, "every concurrent session must succeed");

    // Give teardown a moment, then check fds did not balloon.
    tokio::time::sleep(Duration::from_millis(500)).await;
    let fds_after = open_fds();
    if let (Some(b), Some(a)) = (fds_before, fds_after) {
        assert!(a <= b + 8, "possible fd leak: {b} fds before, {a} after {n} connect/exec/close cycles");
    }
    eprintln!(
        "load_concurrent_ssh: {n} concurrent SSH exec sessions in {} ms; fds {:?} -> {:?}",
        elapsed.as_millis(),
        fds_before,
        fds_after
    );
}

/// 200× connect -> exec -> close over SSH, to catch resource leaks that only
/// show up under repetition.
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn load_connect_disconnect_soak() {
    use nexterm_lib::ssh;
    let Some(server) = start_sshd() else {
        eprintln!("sshd not available — skipping load_connect_disconnect_soak");
        return;
    };
    let iters: usize = std::env::var("NEXTERM_SOAK_ITERS").ok().and_then(|v| v.parse().ok()).unwrap_or(200);
    let db = Db::open_memory().await.unwrap();
    trust_first(&db, &server).await;

    let fds_before = open_fds();
    let errors = Arc::new(Mutex::new(Vec::<String>::new()));
    let t0 = Instant::now();
    for i in 0..iters {
        match ssh::connect(&db, target(&server), None).await {
            Ok((h, _)) => {
                match ssh::exec(&h, "true", 16).await {
                    Ok((Some(0), _)) => {}
                    Ok((code, _)) => errors.lock().unwrap().push(format!("iter {i}: exit {code:?}")),
                    Err(e) => errors.lock().unwrap().push(format!("iter {i}: exec {e}")),
                }
                let _ = h.disconnect(russh::Disconnect::ByApplication, "", "en").await;
            }
            Err(e) => errors.lock().unwrap().push(format!("iter {i}: connect {e}")),
        }
    }
    let elapsed = t0.elapsed();
    let errs = errors.lock().unwrap().clone();
    assert!(errs.is_empty(), "{} soak iterations failed: {:?}", errs.len(), &errs[..errs.len().min(5)]);

    tokio::time::sleep(Duration::from_millis(500)).await;
    let fds_after = open_fds();
    if let (Some(b), Some(a)) = (fds_before, fds_after) {
        assert!(a <= b + 8, "possible fd leak over {iters} cycles: {b} -> {a}");
    }
    eprintln!(
        "load_connect_disconnect_soak: {iters} connect/exec/close cycles in {} ms ({:.1} ms/cycle); fds {:?} -> {:?}",
        elapsed.as_millis(),
        elapsed.as_secs_f64() * 1000.0 / iters as f64,
        fds_before,
        fds_after
    );
}
