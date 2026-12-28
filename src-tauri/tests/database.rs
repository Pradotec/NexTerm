//! Integration tests for the persistence layer against a real (in-memory) SQLite database.

use std::collections::HashMap;

use nexterm_lib::database::known_hosts::HostKeyStatus;
use nexterm_lib::database::sessions::BulkSessionUpdate;
use nexterm_lib::database::Db;
use nexterm_lib::models::*;
use nexterm_lib::security::secrets::{MemorySecretStore, SecretStore};
use sqlx::Row;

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
        color: Some("#5B9CF5".into()),
        icon: None,
        description: Some("api node".into()),
        options: SessionOptions {
            keepalive_secs: Some(20),
            startup_command: Some("uptime".into()),
            ..Default::default()
        },
        tags: vec!["api".into(), "eu".into()],
    }
}

#[tokio::test]
async fn session_crud_and_tags() {
    let db = Db::open_memory().await.unwrap();
    let s = db.create_session(ssh_input("api-1", "10.0.0.5")).await.unwrap();
    assert_eq!(s.name, "api-1");
    assert_eq!(s.port, Some(2222));
    assert_eq!(s.tags, vec!["api", "eu"]);
    assert_eq!(s.options.startup_command.as_deref(), Some("uptime"));

    let mut upd = ssh_input("api-1b", "api.internal");
    upd.tags = vec!["EU".into(), "prod".into()];
    let s2 = db.update_session(&s.id, upd).await.unwrap();
    assert_eq!(s2.name, "api-1b");
    assert_eq!(s2.host, "api.internal");
    // Tags are case-insensitive and reuse existing tag rows.
    assert_eq!(s2.tags, vec!["eu", "prod"]);

    let dup = db.duplicate_session(&s.id).await.unwrap();
    assert_eq!(dup.name, "api-1b (copy)");
    assert_ne!(dup.id, s.id);
    assert_eq!(db.list_sessions().await.unwrap().len(), 2);

    let fav = db.set_session_favorite(&s.id, true).await.unwrap();
    assert!(fav.favorite);

    assert_eq!(db.delete_sessions(&[s.id.clone(), dup.id.clone()]).await.unwrap(), 2);
    assert!(db.list_sessions().await.unwrap().is_empty());
    assert!(matches!(db.get_session(&s.id).await, Err(nexterm_lib::error::AppError::NotFound(_))));
}

#[tokio::test]
async fn invalid_sessions_are_rejected() {
    let db = Db::open_memory().await.unwrap();
    assert!(db.create_session(ssh_input("", "x")).await.is_err());
    assert!(db.create_session(ssh_input("x", "evil;rm -rf /")).await.is_err());
    let mut i = ssh_input("x", "h");
    i.folder_id = Some("does-not-exist".into());
    assert!(db.create_session(i).await.is_err());
}

#[tokio::test]
async fn ftp_and_rlogin_sessions_persist() {
    // Regression: the 0001 sessions.protocol CHECK omitted 'ftp' and 'rlogin',
    // so saving either failed with a CHECK error on a fresh database until
    // migration 0005 widened the constraint.
    let db = Db::open_memory().await.unwrap();
    for proto in [Protocol::Ftp, Protocol::Rlogin] {
        let mut i = ssh_input(&format!("{proto:?}"), "10.0.0.9");
        i.protocol = proto;
        let s = db.create_session(i).await.expect("session with the new protocol should persist");
        assert_eq!(s.protocol, proto);
    }
    let all = db.list_sessions().await.unwrap();
    assert!(all.iter().any(|s| s.protocol == Protocol::Ftp), "ftp session persisted");
    assert!(all.iter().any(|s| s.protocol == Protocol::Rlogin), "rlogin session persisted");
}

#[tokio::test]
async fn s3_sessions_persist_with_options() {
    // Regression: adding Protocol::S3 means the sessions.protocol CHECK must
    // allow 's3' (migration 0006). An S3 session needs no host; its endpoint,
    // region, bucket and path-style round-trip through the options JSON.
    let db = Db::open_memory().await.unwrap();
    let mut i = ssh_input("objects", "");
    i.protocol = Protocol::S3;
    i.host = String::new();
    i.username = Some("AKIAEXAMPLE".into());
    i.options = SessionOptions {
        endpoint: Some("https://minio.example.com".into()),
        region: Some("us-east-1".into()),
        bucket: Some("backups".into()),
        path_style: true,
        ..Default::default()
    };
    let s = db.create_session(i).await.expect("s3 session should persist");
    assert_eq!(s.protocol, Protocol::S3);
    assert_eq!(s.host, "");
    assert_eq!(s.username.as_deref(), Some("AKIAEXAMPLE"));

    let got = db.get_session(&s.id).await.unwrap();
    assert_eq!(got.options.endpoint.as_deref(), Some("https://minio.example.com"));
    assert_eq!(got.options.region.as_deref(), Some("us-east-1"));
    assert_eq!(got.options.bucket.as_deref(), Some("backups"));
    assert!(got.options.path_style);
}

#[tokio::test]
async fn sessions_persist_across_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("nexterm.db");
    let id = {
        let db = Db::open(&path).await.unwrap();
        let f = db.create_folder(FolderInput { name: "Prod".into(), parent_id: None, color: None }).await.unwrap();
        let mut i = ssh_input("persisted", "10.1.1.1");
        i.folder_id = Some(f.id.clone());
        i.favorite = true;
        let s = db.create_session(i).await.unwrap();
        db.pool.close().await;
        s.id
    };
    let db = Db::open(&path).await.unwrap();
    let s = db.get_session(&id).await.unwrap();
    assert_eq!(s.name, "persisted");
    assert!(s.favorite);
    assert_eq!(db.list_folders().await.unwrap()[0].name, "Prod");
}

#[tokio::test]
async fn folders_nesting_cycles_and_delete() {
    let db = Db::open_memory().await.unwrap();
    let a = db.create_folder(FolderInput { name: "A".into(), parent_id: None, color: None }).await.unwrap();
    let b =
        db.create_folder(FolderInput { name: "B".into(), parent_id: Some(a.id.clone()), color: None }).await.unwrap();
    let c =
        db.create_folder(FolderInput { name: "C".into(), parent_id: Some(b.id.clone()), color: None }).await.unwrap();

    // Moving A under C would create a cycle.
    assert!(db.move_folder(&a.id, Some(&c.id)).await.is_err());
    assert!(db.move_folder(&a.id, Some(&a.id)).await.is_err());

    let mut i = ssh_input("in-c", "h");
    i.folder_id = Some(c.id.clone());
    let s = db.create_session(i).await.unwrap();

    // Deleting B removes B and C, and the session moves up to A (B's parent).
    db.delete_folder(&b.id).await.unwrap();
    let folders = db.list_folders().await.unwrap();
    assert_eq!(folders.len(), 1);
    assert_eq!(db.get_session(&s.id).await.unwrap().folder_id.as_deref(), Some(a.id.as_str()));

    let renamed = db.rename_folder(&a.id, "  Alpha ").await.unwrap();
    assert_eq!(renamed.name, "Alpha");
    assert!(db.rename_folder(&a.id, "   ").await.is_err());
}

#[tokio::test]
async fn bulk_update_and_move() {
    let db = Db::open_memory().await.unwrap();
    let f = db.create_folder(FolderInput { name: "F".into(), parent_id: None, color: None }).await.unwrap();
    let s1 = db.create_session(ssh_input("s1", "h1")).await.unwrap();
    let s2 = db.create_session(ssh_input("s2", "h2")).await.unwrap();
    let ids = vec![s1.id.clone(), s2.id.clone()];
    db.bulk_update_sessions(
        &ids,
        BulkSessionUpdate {
            folder_id: Some(Some(f.id.clone())),
            environment: Some(Environment::Production),
            favorite: Some(true),
            add_tags: vec!["critical".into()],
            remove_tags: vec!["EU".into()],
        },
    )
    .await
    .unwrap();
    for id in &ids {
        let s = db.get_session(id).await.unwrap();
        assert_eq!(s.folder_id.as_deref(), Some(f.id.as_str()));
        assert_eq!(s.environment, Environment::Production);
        assert!(s.favorite);
        assert_eq!(s.tags, vec!["api", "critical"]);
    }
    db.move_sessions(&ids, None).await.unwrap();
    assert!(db.get_session(&s1.id).await.unwrap().folder_id.is_none());
}

#[tokio::test]
async fn credentials_never_reach_the_database() {
    let db = Db::open_memory().await.unwrap();
    let vault = MemorySecretStore::default();
    let c = db
        .create_credential(
            CredentialInput {
                name: "root pw".into(),
                kind: CredentialKind::Password,
                username: Some("root".into()),
                description: None,
                secret: Some("S3cr3t-Value!".into()),
            },
            &vault,
        )
        .await
        .unwrap();
    assert!(c.has_secret);
    assert_eq!(db.resolve_secret(&c.id, &vault).await.unwrap().as_deref(), Some("S3cr3t-Value!"));

    // Scan every text column of every table: the secret must not appear anywhere.
    let tables: Vec<String> =
        sqlx::query_scalar("SELECT name FROM sqlite_master WHERE type='table'").fetch_all(&db.pool).await.unwrap();
    for t in tables {
        let rows = sqlx::query(&format!("SELECT * FROM \"{t}\"")).fetch_all(&db.pool).await.unwrap();
        for r in rows {
            for i in 0..r.len() {
                if let Ok(Some(v)) = r.try_get::<Option<String>, _>(i) {
                    assert!(!v.contains("S3cr3t-Value!"), "secret leaked into table {t}");
                }
            }
        }
    }

    // Update without secret keeps it; empty secret clears it.
    let c2 = db
        .update_credential(
            &c.id,
            CredentialInput {
                name: "root".into(),
                kind: CredentialKind::Password,
                username: None,
                description: None,
                secret: None,
            },
            &vault,
        )
        .await
        .unwrap();
    assert!(c2.has_secret);
    let c3 = db
        .update_credential(
            &c.id,
            CredentialInput {
                name: "root".into(),
                kind: CredentialKind::Password,
                username: None,
                description: None,
                secret: Some(String::new()),
            },
            &vault,
        )
        .await
        .unwrap();
    assert!(!c3.has_secret);

    // Sessions referencing a deleted credential fall back to "ask".
    let mut i = ssh_input("uses-cred", "h");
    i.credential_id = Some(c.id.clone());
    let s = db.create_session(i).await.unwrap();
    db.delete_credential(&c.id, &vault).await.unwrap();
    assert!(db.get_session(&s.id).await.unwrap().credential_id.is_none());
    assert_eq!(vault.get(&nexterm_lib::security::secrets::vault_ref(&c.id)).unwrap(), None);
}

#[tokio::test]
async fn export_import_roundtrip_without_secrets() {
    let db = Db::open_memory().await.unwrap();
    let vault = MemorySecretStore::default();
    let cred = db
        .create_credential(
            CredentialInput {
                name: "pw".into(),
                kind: CredentialKind::Password,
                username: None,
                description: None,
                secret: Some("hunter2".into()),
            },
            &vault,
        )
        .await
        .unwrap();
    let parent = db.create_folder(FolderInput { name: "Clients".into(), parent_id: None, color: None }).await.unwrap();
    let child = db
        .create_folder(FolderInput { name: "ACME".into(), parent_id: Some(parent.id.clone()), color: None })
        .await
        .unwrap();
    let mut i = ssh_input("acme-web", "acme.example.com");
    i.folder_id = Some(child.id.clone());
    i.credential_id = Some(cred.id.clone());
    db.create_session(i).await.unwrap();

    let export = db.export_sessions(None).await.unwrap();
    let json = serde_json::to_string(&export).unwrap();
    assert!(!json.contains("hunter2"));
    assert!(!json.contains(&cred.id), "credential references must not be exported");

    let target = Db::open_memory().await.unwrap();
    let back: nexterm_lib::database::sessions::SessionExport = serde_json::from_str(&json).unwrap();
    let report = target.import_sessions(back).await.unwrap();
    assert_eq!(report.sessions, 1);
    assert_eq!(report.folders, 2);
    let s = &target.list_sessions().await.unwrap()[0];
    let folders = target.list_folders().await.unwrap();
    let acme = folders.iter().find(|f| f.name == "ACME").unwrap();
    let clients = folders.iter().find(|f| f.name == "Clients").unwrap();
    assert_eq!(s.folder_id.as_deref(), Some(acme.id.as_str()));
    assert_eq!(acme.parent_id.as_deref(), Some(clients.id.as_str()));
    assert_eq!(s.tags, vec!["api", "eu"]);

    let mut bad: nexterm_lib::database::sessions::SessionExport = serde_json::from_str(&json).unwrap();
    bad.format = "something-else".into();
    assert!(target.import_sessions(bad).await.is_err());
}

#[tokio::test]
async fn known_hosts_trust_flow() {
    let db = Db::open_memory().await.unwrap();
    let prompt = HostKeyPrompt {
        host: "Server.Example.com".into(),
        port: 22,
        key_type: "ssh-ed25519".into(),
        fingerprint: "SHA256:abc".into(),
        public_key: "ssh-ed25519 AAAAkey1".into(),
    };
    assert_eq!(
        db.check_host_key("server.example.com", 22, "ssh-ed25519", "ssh-ed25519 AAAAkey1").await.unwrap(),
        HostKeyStatus::Unknown
    );
    db.trust_host_key(&prompt).await.unwrap();
    assert_eq!(
        db.check_host_key("server.example.com", 22, "ssh-ed25519", "ssh-ed25519 AAAAkey1").await.unwrap(),
        HostKeyStatus::Trusted
    );
    assert_eq!(
        db.check_host_key("server.example.com", 22, "ssh-ed25519", "ssh-ed25519 AAAAother").await.unwrap(),
        HostKeyStatus::Mismatch
    );
    assert_eq!(
        db.check_host_key("server.example.com", 2222, "ssh-ed25519", "ssh-ed25519 AAAAkey1").await.unwrap(),
        HostKeyStatus::Unknown
    );
    let list = db.list_known_hosts().await.unwrap();
    assert_eq!(list.len(), 1);
    db.remove_known_host(&list[0].id).await.unwrap();
    assert!(db.list_known_hosts().await.unwrap().is_empty());
}

#[tokio::test]
async fn settings_and_layouts() {
    let db = Db::open_memory().await.unwrap();
    let mut v = HashMap::new();
    v.insert("terminal.fontSize".to_string(), serde_json::json!(15));
    v.insert("appearance.theme".to_string(), serde_json::json!("light"));
    db.set_settings(v).await.unwrap();
    let s = db.get_settings().await.unwrap();
    assert_eq!(s["terminal.fontSize"], serde_json::json!(15));

    let mut bad = HashMap::new();
    bad.insert("bad key; drop table".to_string(), serde_json::json!(1));
    assert!(db.set_settings(bad).await.is_err());

    db.save_layout("main", &serde_json::json!({"tabs": []})).await.unwrap();
    db.save_layout("main", &serde_json::json!({"tabs": [1]})).await.unwrap();
    assert_eq!(db.get_layout("main").await.unwrap(), Some(serde_json::json!({"tabs": [1]})));
    db.reset_settings().await.unwrap();
    assert!(db.get_settings().await.unwrap().is_empty());
}

#[tokio::test]
async fn history_filtering_stats_and_recent() {
    let db = Db::open_memory().await.unwrap();
    let s = db.create_session(ssh_input("hist", "10.9.9.9")).await.unwrap();
    db.record_connection_event(&s, "attempt", None).await.unwrap();
    db.record_connection_event(&s, "error", Some("connection refused")).await.unwrap();
    db.record_connection_event(&s, "connected", None).await.unwrap();
    db.mark_session_connected(&s.id).await.unwrap();

    let all = db.list_connection_history(HistoryQuery::default()).await.unwrap();
    assert_eq!(all.len(), 3);
    let errs =
        db.list_connection_history(HistoryQuery { event: Some("error".into()), ..Default::default() }).await.unwrap();
    assert_eq!(errs.len(), 1);
    let search = db
        .list_connection_history(HistoryQuery { search: Some("refused".into()), ..Default::default() })
        .await
        .unwrap();
    assert_eq!(search.len(), 1);
    // LIKE wildcards in user input are escaped.
    let wildcard =
        db.list_connection_history(HistoryQuery { search: Some("%".into()), ..Default::default() }).await.unwrap();
    assert_eq!(wildcard.len(), 0);

    let stats = db.dashboard_stats().await.unwrap();
    assert_eq!(stats.total_sessions, 1);
    assert_eq!(stats.failures_24h, 1);
    assert_eq!(stats.connections_24h, 1);
    assert_eq!(db.recent_session_ids(5).await.unwrap(), vec![s.id.clone()]);
    assert!(db.get_session(&s.id).await.unwrap().last_connected_at.is_some());

    // Retention disabled (0 days, 0 rows) prunes nothing.
    assert_eq!(db.prune_history(0, 0).await.unwrap().total, 0);
    assert_eq!(db.clear_connection_history().await.unwrap(), 3);
}

#[tokio::test]
async fn tunnels_macros_and_activity() {
    let db = Db::open_memory().await.unwrap();
    let s = db.create_session(ssh_input("web", "10.0.0.1")).await.unwrap();
    let input = |port| TunnelInput {
        name: "mysql".into(),
        session_id: s.id.clone(),
        kind: TunnelKind::Local,
        bind_address: "127.0.0.1".into(),
        bind_port: port,
        target_host: Some("127.0.0.1".into()),
        target_port: Some(3306),
        auto_start: true,
    };
    let t = db.save_tunnel(None, input(3307)).await.unwrap();
    // Same local port twice is refused.
    assert!(matches!(db.save_tunnel(None, input(3307)).await, Err(nexterm_lib::error::AppError::Conflict(_))));
    // Editing the same tunnel keeps its port.
    db.save_tunnel(Some(&t.id), input(3307)).await.unwrap();
    assert_eq!(db.auto_start_tunnels(&s.id).await.unwrap().len(), 1);
    // Deleting the session removes its tunnels.
    let m = db
        .save_macro(
            None,
            MacroInput {
                name: "health".into(),
                description: None,
                shortcut: Some("Ctrl+Alt+H".into()),
                protocols: vec!["ssh".into()],
                steps: vec![
                    MacroStep {
                        kind: MacroStepKind::Command,
                        value: "uptime".into(),
                        condition: StepCondition::Always,
                    },
                    MacroStep { kind: MacroStepKind::Delay, value: "250".into(), condition: StepCondition::Always },
                    MacroStep {
                        kind: MacroStepKind::Command,
                        value: "df -h".into(),
                        condition: StepCondition::IfFailed,
                    },
                ],
            },
        )
        .await
        .unwrap();
    assert_eq!(m.steps.len(), 3);
    assert_eq!(m.steps[2].value, "df -h");
    assert_eq!(m.steps[2].condition, StepCondition::IfFailed);
    db.record_command(Some(&s.id), "uptime", "multi_exec", Some(0)).await.unwrap();
    db.log_activity("tunnel", Some(&s.id), "Tunnel started", None, "ok").await.unwrap();
    db.log_activity("network", Some("missing-session"), "Ping", None, "ok").await.unwrap();
    assert_eq!(db.list_command_history(10).await.unwrap()[0].session_name.as_deref(), Some("web"));
    let act = db.list_activity(ActivityQuery { category: Some("tunnel".into()), ..Default::default() }).await.unwrap();
    assert_eq!(act.len(), 1);
    db.delete_sessions(std::slice::from_ref(&s.id)).await.unwrap();
    assert!(db.list_tunnels().await.unwrap().is_empty());
    db.delete_macro(&m.id).await.unwrap();
    assert!(db.list_macros().await.unwrap().is_empty());
}

#[tokio::test]
async fn ssh_config_import_creates_sessions_and_links_jump_hosts() {
    use nexterm_lib::commands::sessions::import_ssh_hosts;
    use nexterm_lib::ssh::config::parse_str;
    let db = Db::open_memory().await.unwrap();
    let home = std::path::Path::new("/nonexistent-home");
    let hosts = parse_str(
        "Host bastion\n HostName bastion.example.com\n User jump\n\
         Host app\n HostName 10.0.0.20\n User deploy\n ProxyJump bastion\n IdentityFile /keys/app\n ForwardAgent yes\n\
         Host other\n HostName 10.0.0.30\n ProxyJump nowhere\n\
         Host bad\n HostName -oProxyCommand=x\n",
        home,
    );
    let all: Vec<String> = hosts.iter().map(|h| h.alias.clone()).collect();
    let r = import_ssh_hosts(&db, &hosts, &all, None, home).await.unwrap();
    assert_eq!(r.sessions, 3, "{:?}", r.skipped);
    assert!(r.skipped.iter().any(|s| s.starts_with("bad:")), "invalid host names are refused");
    assert!(r.skipped.iter().any(|s| s.contains("'nowhere'")));

    let sessions = db.list_sessions().await.unwrap();
    let bastion = sessions.iter().find(|s| s.name == "bastion").unwrap();
    let app = sessions.iter().find(|s| s.name == "app").unwrap();
    assert_eq!(app.options.jump_host.as_ref().and_then(|j| j.session_id.clone()), Some(bastion.id.clone()));
    assert_eq!(app.auth_method, AuthMethod::Key);
    assert_eq!(app.private_key_path.as_deref(), Some("/keys/app"));
    assert!(app.options.agent_forwarding);
    assert_eq!(bastion.auth_method, AuthMethod::Password, "no key file found: password");
    assert_eq!(app.tags, vec!["ssh-config".to_string()]);

    // Importing again skips everything.
    let r = import_ssh_hosts(&db, &hosts, &all, None, home).await.unwrap();
    assert_eq!(r.sessions, 0);
    assert_eq!(db.list_sessions().await.unwrap().len(), 3);
}

/// Performance check for the "50+ configured servers" design target (run with
/// `cargo test --release --test database perf_many_sessions -- --ignored --nocapture`).
#[tokio::test]
#[ignore]
async fn perf_many_sessions() {
    use std::time::Instant;
    let n: usize = std::env::var("NEXTERM_PERF_SESSIONS").ok().and_then(|v| v.parse().ok()).unwrap_or(1000);
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("nexterm.db");
    let db = Db::open(&path).await.unwrap();
    let mut folders = Vec::new();
    for f in 0..20 {
        folders.push(
            db.create_folder(FolderInput { name: format!("team-{f}"), parent_id: None, color: None }).await.unwrap().id,
        );
    }
    let t = Instant::now();
    let mut ids = Vec::new();
    for i in 0..n {
        let mut s = ssh_input(&format!("srv-{i:04}"), &format!("10.{}.{}.{}", i / 65536, (i / 256) % 256, i % 256));
        s.folder_id = Some(folders[i % folders.len()].clone());
        ids.push(db.create_session(s).await.unwrap().id);
    }
    let create = t.elapsed();
    let t = Instant::now();
    let all = db.list_sessions().await.unwrap();
    let list = t.elapsed();
    assert_eq!(all.len(), n);
    let t = Instant::now();
    db.bulk_update_sessions(&ids[..n / 2], BulkSessionUpdate { favorite: Some(true), ..Default::default() })
        .await
        .unwrap();
    let bulk = t.elapsed();
    db.pool.close().await;
    let t = Instant::now();
    let db = Db::open(&path).await.unwrap();
    let all = db.list_sessions().await.unwrap();
    let reopen = t.elapsed();
    assert_eq!(all.iter().filter(|s| s.favorite).count(), n / 2);
    eprintln!(
        "PERF {n} sessions: create {:.2} ms/session; list {} ms; bulk-update {} in {} ms; reopen+list {} ms; db size {} KiB",
        create.as_secs_f64() * 1000.0 / n as f64,
        list.as_millis(),
        n / 2,
        bulk.as_millis(),
        reopen.as_millis(),
        std::fs::metadata(&path).unwrap().len() / 1024
    );
}

#[tokio::test]
async fn activity_log_filters_and_csv_export() {
    use nexterm_lib::commands::audit::activity_to_csv;
    let db = Db::open_memory().await.unwrap();
    let s = db.create_session(ssh_input("web", "10.0.0.9")).await.unwrap();

    db.log_activity("tunnel", Some(&s.id), "Tunnel started", Some("local:5432"), "ok").await.unwrap();
    db.log_activity("transfer", Some(&s.id), "Uploaded report.csv", Some("a → b"), "ok").await.unwrap();
    db.log_activity("transfer", None, "Downloaded big.iso", None, "error").await.unwrap();
    db.log_activity("system", None, "Backup created", None, "ok").await.unwrap();

    // Multi-category filter keeps only the requested categories.
    let q = ActivityQuery { categories: Some(vec!["transfer".into(), "system".into()]), ..Default::default() };
    let rows = db.list_activity(q).await.unwrap();
    assert_eq!(rows.len(), 3);
    assert!(rows.iter().all(|r| r.category == "transfer" || r.category == "system"));

    // session_id filter restricts to one session.
    let q = ActivityQuery { session_id: Some(s.id.clone()), ..Default::default() };
    let rows = db.list_activity(q).await.unwrap();
    assert_eq!(rows.len(), 2, "two rows reference the created session");

    // Text search matches title/detail, newest first.
    let q = ActivityQuery { search: Some("report".into()), ..Default::default() };
    let rows = db.list_activity(q).await.unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].title, "Uploaded report.csv");

    // Combined category + search.
    let q = ActivityQuery {
        categories: Some(vec!["transfer".into()]),
        search: Some("Downloaded".into()),
        ..Default::default()
    };
    let rows = db.list_activity(q).await.unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].status, "error");

    // CSV export carries a header and one row per entry.
    let all = db.list_activity(ActivityQuery::default()).await.unwrap();
    let csv = activity_to_csv(&all);
    assert!(csv.starts_with("time,category,title,detail,status,session\r\n"));
    assert_eq!(csv.matches("\r\n").count(), all.len() + 1);
}
