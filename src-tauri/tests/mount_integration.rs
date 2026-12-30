//! Heavy integration tests for "Mount as drive" (rclone + FUSE), covering the
//! two backends NexTerm can mount: SFTP and S3.
//!
//! These tests spawn a real `rclone mount` child against a throwaway local
//! server (OpenSSH `sshd` with `internal-sftp`, or `rclone serve s3`) and drive
//! a real FUSE mountpoint, so they are **all `#[ignore]`**: they only run in the
//! nightly workflow, never gate a PR or release. They build the rclone command
//! line and environment through NexTerm's own [`nexterm_lib::mount::build_command`]
//! so the test exercises exactly the scheme the app ships.
//!
//! Every test SKIPS (returns early with an `eprintln!`, never fails) when its
//! prerequisites are missing — no `rclone`, no `sshd`, no FUSE — so the file
//! still compiles and "runs" (as a no-op) anywhere.
//!
//! Run the whole set in nightly with:
//! `NEXTERM_RCLONE=/path/to/rclone cargo test --test mount_integration -- --ignored --nocapture`

use std::io::Write as _;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use nexterm_lib::mount::{build_command, obscure, Backend, MountSpec, MountTarget, VfsOptions};

// ----------------------------------------------------------- rclone lookup ---

/// Locates an `rclone` binary from `NEXTERM_RCLONE` (a file path) or `PATH`.
fn find_rclone() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("NEXTERM_RCLONE") {
        let pb = PathBuf::from(p);
        if pb.is_file() {
            return Some(pb);
        }
    }
    which::which("rclone").ok()
}

/// Linux/macOS FUSE must be usable for a real mount.
fn fuse_present() -> bool {
    Path::new("/dev/fuse").exists() || which::which("fusermount3").is_ok() || which::which("fusermount").is_ok()
}

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

fn find(bin: &str, extra: &[&str]) -> Option<PathBuf> {
    which::which(bin).ok().or_else(|| extra.iter().map(PathBuf::from).find(|p| p.exists()))
}

// ----------------------------------------------------------------- sshd -----

/// A throwaway local OpenSSH server (key auth, `internal-sftp`), mirroring the
/// pattern used by `tests/ssh.rs`.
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

fn keygen(keygen: &Path, path: &Path) {
    let ok = Command::new(keygen)
        .args(["-q", "-t", "ed25519", "-N", "", "-C", "nexterm-mount-test", "-f"])
        .arg(path)
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    assert!(ok, "ssh-keygen failed");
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

    let port = free_port();
    let config = format!(
        "Port {port}\nListenAddress 127.0.0.1\nHostKey {d}/host_ed25519\nPidFile {d}/sshd.pid\n\
         AuthorizedKeysFile {d}/authorized_keys\nStrictModes no\nUsePAM no\nPasswordAuthentication no\n\
         KbdInteractiveAuthentication no\nPubkeyAuthentication yes\nPermitRootLogin prohibit-password\n\
         Subsystem sftp internal-sftp\nLogLevel ERROR\n",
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

impl Sshd {
    /// The first two fields ("<keytype> <base64>") of the server's host public
    /// key, suitable for a known_hosts entry.
    fn host_pubkey(&self) -> String {
        let line = std::fs::read_to_string(self.dir.path().join("host_ed25519.pub")).unwrap();
        let mut it = line.split_whitespace();
        format!("{} {}", it.next().unwrap_or_default(), it.next().unwrap_or_default())
    }

    fn key_file(&self) -> String {
        self.dir.path().join("id_plain").to_string_lossy().into_owned()
    }
}

// ------------------------------------------------------------ mount guard ---

/// A running `rclone mount` child that unmounts and is killed on drop.
struct Mount {
    child: Child,
    mountpoint: PathBuf,
    stderr_path: PathBuf,
}

impl Drop for Mount {
    fn drop(&mut self) {
        unmount(&self.mountpoint);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Mount {
    fn stderr(&self) -> String {
        std::fs::read_to_string(&self.stderr_path).unwrap_or_default()
    }

    fn exited(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(Some(_)))
    }
}

/// Detaches a Unix FUSE mountpoint with the best available tool.
fn unmount(p: &Path) {
    #[cfg(all(unix, not(target_os = "macos")))]
    let candidates: [(&str, &[&str]); 3] = [("fusermount3", &["-u"]), ("fusermount", &["-u"]), ("umount", &[])];
    #[cfg(target_os = "macos")]
    let candidates: [(&str, &[&str]); 2] = [("umount", &[]), ("diskutil", &["unmount"])];
    #[cfg(not(unix))]
    let candidates: [(&str, &[&str]); 0] = [];
    for (prog, pre) in candidates {
        if which::which(prog).is_err() {
            continue;
        }
        let ok = Command::new(prog)
            .args(pre)
            .arg(p)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if ok {
            break;
        }
    }
}

/// True once a FUSE filesystem is attached at `p` (its device id differs from
/// its parent), matching NexTerm's own readiness predicate.
#[cfg(unix)]
fn is_mounted(p: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (std::fs::metadata(p), p.parent().map(std::fs::metadata)) {
        (Ok(here), Some(Ok(up))) => here.dev() != up.dev(),
        _ => false,
    }
}
#[cfg(not(unix))]
fn is_mounted(p: &Path) -> bool {
    std::fs::read_dir(p).map(|mut d| d.next().is_some()).unwrap_or(false)
}

/// Spawns `rclone` with NexTerm's args/env, sending stderr to a file so the test
/// can inspect diagnostics (host-key errors etc.).
fn spawn_rclone(rclone: &Path, args: &[String], env: &[(String, String)], mountpoint: &Path) -> Mount {
    let stderr_path = mountpoint.with_extension("rclone.log");
    let errf = std::fs::File::create(&stderr_path).unwrap();
    let mut cmd = Command::new(rclone);
    cmd.args(args);
    for (k, v) in env {
        cmd.env(k, v);
    }
    let child =
        cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::from(errf)).spawn().expect("spawn rclone mount");
    Mount { child, mountpoint: mountpoint.to_path_buf(), stderr_path }
}

/// Waits up to `secs` for the mountpoint to become ready, aborting early if the
/// child exits. Returns whether it became ready.
fn wait_ready(mount: &mut Mount, secs: u64) -> bool {
    let deadline = Instant::now() + Duration::from_secs(secs);
    while Instant::now() < deadline {
        if is_mounted(&mount.mountpoint) {
            return true;
        }
        if mount.exited() {
            return false;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    is_mounted(&mount.mountpoint)
}

/// A scratch area holding the mountpoint and cache dir for one mount.
struct Scratch {
    _dir: tempfile::TempDir,
    mountpoint: PathBuf,
    cache_dir: PathBuf,
}

fn scratch() -> Scratch {
    let dir = tempfile::tempdir().unwrap();
    let mountpoint = dir.path().join("mnt");
    let cache_dir = dir.path().join("cache");
    std::fs::create_dir_all(&mountpoint).unwrap();
    std::fs::create_dir_all(&cache_dir).unwrap();
    Scratch { _dir: dir, mountpoint, cache_dir }
}

// ------------------------------------------------------------- SFTP mounts --

fn sftp_spec(server: &Sshd, mountpoint: &Path, cache_dir: &Path, host_keys: Vec<String>) -> MountSpec {
    MountSpec {
        id: "mnt-test".into(),
        session_id: "s1".into(),
        session_name: "mount-test".into(),
        backend: Backend::Sftp {
            host: "127.0.0.1".into(),
            port: server.port,
            user: server.user.clone(),
            pass_obscured: None,
            key_file: Some(server.key_file()),
            host_keys,
            remote_path: None,
        },
        target: MountTarget::Path(mountpoint.to_path_buf()),
        options: VfsOptions::default(),
        cache_dir: cache_dir.to_path_buf(),
    }
}

#[test]
#[ignore]
fn sftp_mount_read_write() {
    let (Some(rclone), Some(server)) = (find_rclone(), start_sshd()) else {
        eprintln!("rclone/sshd not available — skipping sftp_mount_read_write");
        return;
    };
    if !fuse_present() {
        eprintln!("FUSE not available — skipping sftp_mount_read_write");
        return;
    }
    let s = scratch();
    let spec = sftp_spec(&server, &s.mountpoint, &s.cache_dir, vec![server.host_pubkey()]);

    // Build the command EXACTLY the way NexTerm does.
    let (args, env) = build_command(&spec);
    assert_eq!(args[0], "mount");
    assert_eq!(args[1], ":sftp:");
    // No secret reaches the environment here (key-file auth), but the host/user do.
    assert!(env.iter().any(|(k, v)| k == "RCLONE_SFTP_HOST" && v == "127.0.0.1"));
    assert!(env.iter().any(|(k, _)| k == "RCLONE_SFTP_HOST_KEYS"));

    let mut mount = spawn_rclone(&rclone, &args, &env, &s.mountpoint);
    assert!(wait_ready(&mut mount, 20), "SFTP mount never became ready. rclone log:\n{}", mount.stderr());

    // The mount exposes the login (home) directory; work inside a unique subdir
    // so nothing collides with other files, then clean it up.
    let home = std::env::var("HOME").expect("HOME");
    let uniq = format!("nexterm-mount-rw-{}", std::process::id());
    let via_mount = s.mountpoint.join(&uniq);
    let on_server = Path::new(&home).join(&uniq);
    let _ = std::fs::remove_dir_all(&on_server);
    std::fs::create_dir(&via_mount).expect("mkdir through the mount");

    let payload: Vec<u8> = (0..300_000u32).map(|i| (i % 251) as u8).collect();
    {
        let mut f = std::fs::File::create(via_mount.join("data.bin")).expect("create through mount");
        f.write_all(&payload).unwrap();
        f.sync_all().ok();
    }

    // Read it back THROUGH the mount (VFS cache path).
    let readback = std::fs::read(via_mount.join("data.bin")).expect("read back through mount");
    assert_eq!(readback, payload, "data read back through the mount differs");

    // And verify it landed on the SERVER side once write-back flushes.
    let server_file = on_server.join("data.bin");
    let deadline = Instant::now() + Duration::from_secs(25);
    while Instant::now() < deadline {
        if std::fs::metadata(&server_file).map(|m| m.len()).unwrap_or(0) == payload.len() as u64 {
            break;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    let on_disk = std::fs::read(&server_file).expect("file must exist on the server");
    assert_eq!(on_disk, payload, "server-side file content differs (integrity failure)");

    drop(mount); // unmount + kill
    let _ = std::fs::remove_dir_all(&on_server);
    eprintln!(
        "sftp_mount_read_write: {} bytes round-tripped through the mount and verified server-side",
        payload.len()
    );
}

#[test]
#[ignore]
fn sftp_mount_empty_remote_becomes_ready() {
    let (Some(rclone), Some(server)) = (find_rclone(), start_sshd()) else {
        eprintln!("rclone/sshd not available — skipping sftp_mount_empty_remote_becomes_ready");
        return;
    };
    if !fuse_present() {
        eprintln!("FUSE not available — skipping sftp_mount_empty_remote_becomes_ready");
        return;
    }
    let s = scratch();
    let spec = sftp_spec(&server, &s.mountpoint, &s.cache_dir, vec![server.host_pubkey()]);

    // Start from NexTerm's exact scheme, then point the SFTP source at an EMPTY
    // directory on the server (build_command hardcodes the home remote). This is
    // the regression guard for the empty-remote readiness fix: the device-id
    // check must flip Mounting -> Mounted even with nothing to list.
    let (mut args, env) = build_command(&spec);
    let empty = tempfile::tempdir().unwrap();
    assert_eq!(args[1], ":sftp:");
    args[1] = format!(":sftp:{}", empty.path().display());

    let mut mount = spawn_rclone(&rclone, &args, &env, &s.mountpoint);
    assert!(wait_ready(&mut mount, 20), "empty remote never became ready. rclone log:\n{}", mount.stderr());

    // Usable: listing an empty mount succeeds and yields zero entries.
    let entries = std::fs::read_dir(&s.mountpoint).expect("read_dir on empty mount").count();
    assert_eq!(entries, 0, "empty remote should list zero entries");

    drop(mount);
    eprintln!("sftp_mount_empty_remote_becomes_ready: empty remote reached a usable mount");
}

#[test]
#[ignore]
fn sftp_mount_chosen_remote_subtree() {
    let (Some(rclone), Some(server)) = (find_rclone(), start_sshd()) else {
        eprintln!("rclone/sshd not available — skipping sftp_mount_chosen_remote_subtree");
        return;
    };
    if !fuse_present() {
        eprintln!("FUSE not available — skipping sftp_mount_chosen_remote_subtree");
        return;
    }
    // Create a unique subdirectory under HOME and expose THAT as the drive root
    // via the per-session remote path, instead of the login/home directory.
    let home = std::env::var("HOME").expect("HOME");
    let uniq = format!("nexterm-mount-subtree-{}", std::process::id());
    let subtree_abs = Path::new(&home).join(&uniq);
    let _ = std::fs::remove_dir_all(&subtree_abs);
    std::fs::create_dir(&subtree_abs).expect("mkdir subtree on server");
    std::fs::write(subtree_abs.join("marker.txt"), b"in the subtree\n").unwrap();

    // SFTP resolves an absolute remote path from the server root, so expose the
    // subtree by its absolute path.
    let subtree_remote = subtree_abs.to_string_lossy().into_owned();
    let s = scratch();
    let mut spec = sftp_spec(&server, &s.mountpoint, &s.cache_dir, vec![server.host_pubkey()]);
    if let Backend::Sftp { remote_path, .. } = &mut spec.backend {
        *remote_path = Some(subtree_remote.clone());
    }

    let (args, env) = build_command(&spec);
    // The source string exposes exactly the chosen subtree.
    assert_eq!(args[1], format!(":sftp:{subtree_remote}"));

    let mut mount = spawn_rclone(&rclone, &args, &env, &s.mountpoint);
    assert!(wait_ready(&mut mount, 20), "subtree mount never became ready. rclone log:\n{}", mount.stderr());

    // The marker file created in the subtree appears at the drive root.
    let marker = s.mountpoint.join("marker.txt");
    assert!(marker.exists(), "the subtree's marker.txt must be at the drive root");
    assert_eq!(std::fs::read(&marker).unwrap(), b"in the subtree\n");

    drop(mount);
    let _ = std::fs::remove_dir_all(&subtree_abs);
    eprintln!("sftp_mount_chosen_remote_subtree: mounted a chosen remote subtree as the drive root");
}

#[test]
#[ignore]
fn sftp_mount_root_lists_filesystem_root() {
    let (Some(rclone), Some(server)) = (find_rclone(), start_sshd()) else {
        eprintln!("rclone/sshd not available — skipping sftp_mount_root_lists_filesystem_root");
        return;
    };
    if !fuse_present() {
        eprintln!("FUSE not available — skipping sftp_mount_root_lists_filesystem_root");
        return;
    }
    // Drop a marker in HOME so we can PROVE the root mount does NOT expose the home
    // directory (the reported bug: "/" landing in /root / the login dir).
    let home = std::env::var("HOME").expect("HOME");
    let marker = format!("nexterm-root-marker-{}.txt", std::process::id());
    let home_marker = Path::new(&home).join(&marker);
    std::fs::write(&home_marker, b"home\n").unwrap();

    // A session whose remote path is "/" — the server filesystem root.
    let s = scratch();
    let mut spec = sftp_spec(&server, &s.mountpoint, &s.cache_dir, vec![server.host_pubkey()]);
    if let Backend::Sftp { remote_path, .. } = &mut spec.backend {
        *remote_path = Some("/".into());
    }
    let (args, env) = build_command(&spec);
    // The regression guard: "/" must reach rclone as ":sftp:/", never ":sftp:" (home).
    assert_eq!(args[1], ":sftp:/", "\"/\" must mount the server root, not the home dir");

    let mut mount = spawn_rclone(&rclone, &args, &env, &s.mountpoint);
    assert!(wait_ready(&mut mount, 20), "root mount never became ready. rclone log:\n{}", mount.stderr());

    // The drive root lists real filesystem-root entries ("etc"/"bin"/"usr")...
    let names: Vec<String> = std::fs::read_dir(&s.mountpoint)
        .expect("read_dir on root mount")
        .filter_map(|e| e.ok().map(|e| e.file_name().to_string_lossy().into_owned()))
        .collect();
    let has_root_entry = names.iter().any(|n| n == "etc" || n == "bin" || n == "usr");
    assert!(has_root_entry, "the server filesystem root should list etc/bin/usr, got: {names:?}");
    // ...and NOT the home directory's marker (which would mean "/" wrongly mounted home).
    assert!(!names.contains(&marker), "root mount must NOT expose the home directory ({marker} leaked)");

    drop(mount);
    let _ = std::fs::remove_file(&home_marker);
    eprintln!(
        "sftp_mount_root_lists_filesystem_root: \"/\" mounted the server filesystem root ({} entries), home not exposed",
        names.len()
    );
}

#[test]
#[ignore]
fn mount_host_key_mismatch_refused() {
    let (Some(rclone), Some(server)) = (find_rclone(), start_sshd()) else {
        eprintln!("rclone/sshd not available — skipping mount_host_key_mismatch_refused");
        return;
    };
    if !fuse_present() {
        eprintln!("FUSE not available — skipping mount_host_key_mismatch_refused");
        return;
    }
    let s = scratch();

    // Pin a WRONG key for this host:port. rclone must refuse to connect rather
    // than trust blindly.
    let kg = find("ssh-keygen", &[]).unwrap();
    let wrong_dir = tempfile::tempdir().unwrap();
    keygen(&kg, &wrong_dir.path().join("wrong"));
    let wrong_line = std::fs::read_to_string(wrong_dir.path().join("wrong.pub")).unwrap();
    let mut it = wrong_line.split_whitespace();
    let wrong_key = format!("{} {}", it.next().unwrap_or_default(), it.next().unwrap_or_default());

    let spec = sftp_spec(&server, &s.mountpoint, &s.cache_dir, vec![wrong_key]);
    let (args, env) = build_command(&spec);
    let mut mount = spawn_rclone(&rclone, &args, &env, &s.mountpoint);

    // It must never become ready.
    let became_ready = wait_ready(&mut mount, 10);
    let log = mount.stderr();
    drop(mount);
    assert!(!became_ready, "a host-key mismatch must NOT produce a usable mount. rclone log:\n{log}");
    let lc = log.to_lowercase();
    assert!(
        lc.contains("knownhosts") || lc.contains("host key") || lc.contains("key mismatch") || lc.contains("ssh:"),
        "expected a host-key verification error in rclone's log, got:\n{log}"
    );
    eprintln!("mount_host_key_mismatch_refused: rclone refused the mismatched host key");
}

// -------------------------------------------------------------- S3 mount ----

/// A throwaway local S3-compatible server (`rclone serve s3`) over a directory.
struct S3Serve {
    child: Child,
    port: u16,
    dir: tempfile::TempDir,
}

impl Drop for S3Serve {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Starts `rclone serve s3` on a free port, serving a temp directory. Top-level
/// directories are buckets. Returns `None` if it fails to come up.
fn start_s3(rclone: &Path, access: &str, secret: &str, bucket: &str) -> Option<S3Serve> {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join(bucket)).unwrap();
    let port = free_port();
    let child = Command::new(rclone)
        .args(["serve", "s3", "--addr"])
        .arg(format!("127.0.0.1:{port}"))
        .args(["--auth-key", &format!("{access},{secret}")])
        .arg(dir.path())
        .env("RCLONE_CONFIG", if cfg!(windows) { "NUL" } else { "/dev/null" })
        .stdin(Stdio::null())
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
    // Small settle so the HTTP server is fully ready.
    std::thread::sleep(Duration::from_millis(300));
    Some(S3Serve { child, port, dir })
}

#[test]
#[ignore]
fn s3_mount_read_write() {
    let Some(rclone) = find_rclone() else {
        eprintln!("rclone not available — skipping s3_mount_read_write");
        return;
    };
    if !fuse_present() {
        eprintln!("FUSE not available — skipping s3_mount_read_write");
        return;
    }
    let access = "nexterm-test-key";
    let secret = "nexterm-test-secret";
    let bucket = "testbucket";
    let Some(serve) = start_s3(&rclone, access, secret, bucket) else {
        eprintln!("`rclone serve s3` not available (old rclone?) — skipping s3_mount_read_write");
        return;
    };
    let s = scratch();
    let spec = MountSpec {
        id: "s3-mnt".into(),
        session_id: "s2".into(),
        session_name: "s3-test".into(),
        backend: Backend::S3 {
            provider: "Other".into(),
            access_key: access.into(),
            secret_key: secret.into(),
            endpoint: Some(format!("http://127.0.0.1:{}", serve.port)),
            region: "us-east-1".into(),
            force_path_style: true,
            bucket: Some(bucket.into()),
        },
        target: MountTarget::Path(s.mountpoint.clone()),
        options: VfsOptions::default(),
        cache_dir: s.cache_dir.clone(),
    };
    let (args, env) = build_command(&spec);
    assert_eq!(args[1], format!(":s3:{bucket}"));
    assert!(env.iter().any(|(k, v)| k == "RCLONE_S3_ENDPOINT" && v.contains("127.0.0.1")));
    assert!(env.iter().any(|(k, v)| k == "RCLONE_S3_FORCE_PATH_STYLE" && v == "true"));
    assert!(env.iter().any(|(k, v)| k == "RCLONE_S3_PROVIDER" && v == "Other"));

    let mut mount = spawn_rclone(&rclone, &args, &env, &s.mountpoint);
    assert!(wait_ready(&mut mount, 20), "S3 mount never became ready. rclone log:\n{}", mount.stderr());

    let payload = b"hello from an S3 mount\n".to_vec();
    {
        let mut f = std::fs::File::create(s.mountpoint.join("object.txt")).expect("create S3 object via mount");
        f.write_all(&payload).unwrap();
        f.sync_all().ok();
    }
    let readback = std::fs::read(s.mountpoint.join("object.txt")).expect("read back via mount");
    assert_eq!(readback, payload);

    // Verify it reached the server's backing directory.
    let backing = serve.dir.path().join(bucket).join("object.txt");
    let deadline = Instant::now() + Duration::from_secs(25);
    while Instant::now() < deadline {
        if std::fs::metadata(&backing).map(|m| m.len()).unwrap_or(0) == payload.len() as u64 {
            break;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    assert_eq!(std::fs::read(&backing).expect("object on server side"), payload, "S3 object integrity failure");

    drop(mount);
    eprintln!("s3_mount_read_write: object written through the S3 mount and verified in the backing store");
}

// ------------------------------------------------ WebDAV / FTP serve mounts ---

/// A throwaway local server started with `rclone serve <proto>` over a temp
/// directory (used for WebDAV and FTP). Killed on drop.
struct Serve {
    child: Child,
    port: u16,
    dir: tempfile::TempDir,
}

impl Drop for Serve {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Starts `rclone serve <proto>` (webdav|ftp) on a free port, serving a temp dir
/// with basic user/pass auth. Returns `None` if it fails to come up.
fn start_serve(rclone: &Path, proto: &str, user: &str, pass: &str) -> Option<Serve> {
    let dir = tempfile::tempdir().unwrap();
    let port = free_port();
    let child = Command::new(rclone)
        .args(["serve", proto, "--addr"])
        .arg(format!("127.0.0.1:{port}"))
        .args(["--user", user, "--pass", pass])
        .arg(dir.path())
        .env("RCLONE_CONFIG", if cfg!(windows) { "NUL" } else { "/dev/null" })
        .stdin(Stdio::null())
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
    std::thread::sleep(Duration::from_millis(300));
    Some(Serve { child, port, dir })
}

#[test]
#[ignore]
fn webdav_mount_lists_served_files() {
    let Some(rclone) = find_rclone() else {
        eprintln!("rclone not available — skipping webdav_mount_lists_served_files");
        return;
    };
    if !fuse_present() {
        eprintln!("FUSE not available — skipping webdav_mount_lists_served_files");
        return;
    }
    let (user, pass) = ("dav-user", "dav-secret");
    let Some(serve) = start_serve(&rclone, "webdav", user, pass) else {
        eprintln!("`rclone serve webdav` not available — skipping webdav_mount_lists_served_files");
        return;
    };
    // Seed a file the mount must expose.
    std::fs::write(serve.dir.path().join("hello.txt"), b"served over webdav\n").unwrap();

    let s = scratch();
    let spec = MountSpec {
        id: "dav-mnt".into(),
        session_id: "nm-dav".into(),
        session_name: "dav-test".into(),
        backend: Backend::WebDav {
            url: format!("http://127.0.0.1:{}", serve.port),
            vendor: Some("other".into()),
            user: user.into(),
            pass_obscured: Some(obscure(pass)),
            remote_path: None,
        },
        target: MountTarget::Path(s.mountpoint.clone()),
        options: VfsOptions::default(),
        cache_dir: s.cache_dir.clone(),
    };
    let (args, env) = build_command(&spec);
    assert_eq!(args[1], ":webdav:");
    // The obscured password is in the env, never in argv.
    assert!(!args.iter().any(|a| a.contains(pass)), "webdav secret leaked into argv");
    assert!(env.iter().any(|(k, v)| k == "RCLONE_WEBDAV_PASS" && v != pass));
    assert!(env.iter().any(|(k, v)| k == "RCLONE_WEBDAV_URL" && v.contains("127.0.0.1")));

    let mut mount = spawn_rclone(&rclone, &args, &env, &s.mountpoint);
    assert!(wait_ready(&mut mount, 20), "WebDAV mount never became ready. rclone log:\n{}", mount.stderr());

    // The seeded file appears through the mount with its content intact.
    let names: Vec<String> = std::fs::read_dir(&s.mountpoint)
        .expect("read_dir on webdav mount")
        .filter_map(|e| e.ok().map(|e| e.file_name().to_string_lossy().into_owned()))
        .collect();
    assert!(names.contains(&"hello.txt".to_string()), "served file missing from the mount, got: {names:?}");
    assert_eq!(std::fs::read(s.mountpoint.join("hello.txt")).unwrap(), b"served over webdav\n");

    drop(mount);
    eprintln!("webdav_mount_lists_served_files: WebDAV mount listed and read the served file");
}

#[test]
#[ignore]
fn ftp_mount_lists_served_files() {
    let Some(rclone) = find_rclone() else {
        eprintln!("rclone not available — skipping ftp_mount_lists_served_files");
        return;
    };
    if !fuse_present() {
        eprintln!("FUSE not available — skipping ftp_mount_lists_served_files");
        return;
    }
    let (user, pass) = ("ftp-user", "ftp-secret");
    let Some(serve) = start_serve(&rclone, "ftp", user, pass) else {
        eprintln!("`rclone serve ftp` not available — skipping ftp_mount_lists_served_files");
        return;
    };
    std::fs::write(serve.dir.path().join("readme.txt"), b"served over ftp\n").unwrap();

    let s = scratch();
    let spec = MountSpec {
        id: "ftp-mnt".into(),
        session_id: "nm-ftp".into(),
        session_name: "ftp-test".into(),
        backend: Backend::Ftp {
            host: "127.0.0.1".into(),
            port: serve.port,
            user: user.into(),
            pass_obscured: Some(obscure(pass)),
            explicit_tls: false,
            remote_path: None,
        },
        target: MountTarget::Path(s.mountpoint.clone()),
        options: VfsOptions::default(),
        cache_dir: s.cache_dir.clone(),
    };
    let (args, env) = build_command(&spec);
    assert_eq!(args[1], ":ftp:");
    assert!(!args.iter().any(|a| a.contains(pass)), "ftp secret leaked into argv");
    assert!(env.iter().any(|(k, v)| k == "RCLONE_FTP_PASS" && v != pass));
    assert!(env.iter().any(|(k, v)| k == "RCLONE_FTP_HOST" && v == "127.0.0.1"));
    assert!(env.iter().any(|(k, v)| k == "RCLONE_FTP_PORT" && v == &serve.port.to_string()));

    let mut mount = spawn_rclone(&rclone, &args, &env, &s.mountpoint);
    assert!(wait_ready(&mut mount, 20), "FTP mount never became ready. rclone log:\n{}", mount.stderr());

    let names: Vec<String> = std::fs::read_dir(&s.mountpoint)
        .expect("read_dir on ftp mount")
        .filter_map(|e| e.ok().map(|e| e.file_name().to_string_lossy().into_owned()))
        .collect();
    assert!(names.contains(&"readme.txt".to_string()), "served file missing from the mount, got: {names:?}");
    assert_eq!(std::fs::read(s.mountpoint.join("readme.txt")).unwrap(), b"served over ftp\n");

    drop(mount);
    eprintln!("ftp_mount_lists_served_files: FTP mount listed and read the served file");
}
