//! SSH keys, tunnels, multi-execution, macros, command history and activity.

use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::State;

use crate::commands::terminal::{open_ssh, resolve_chain, resolve_target, OneTimeSecret};
use crate::database::tools::NewKey;
use crate::error::{AppError, AppResult};
use crate::models::{
    ActivityEntry, ActivityQuery, CommandRecord, CredentialInput, CredentialKind, Macro, MacroInput, MacroStep,
    MacroStepKind, Protocol, SshKey, StepCondition, Tunnel, TunnelInput, TunnelKind,
};
use crate::security::dangerous::dangerous_reason;
use crate::ssh::{self, ForwardMap};
use crate::state::AppState;
use crate::terminal::TermInput;
use crate::tunnels::{ReconnectCtx, TunnelManager, TunnelStatus};

// ------------------------------------------------------------ ssh keys ---

#[tauri::command]
pub async fn list_ssh_keys(state: State<'_, AppState>) -> AppResult<Vec<SshKey>> {
    state.db.list_ssh_keys().await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateKeyRequest {
    pub name: String,
    pub kind: String,
    pub bits: Option<u32>,
    pub comment: Option<String>,
    /// Write-only. Encrypts the private key file.
    pub passphrase: Option<String>,
    /// Also store the passphrase in the OS vault and link it to the key.
    #[serde(default)]
    pub remember_passphrase: bool,
}

impl std::fmt::Debug for GenerateKeyRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "GenerateKeyRequest({}, {})", self.name, self.kind)
    }
}

fn key_file_name(name: &str) -> String {
    let slug: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c.to_ascii_lowercase() } else { '_' })
        .collect();
    format!("{}_{}", slug.trim_matches('_'), &crate::models::new_id()[..8])
}

#[tauri::command]
pub async fn generate_ssh_key(state: State<'_, AppState>, request: GenerateKeyRequest) -> AppResult<SshKey> {
    let dir = state.paths.data_dir.join("keys");
    let file = key_file_name(&request.name);
    let comment = request.comment.clone().unwrap_or_else(|| format!("{}@nexterm", request.name.trim()));
    let (kind, bits, pass) = (request.kind.clone(), request.bits, request.passphrase.clone());
    let (path, info) =
        tokio::task::spawn_blocking(move || ssh::keys::generate(&dir, &file, &kind, bits, &comment, pass.as_deref()))
            .await
            .map_err(|e| AppError::Other(e.to_string()))??;
    let key = state
        .db
        .insert_ssh_key(NewKey {
            name: &request.name,
            key_type: &info.key_type,
            fingerprint: &info.fingerprint,
            public_key: &info.public_key,
            private_key_path: &path.to_string_lossy(),
            managed: true,
            encrypted: info.encrypted,
        })
        .await?;
    if request.remember_passphrase {
        if let Some(p) = request.passphrase.filter(|p| !p.is_empty()) {
            let cred = state
                .db
                .create_credential(
                    CredentialInput {
                        name: format!("{} (key passphrase)", key.name),
                        kind: CredentialKind::Passphrase,
                        username: None,
                        description: Some("Created by the SSH key manager".into()),
                        secret: Some(p),
                    },
                    state.vault.as_ref(),
                )
                .await?;
            return state.db.update_ssh_key(&key.id, &key.name, Some(&cred.id)).await;
        }
    }
    Ok(key)
}

/// Registers an existing private key file (the file stays where it is).
#[tauri::command]
pub async fn import_ssh_key(state: State<'_, AppState>, name: String, path: String) -> AppResult<SshKey> {
    let p = crate::filesystem::require_absolute(&ssh::expand_home(&path))?;
    let info = tokio::task::spawn_blocking({
        let p = p.clone();
        move || ssh::keys::inspect(&p)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))??;
    let existing = state.db.list_ssh_keys().await?;
    if let Some(k) = existing.iter().find(|k| k.fingerprint.as_deref() == Some(&info.fingerprint)) {
        return Err(AppError::Conflict(format!("this key is already registered as '{}'", k.name)));
    }
    let name = if name.trim().is_empty() {
        p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "Imported key".into())
    } else {
        name
    };
    state
        .db
        .insert_ssh_key(NewKey {
            name: &name,
            key_type: &info.key_type,
            fingerprint: &info.fingerprint,
            public_key: &info.public_key,
            private_key_path: &p.to_string_lossy(),
            managed: false,
            encrypted: info.encrypted,
        })
        .await
}

#[tauri::command]
pub async fn update_ssh_key(
    state: State<'_, AppState>,
    id: String,
    name: String,
    passphrase_credential_id: Option<String>,
) -> AppResult<SshKey> {
    state.db.update_ssh_key(&id, &name, passphrase_credential_id.as_deref()).await
}

/// Removes a key. Files generated by NexTerm are deleted only when asked;
/// imported key files are never touched.
#[tauri::command]
pub async fn delete_ssh_key(state: State<'_, AppState>, id: String, delete_file: bool) -> AppResult<()> {
    let key = state.db.delete_ssh_key(&id).await?;
    if delete_file && key.managed {
        if let Some(p) = key.private_key_path {
            let keys_dir = state.paths.data_dir.join("keys");
            let path = std::path::PathBuf::from(&p);
            if path.starts_with(&keys_dir) {
                let _ = std::fs::remove_file(&path);
                let _ = std::fs::remove_file(path.with_extension("pub"));
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn ssh_key_usage(state: State<'_, AppState>, id: String) -> AppResult<Vec<(String, String)>> {
    state.db.sessions_using_key(&id).await
}

/// Writes the public key to a file chosen by the user.
#[tauri::command]
pub async fn export_public_key(state: State<'_, AppState>, id: String, path: String) -> AppResult<()> {
    let key = state.db.get_ssh_key(&id).await?;
    let public = key.public_key.ok_or_else(|| AppError::Validation("this key has no public key".into()))?;
    let p = crate::filesystem::require_absolute(&path)?;
    std::fs::write(p, format!("{public}\n"))?;
    Ok(())
}

// ------------------------------------------------------------- tunnels ---

#[tauri::command]
pub async fn list_tunnels(state: State<'_, AppState>) -> AppResult<Vec<Tunnel>> {
    state.db.list_tunnels().await
}

#[tauri::command]
pub async fn save_tunnel(state: State<'_, AppState>, id: Option<String>, input: TunnelInput) -> AppResult<Tunnel> {
    if let Some(id) = &id {
        if state.tunnels.is_running(id) {
            return Err(AppError::Validation("stop the tunnel before editing it".into()));
        }
    }
    state.db.save_tunnel(id.as_deref(), input).await
}

#[tauri::command]
pub async fn delete_tunnel(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.tunnels.forget(&id);
    state.db.delete_tunnel(&id).await
}

#[tauri::command]
pub fn tunnels_subscribe(state: State<'_, AppState>, on_event: Channel<TunnelStatus>) -> Vec<TunnelStatus> {
    state.tunnels.subscribe(on_event);
    state.tunnels.statuses()
}

pub(crate) async fn start_tunnel_inner(state: &AppState, id: &str, secret: Option<&OneTimeSecret>) -> AppResult<()> {
    let t = state.db.get_tunnel(id).await?;
    state.tunnels.mark_starting(&t.id)?;
    let result = async {
        let listener = match t.kind {
            TunnelKind::Remote => None,
            _ => Some(TunnelManager::bind_local(&t).await?),
        };
        let session = state.db.get_session(&t.session_id).await?;
        let target = resolve_target(&state.db, state.vault.as_ref(), &session, secret).await?;
        let jumps = resolve_chain(&state.db, state.vault.as_ref(), &session).await?;
        let forwards = ForwardMap::default();
        // Keep the resolved path (credentials included) so the supervisor can
        // rebuild the connection, through the jump chain, if it drops.
        let reconnect = ReconnectCtx { db: state.db.clone(), target: target.clone(), jumps: jumps.clone() };
        let (handle, jumps) = ssh::connect_chain_with_forwards(&state.db, target, jumps, forwards.clone()).await?;
        state.tunnels.start(t.clone(), listener, handle, jumps, forwards, Some(reconnect)).await
    }
    .await;
    let detail = match t.kind {
        TunnelKind::Dynamic => format!("SOCKS5 {}:{}", t.bind_address, t.bind_port),
        TunnelKind::Local => format!(
            "{}:{} → {}:{}",
            t.bind_address,
            t.bind_port,
            t.target_host.clone().unwrap_or_default(),
            t.target_port.unwrap_or(0)
        ),
        TunnelKind::Remote => format!(
            "remote {}:{} → {}:{}",
            t.bind_address,
            t.bind_port,
            t.target_host.clone().unwrap_or_default(),
            t.target_port.unwrap_or(0)
        ),
    };
    match &result {
        Ok(()) => {
            let _ = state
                .db
                .log_activity(
                    "tunnel",
                    Some(&t.session_id),
                    &format!("Tunnel '{}' started", t.name),
                    Some(&detail),
                    "ok",
                )
                .await;
        }
        Err(e) => {
            if matches!(e, AppError::AuthRequired(_) | AppError::HostKeyUnknown(_)) {
                state.tunnels.stop(&t.id);
            } else {
                state.tunnels.mark_error(&t.id, e);
                let _ = state
                    .db
                    .log_activity(
                        "tunnel",
                        Some(&t.session_id),
                        &format!("Tunnel '{}' failed", t.name),
                        Some(&e.to_string()),
                        "error",
                    )
                    .await;
            }
        }
    }
    result
}

#[tauri::command]
pub async fn start_tunnel(state: State<'_, AppState>, id: String, secret: Option<OneTimeSecret>) -> AppResult<()> {
    start_tunnel_inner(&state, &id, secret.as_ref()).await
}

#[tauri::command]
pub async fn stop_tunnel(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let t = state.db.get_tunnel(&id).await?;
    state.tunnels.stop(&id);
    let _ = state
        .db
        .log_activity("tunnel", Some(&t.session_id), &format!("Tunnel '{}' stopped", t.name), None, "info")
        .await;
    Ok(())
}

/// Starts tunnels explicitly marked "start with session" (saved credentials only).
pub(crate) async fn auto_start_tunnels(state: &AppState, session_id: &str) {
    let Ok(list) = state.db.auto_start_tunnels(session_id).await else { return };
    for t in list {
        if !state.tunnels.is_running(&t.id) {
            let _ = start_tunnel_inner(state, &t.id, None).await;
        }
    }
}

// ------------------------------------------------------ multi-execution ---

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MultiExecRequest {
    pub session_ids: Vec<String>,
    pub steps: Vec<MacroStep>,
    #[serde(default = "default_timeout")]
    pub timeout_secs: u64,
    /// Stop a server's remaining steps after the first failing one.
    #[serde(default = "yes")]
    pub stop_on_error: bool,
    /// Required when a step looks destructive.
    #[serde(default)]
    pub confirm_dangerous: bool,
    /// For history: "multi_exec" or "macro".
    #[serde(default)]
    pub source: Option<String>,
    pub label: Option<String>,
}

fn default_timeout() -> u64 {
    60
}
fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ExecStatus {
    Pending,
    Connecting,
    Running,
    Ok,
    Failed,
    Skipped,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecEvent {
    pub run_id: String,
    pub session_id: String,
    pub session_name: String,
    pub host: String,
    pub status: ExecStatus,
    pub step: usize,
    pub exit_code: Option<u32>,
    /// Output of the step just finished (stdout + stderr, truncated).
    pub output: Option<String>,
    pub message: Option<String>,
    pub duration_ms: u128,
}

const MAX_TARGETS: usize = 100;
const MAX_OUTPUT: usize = 256 * 1024;

/// Returns the reason the first destructive step was flagged, if any.
#[tauri::command]
pub fn check_dangerous(commands: Vec<String>) -> Option<String> {
    commands.iter().find_map(|c| dangerous_reason(c).map(|r| format!("{r}: {c}")))
}

async fn record_commands_enabled(state: &AppState) -> bool {
    state
        .db
        .get_settings()
        .await
        .ok()
        .and_then(|s| s.get("history.commandHistory").and_then(|v| v.as_bool()))
        .unwrap_or(true)
}

/// Runs non-interactive commands on several SSH servers in parallel. Each
/// server gets its own connection with saved credentials; servers that
/// need a prompt are reported as skipped, never silently ignored.
#[tauri::command]
pub async fn multi_exec_run(
    state: State<'_, AppState>,
    request: MultiExecRequest,
    on_event: Channel<ExecEvent>,
) -> AppResult<String> {
    if request.session_ids.is_empty() {
        return Err(AppError::Validation("select at least one server".into()));
    }
    if request.session_ids.len() > MAX_TARGETS {
        return Err(AppError::Validation(format!("at most {MAX_TARGETS} servers per run")));
    }
    let mut input = MacroInput {
        name: "run".into(),
        description: None,
        shortcut: None,
        protocols: vec![],
        steps: request.steps.clone(),
    };
    input.validate()?;
    if !request.confirm_dangerous {
        if let Some(reason) = check_dangerous(
            input.steps.iter().filter(|s| s.kind == MacroStepKind::Command).map(|s| s.value.clone()).collect(),
        ) {
            return Err(AppError::Validation(format!("confirmation required — {reason}")));
        }
    } else if let Some(reason) =
        input.steps.iter().filter(|s| s.kind == MacroStepKind::Command).find_map(|s| dangerous_reason(&s.value))
    {
        // Audit trail: a command flagged as destructive was explicitly
        // confirmed by the user. Log only the reason, never the command text.
        let n = request.session_ids.len();
        let _ = state
            .db
            .log_activity(
                "system",
                None,
                &format!("Dangerous command confirmed on {n} server{}", if n == 1 { "" } else { "s" }),
                Some(reason),
                "warn",
            )
            .await;
    }
    let run_id = crate::models::new_id();
    let timeout = Duration::from_secs(request.timeout_secs.clamp(1, 3600));
    let record = record_commands_enabled(&state).await;
    let source = request.source.clone().unwrap_or_else(|| "multi_exec".into());
    let summary: String = input
        .steps
        .iter()
        .filter(|s| s.kind == MacroStepKind::Command)
        .map(|s| s.value.as_str())
        .collect::<Vec<_>>()
        .join(" ; ");

    let mut tasks = Vec::new();
    for sid in &request.session_ids {
        let session = match state.db.get_session(sid).await {
            Ok(s) => s,
            Err(e) => {
                let _ = on_event.send(ExecEvent {
                    run_id: run_id.clone(),
                    session_id: sid.clone(),
                    session_name: sid.clone(),
                    host: String::new(),
                    status: ExecStatus::Skipped,
                    step: 0,
                    exit_code: None,
                    output: None,
                    message: Some(e.to_string()),
                    duration_ms: 0,
                });
                continue;
            }
        };
        let ev = {
            let run_id = run_id.clone();
            let ch = on_event.clone();
            let (sid, name, host) = (session.id.clone(), session.name.clone(), session.host.clone());
            move |status: ExecStatus,
                  step: usize,
                  exit_code: Option<u32>,
                  output: Option<String>,
                  message: Option<String>,
                  started: Instant| {
                let _ = ch.send(ExecEvent {
                    run_id: run_id.clone(),
                    session_id: sid.clone(),
                    session_name: name.clone(),
                    host: host.clone(),
                    status,
                    step,
                    exit_code,
                    output,
                    message,
                    duration_ms: started.elapsed().as_millis(),
                });
            }
        };
        if !matches!(session.protocol, Protocol::Ssh | Protocol::Sftp) {
            ev(ExecStatus::Skipped, 0, None, None, Some("not an SSH session".into()), Instant::now());
            continue;
        }
        let steps = input.steps.clone();
        let st = state.inner();
        let db = st.db.clone();
        let source = source.clone();
        let stop_on_error = request.stop_on_error;
        tasks.push(async move {
            let started = Instant::now();
            ev(ExecStatus::Connecting, 0, None, None, None, started);
            let conn = tokio::time::timeout(timeout, open_ssh(st, &session, None)).await;
            let (handle, jumps) = match conn {
                Ok(Ok(c)) => c,
                Ok(Err(e)) => {
                    let msg = match e {
                        AppError::AuthRequired(_) => {
                            "skipped: needs a password — attach a saved credential or key".to_string()
                        }
                        AppError::HostKeyUnknown(_) => {
                            "skipped: host key not trusted yet — connect once to verify it".to_string()
                        }
                        other => other.to_string(),
                    };
                    let status = if msg.starts_with("skipped") { ExecStatus::Skipped } else { ExecStatus::Failed };
                    ev(status, 0, None, None, Some(msg), started);
                    return;
                }
                Err(_) => {
                    ev(ExecStatus::Failed, 0, None, None, Some("connection timed out".into()), started);
                    return;
                }
            };
            let outcome = run_steps(
                &steps,
                |i, step| {
                    let (handle, db, session, source, ev) = (&handle, &db, &session, &source, &ev);
                    async move {
                        ev(ExecStatus::Running, i, None, None, Some(step.value.clone()), started);
                        let r = tokio::time::timeout(timeout, ssh::exec(handle, &step.value, MAX_OUTPUT)).await;
                        let (code, out, msg) = match r {
                            Ok(Ok((code, out))) => (code, Some(out), None),
                            Ok(Err(e)) => (None, None, Some(e.to_string())),
                            Err(_) => (None, None, Some(format!("timed out after {} s", timeout.as_secs()))),
                        };
                        if record {
                            let _ =
                                db.record_command(Some(&session.id), &step.value, source, code.map(|c| c as i64)).await;
                        }
                        let ok = code == Some(0);
                        ev(if ok { ExecStatus::Running } else { ExecStatus::Failed }, i, code, out, msg, started);
                        (ok, code)
                    }
                },
                |i, step| {
                    let why = match step.condition {
                        StepCondition::IfSucceeded => "skipped: the previous command failed",
                        _ => "skipped: the previous command succeeded",
                    };
                    ev(ExecStatus::Running, i, None, None, Some(why.into()), started);
                },
                stop_on_error,
            )
            .await;
            let (failed, last_code) = (outcome.failed, outcome.last_code);
            ev(if failed { ExecStatus::Failed } else { ExecStatus::Ok }, steps.len(), last_code, None, None, started);
            let _ = handle.disconnect(russh::Disconnect::ByApplication, "", "en").await;
            for j in jumps.into_iter().rev() {
                let _ = j.disconnect(russh::Disconnect::ByApplication, "", "en").await;
            }
        });
    }
    let n = request.session_ids.len();
    let title = request.label.clone().unwrap_or_else(|| format!("Ran on {n} server{}", if n == 1 { "" } else { "s" }));
    let category = if source == "macro" { "macro" } else { "multi_exec" };
    let _ = state.db.log_activity(category, None, &title, Some(&summary), "info").await;
    // Run all servers concurrently; the command returns once everything finished.
    futures_join_all(tasks).await;
    Ok(run_id)
}

pub struct StepsOutcome {
    pub failed: bool,
    pub last_code: Option<u32>,
}

/// Runs macro steps in order, honouring delays and step conditions.
///
/// A failed command counts as *handled* when an "if previous failed" step
/// follows it before the next unconditional command: the run then goes on (even with stop-on-error)
/// and the handler's own result decides. Otherwise the failure marks the run
/// failed and, with `stop_on_error`, stops it. Steps whose condition is not met
/// are reported through `on_skip` and never executed.
pub async fn run_steps<'a, F, Fut>(
    steps: &'a [MacroStep],
    mut exec: F,
    mut on_skip: impl FnMut(usize, &'a MacroStep),
    stop_on_error: bool,
) -> StepsOutcome
where
    F: FnMut(usize, &'a MacroStep) -> Fut,
    Fut: std::future::Future<Output = (bool, Option<u32>)>,
{
    let mut failed = false;
    let mut last_code = None;
    let mut previous_ok: Option<bool> = None;
    for (i, step) in steps.iter().enumerate() {
        match step.kind {
            MacroStepKind::Delay => {
                tokio::time::sleep(Duration::from_millis(step.value.parse().unwrap_or(0))).await;
            }
            MacroStepKind::Command => {
                if !step.condition.allows(previous_ok) {
                    on_skip(i, step);
                    continue;
                }
                let (ok, code) = exec(i, step).await;
                last_code = code;
                previous_ok = Some(ok);
                if ok {
                    continue;
                }
                // Handled when an "if failed" step follows before the next
                // unconditional command (e.g. test → if ok: deploy → if failed: rollback).
                let handled = steps[i + 1..]
                    .iter()
                    .filter(|s| s.kind == MacroStepKind::Command)
                    .take_while(|s| s.condition != StepCondition::Always)
                    .any(|s| s.condition == StepCondition::IfFailed);
                if !handled {
                    failed = true;
                    if stop_on_error {
                        break;
                    }
                }
            }
        }
    }
    StepsOutcome { failed, last_code }
}

async fn futures_join_all<F: std::future::Future<Output = ()>>(tasks: Vec<F>) {
    let mut set = Vec::new();
    for t in tasks {
        set.push(Box::pin(t));
    }
    // Simple concurrent join without an extra dependency.
    let mut pending: Vec<_> = set.into_iter().map(Some).collect();
    std::future::poll_fn(|cx| {
        let mut all_done = true;
        for slot in pending.iter_mut() {
            if let Some(f) = slot.as_mut() {
                if f.as_mut().poll(cx).is_ready() {
                    *slot = None;
                } else {
                    all_done = false;
                }
            }
        }
        if all_done {
            std::task::Poll::Ready(())
        } else {
            std::task::Poll::Pending
        }
    })
    .await
}

/// Sends a command line to open terminals (synchronized input / macros).
#[tauri::command]
pub async fn terminals_broadcast(
    state: State<'_, AppState>,
    terminal_ids: Vec<String>,
    text: String,
    confirm_dangerous: bool,
    source: Option<String>,
) -> AppResult<Vec<String>> {
    if text.len() > 64 * 1024 {
        return Err(AppError::Validation("input too large".into()));
    }
    if !confirm_dangerous {
        if let Some(r) = dangerous_reason(&text) {
            return Err(AppError::Validation(format!("confirmation required — {r}: {}", text.trim())));
        }
    }
    let open = state.terminals.list();
    let record = record_commands_enabled(&state).await;
    let mut skipped = Vec::new();
    for id in &terminal_ids {
        match open.iter().find(|t| &t.id == id) {
            Some(t) => {
                state.terminals.send(id, TermInput::Data(text.clone().into_bytes()))?;
                if record && !text.trim().is_empty() {
                    let _ = state
                        .db
                        .record_command(
                            t.session_id.as_deref(),
                            text.trim_end(),
                            source.as_deref().unwrap_or("broadcast"),
                            None,
                        )
                        .await;
                }
            }
            None => skipped.push(id.clone()),
        }
    }
    Ok(skipped)
}

// -------------------------------------------------------------- macros ---

#[tauri::command]
pub async fn list_macros(state: State<'_, AppState>) -> AppResult<Vec<Macro>> {
    state.db.list_macros().await
}

#[tauri::command]
pub async fn save_macro(state: State<'_, AppState>, id: Option<String>, input: MacroInput) -> AppResult<Macro> {
    state.db.save_macro(id.as_deref(), input).await
}

#[tauri::command]
pub async fn delete_macro(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.db.delete_macro(&id).await
}

#[tauri::command]
pub async fn log_macro_run(state: State<'_, AppState>, name: String, targets: usize) -> AppResult<()> {
    state.db.log_activity("macro", None, &format!("Macro '{name}' sent to {targets} terminal(s)"), None, "info").await
}

// ------------------------------------------------- history & activity ---

#[tauri::command]
pub async fn list_command_history(state: State<'_, AppState>, limit: Option<i64>) -> AppResult<Vec<CommandRecord>> {
    state.db.list_command_history(limit.unwrap_or(500)).await
}

#[tauri::command]
pub async fn clear_command_history(state: State<'_, AppState>) -> AppResult<u64> {
    state.db.clear_command_history().await
}

#[tauri::command]
pub async fn list_activity(state: State<'_, AppState>, query: ActivityQuery) -> AppResult<Vec<ActivityEntry>> {
    state.db.list_activity(query).await
}

#[tauri::command]
pub async fn clear_activity(state: State<'_, AppState>) -> AppResult<u64> {
    state.db.clear_activity().await
}

#[cfg(test)]
mod step_tests {
    use super::*;

    fn cmd(v: &str, condition: StepCondition) -> MacroStep {
        MacroStep { kind: MacroStepKind::Command, value: v.into(), condition }
    }

    /// Runs `steps` where a command "succeeds" unless its text starts with "fail";
    /// returns (executed, skipped, outcome).
    async fn simulate(steps: &[MacroStep], stop: bool) -> (Vec<String>, Vec<String>, bool) {
        let ran = std::cell::RefCell::new(Vec::new());
        let mut skipped = Vec::new();
        let out = run_steps(
            steps,
            |_, s| {
                ran.borrow_mut().push(s.value.clone());
                let ok = !s.value.starts_with("fail");
                async move { (ok, Some(if ok { 0 } else { 1 })) }
            },
            |_, s| skipped.push(s.value.clone()),
            stop,
        )
        .await;
        (ran.into_inner(), skipped, out.failed)
    }

    #[tokio::test]
    async fn conditions_choose_the_branch() {
        use StepCondition::*;
        let plan = |first: &str| [cmd(first, Always), cmd("deploy", IfSucceeded), cmd("rollback", IfFailed)];

        let (ran, skipped, failed) = simulate(&plan("test"), true).await;
        assert_eq!((ran, skipped, failed), (vec!["test".into(), "deploy".into()], vec!["rollback".into()], false));

        // The failure is handled by the rollback branch, even with stop-on-error.
        let (ran, skipped, failed) = simulate(&plan("fail-test"), true).await;
        assert_eq!((ran, skipped, failed), (vec!["fail-test".into(), "rollback".into()], vec!["deploy".into()], false));
    }

    #[tokio::test]
    async fn unhandled_failures_stop_or_continue() {
        use StepCondition::*;
        let steps = [cmd("fail-a", Always), cmd("b", Always), cmd("c", IfSucceeded)];
        let (ran, _, failed) = simulate(&steps, true).await;
        assert_eq!((ran, failed), (vec!["fail-a".to_string()], true));
        let (ran, skipped, failed) = simulate(&steps, false).await;
        assert_eq!((ran, skipped, failed), (vec!["fail-a".into(), "b".into(), "c".into()], vec![], true));

        // A failing handler is itself a failure.
        let steps = [cmd("fail-a", Always), cmd("fail-fix", IfFailed), cmd("next", Always)];
        let (ran, _, failed) = simulate(&steps, true).await;
        assert_eq!((ran, failed), (vec!["fail-a".to_string(), "fail-fix".into()], true));
    }
}
