// Typed wrappers for every backend command. The frontend never calls
// `invoke` with raw strings outside this file.

import { createChannel, invoke, invokeRaw } from "./transport";
import { toAppError } from "./errors";
import type {
  AppInfo,
  BulkSessionUpdate,
  ActivityEntry,
  ActivityFilter,
  BandwidthEvent,
  DnsResult,
  HttpResponse,
  LineEvent,
  LocalNetwork,
  MonitorEvent,
  MonitorSummary,
  PortEvent,
  TlsReport,
  UdpResult,
  RdpClient,
  RdpEvent,
  RdpLaunch,
  VncEvent,
  VncInfo,
  VncInput,
  CommandRecord,
  ConflictPolicy,
  ExecEvent,
  Macro,
  MacroInput,
  MacroStep,
  Snippet,
  SnippetInput,
  SshKey,
  Tunnel,
  TunnelInput,
  TunnelStatus,
  MountDependencies,
  MountOptions,
  MountOverrides,
  MountStatus,
  NetworkMount,
  NetworkMountInput,
  RcloneInfo,
  ConnectionEvent,
  DirListing,
  EditorFile,
  FileEntry,
  Place,
  SftpInfo,
  TransferDirection,
  TransferInfo,
  TransferRecord,
  SyncSummary,
  SyncRunResult,
  BidiSummary,
  BidiRunResult,
  ConflictResolution,
  Credential,
  CredentialInput,
  DashboardStats,
  Folder,
  HistoryQuery,
  HostKeyPrompt,
  ImportReport,
  MobaPreview,
  MobaImportReport,
  PruneSummary,
  PuttyPreview,
  PuttyImportReport,
  SshConfigPreview,
  KnownHost,
  Session,
  SessionInput,
  ShellInfo,
  TerminalEvent,
  TerminalInfo, BackupInfo, FullBackupInfo, CrashReport, RdpViewInfo, RdpViewEvent, RdpInput, SessionLogFile, AppLogTail } from "@/types";

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    throw toAppError(e);
  }
}

async function callRaw<T>(cmd: string, body: Uint8Array, headers: Record<string, string>): Promise<T> {
  try {
    return await invokeRaw<T>(cmd, body, headers);
  } catch (e) {
    throw toAppError(e);
  }
}

export const api = {
  // Sessions
  listSessions: () => call<Session[]>("list_sessions"),
  getSession: (id: string) => call<Session>("get_session", { id }),
  createSession: (input: SessionInput) => call<Session>("create_session", { input }),
  updateSession: (id: string, input: SessionInput) => call<Session>("update_session", { id, input }),
  deleteSessions: (ids: string[]) => call<number>("delete_sessions", { ids }),
  duplicateSession: (id: string) => call<Session>("duplicate_session", { id }),
  setSessionFavorite: (id: string, favorite: boolean) => call<Session>("set_session_favorite", { id, favorite }),
  moveSessions: (ids: string[], folderId: string | null) => call<void>("move_sessions", { ids, folderId }),
  bulkUpdateSessions: (ids: string[], update: BulkSessionUpdate) => call<void>("bulk_update_sessions", { ids, update }),
  listTags: () => call<string[]>("list_tags"),
  exportSessions: (path: string, ids?: string[]) => call<number>("export_sessions", { path, ids: ids ?? null }),
  importSessions: (path: string) => call<ImportReport>("import_sessions", { path }),
  sshConfigPreview: (path: string | null) => call<SshConfigPreview>("ssh_config_preview", { path }),
  sshConfigImport: (path: string | null, aliases: string[], folderId: string | null) =>
    call<ImportReport>("ssh_config_import", { path, aliases, folderId }),
  sshConfigExport: (path: string, ids?: string[]) => call<number>("ssh_config_export", { path, ids: ids ?? null }),
  mobaxtermPreview: (path: string) => call<MobaPreview>("mobaxterm_preview", { path }),
  mobaxtermImport: (path: string, keys: string[], folderId: string | null, masterPassword: string | null) =>
    call<MobaImportReport>("mobaxterm_import", { path, keys, folderId, masterPassword }),
  puttyPreview: (path: string) => call<PuttyPreview>("putty_preview", { path }),
  puttyImport: (path: string, keys: string[], folderId: string | null) =>
    call<PuttyImportReport>("putty_import", { path, keys, folderId }),

  // Folders
  listFolders: () => call<Folder[]>("list_folders"),
  createFolder: (name: string, parentId: string | null = null) =>
    call<Folder>("create_folder", { input: { name, parentId, color: null } }),
  renameFolder: (id: string, name: string) => call<Folder>("rename_folder", { id, name }),
  moveFolder: (id: string, parentId: string | null) => call<Folder>("move_folder", { id, parentId }),
  setFolderExpanded: (id: string, expanded: boolean) => call<void>("set_folder_expanded", { id, expanded }),
  deleteFolder: (id: string) => call<void>("delete_folder", { id }),

  // Settings & layout
  getSettings: () => call<Record<string, unknown>>("get_settings"),
  setSettings: (values: Record<string, unknown>) => call<void>("set_settings", { values }),
  resetSettings: () => call<void>("reset_settings"),
  getLayout: (name: string) => call<unknown | null>("get_layout", { name }),
  saveLayout: (name: string, layout: unknown) => call<void>("save_layout", { name, layout }),

  // Vault
  listCredentials: () => call<Credential[]>("list_credentials"),
  createCredential: (input: CredentialInput) => call<Credential>("create_credential", { input }),
  updateCredential: (id: string, input: CredentialInput) => call<Credential>("update_credential", { id, input }),
  deleteCredential: (id: string) => call<void>("delete_credential", { id }),
  vaultInfo: () =>
    call<{ backend: string; persistent: boolean; kind: "os" | "file" | "memory"; locked: boolean; initialized: boolean }>(
      "vault_info",
    ),
  vaultUnlock: (password: string) => call<void>("vault_unlock", { password }),
  vaultLock: () => call<void>("vault_lock"),
  trustHostKey: (prompt: HostKeyPrompt) => call<void>("trust_host_key", { prompt }),
  listKnownHosts: () => call<KnownHost[]>("list_known_hosts"),
  removeKnownHost: (id: string) => call<void>("remove_known_host", { id }),
  exportKnownHosts: () => call<string>("export_known_hosts"),

  // History & dashboard
  listConnectionHistory: (query: HistoryQuery) => call<ConnectionEvent[]>("list_connection_history", { query }),
  clearConnectionHistory: () => call<number>("clear_connection_history"),
  pruneHistoryNow: () => call<PruneSummary>("prune_history_now"),
  dashboardStats: () => call<DashboardStats>("dashboard_stats"),
  recentSessions: (limit = 10) => call<Session[]>("recent_sessions", { limit }),

  // System
  appInfo: () => call<AppInfo>("app_info"),
  listShells: () => call<ShellInfo[]>("list_shells"),
  openLogsFolder: () => call<void>("open_logs_folder"),
  listSessionLogs: () => call<SessionLogFile[]>("list_session_logs"),
  openAppLogsFolder: () => call<void>("open_app_logs_folder"),
  readAppLog: (maxBytes?: number) => call<AppLogTail>("read_app_log", { maxBytes: maxBytes ?? null }),
  copyDiagnostics: () => call<string>("copy_diagnostics"),

  // Terminals
  async openLocalTerminal(
    req: { sessionId?: string | null; shellId?: string | null; cols: number; rows: number },
    onEvent: (e: TerminalEvent) => void,
  ) {
    const onEventChannel = await createChannel<TerminalEvent>(onEvent);
    return call<TerminalInfo>("open_local_terminal", { request: req, onEvent: onEventChannel });
  },
  async connectSsh(
    req: { sessionId: string; cols: number; rows: number },
    secret: { password?: string; passphrase?: string } | null,
    onEvent: (e: TerminalEvent) => void,
  ) {
    const onEventChannel = await createChannel<TerminalEvent>(onEvent);
    return call<TerminalInfo>("connect_ssh", { request: req, secret, onEvent: onEventChannel });
  },
  async connectTelnet(req: { sessionId: string; cols: number; rows: number }, onEvent: (e: TerminalEvent) => void) {
    const onEventChannel = await createChannel<TerminalEvent>(onEvent);
    return call<TerminalInfo>("connect_telnet", { request: req, onEvent: onEventChannel });
  },
  async connectRlogin(req: { sessionId: string; cols: number; rows: number }, onEvent: (e: TerminalEvent) => void) {
    const onEventChannel = await createChannel<TerminalEvent>(onEvent);
    return call<TerminalInfo>("connect_rlogin", { request: req, onEvent: onEventChannel });
  },
  async openSerial(req: { sessionId: string; cols: number; rows: number }, onEvent: (e: TerminalEvent) => void) {
    const onEventChannel = await createChannel<TerminalEvent>(onEvent);
    return call<TerminalInfo>("open_serial", { request: req, onEvent: onEventChannel });
  },
  listSerialPorts: () => call<{ name: string; description: string | null }[]>("list_serial_ports"),
  testSshConnection: (sessionId: string, secret: { password?: string; passphrase?: string } | null) =>
    call<{ ok: boolean; elapsedMs: number; remoteInfo: string | null }>("test_ssh_connection", { sessionId, secret }),
  terminalWrite: (id: string, data: string) => call<void>("terminal_write", { id, data }),
  terminalResize: (id: string, cols: number, rows: number) => call<void>("terminal_resize", { id, cols, rows }),
  terminalClose: (id: string) => call<void>("terminal_close", { id }),

  // Local filesystem
  fsList: (path: string) => call<DirListing>("fs_list", { path }),
  fsPlaces: () => call<Place[]>("fs_places"),
  fsHome: () => call<string>("fs_home"),
  fsMkdir: (dir: string, name: string) => call<FileEntry>("fs_mkdir", { dir, name }),
  fsCreateFile: (dir: string, name: string) => call<FileEntry>("fs_create_file", { dir, name }),
  fsRename: (path: string, newName: string, newDir: string | null = null) =>
    call<FileEntry>("fs_rename", { path, newDir, newName }),
  fsDelete: (paths: string[]) => call<number>("fs_delete", { paths }),
  fsCopy: (paths: string[], destDir: string) => call<number>("fs_copy", { paths, destDir }),
  fsChmod: (path: string, mode: number) => call<void>("fs_chmod", { path, mode }),
  fsStat: (path: string) => call<FileEntry>("fs_stat", { path }),
  /** Writes UTF-8 text to a local path (overwrites). Used to save terminal scrollback. */
  writeTextFile: (path: string, contents: string) => call<void>("write_text_file", { path, contents }),

  // SFTP
  sftpOpen: (sessionId: string, secret: { password?: string; passphrase?: string } | null) =>
    call<SftpInfo>("sftp_open", { sessionId, secret }),
  sftpClose: (id: string) => call<void>("sftp_close", { id }),
  /** Opens SFTP over the SSH connection of an open terminal (no new login). */
  sftpAttachTerminal: (terminalId: string) => call<SftpInfo>("sftp_attach_terminal", { terminalId }),

  // Staging area for files dropped from the operating system
  dropStageBegin: () => call<string>("drop_stage_begin"),
  dragOutStage: (sftpId: string, paths: string[]) => call<string>("drag_out_stage", { sftpId, paths }),
  dragOutStart: (id: string) => call<boolean>("drag_out_start", { id }),
  dragOutDiscard: (id: string) => call<void>("drag_out_discard", { id }),
  dropStageWrite: (stage: string, rel: string, bytes: Uint8Array, first: boolean) =>
    callRaw<void>("drop_stage_write", bytes, {
      "x-stage": stage,
      "x-path": encodeURIComponent(rel),
      "x-first": first ? "1" : "0",
    }),
  dropStageMkdir: (stage: string, rel: string) => call<void>("drop_stage_mkdir", { stage, rel }),
  dropStageEntries: (stage: string) => call<string[]>("drop_stage_entries", { stage }),
  dropStageRemove: (stage: string) => call<void>("drop_stage_remove", { stage }),
  sftpList: (id: string, path: string) => call<DirListing>("sftp_list", { id, path }),
  sftpStat: (id: string, path: string) => call<FileEntry>("sftp_stat", { id, path }),
  sftpMkdir: (id: string, dir: string, name: string) => call<FileEntry>("sftp_mkdir", { id, dir, name }),
  sftpCreateFile: (id: string, dir: string, name: string) => call<FileEntry>("sftp_create_file", { id, dir, name }),
  sftpRename: (id: string, path: string, newName: string, newDir: string | null = null) =>
    call<FileEntry>("sftp_rename", { id, path, newDir, newName }),
  sftpDelete: (id: string, paths: string[]) => call<number>("sftp_delete", { id, paths }),
  sftpCopy: (id: string, paths: string[], destDir: string) => call<number>("sftp_copy", { id, paths, destDir }),
  sftpChmod: (id: string, path: string, mode: number, recursive: boolean) =>
    call<void>("sftp_chmod", { id, path, mode, recursive }),

  // Editor
  editorOpen: (sftpId: string | null, path: string) => call<EditorFile>("editor_open", { sftpId, path }),
  editorSave: (
    sftpId: string | null,
    path: string,
    content: string,
    expected: { size: number; modified: number | null } | null,
    force = false,
  ) => call<FileEntry>("editor_save", { sftpId, path, content, expected, force }),

  // Transfers
  transferCheckConflicts: (sftpId: string, direction: TransferDirection, sources: string[], destDir: string) =>
    call<string[]>("transfer_check_conflicts", { sftpId, direction, sources, destDir }),
  transferStart: (request: {
    sftpId: string;
    direction: TransferDirection;
    sources: string[];
    destDir: string;
    conflict: ConflictPolicy;
    verify?: boolean;
  }) => call<string[]>("transfer_start", { request }),
  sftpSyncPlan: (sftpId: string, direction: TransferDirection, localDir: string, remoteDir: string) =>
    call<SyncSummary>("sftp_sync_plan", { sftpId, direction, localDir, remoteDir }),
  sftpSyncRun: (
    sftpId: string,
    direction: TransferDirection,
    localDir: string,
    remoteDir: string,
    deleteExtraneous: boolean,
  ) => call<SyncRunResult>("sftp_sync_run", { sftpId, direction, localDir, remoteDir, deleteExtraneous }),
  sftpSyncPlanBidi: (sftpId: string, localDir: string, remoteDir: string) =>
    call<BidiSummary>("sftp_sync_plan_bidi", { sftpId, localDir, remoteDir }),
  sftpSyncRunBidi: (
    sftpId: string,
    localDir: string,
    remoteDir: string,
    resolutions: Record<string, ConflictResolution>,
  ) => call<BidiRunResult>("sftp_sync_run_bidi", { sftpId, localDir, remoteDir, resolutions }),
  async transfersSubscribe(onEvent: (t: TransferInfo) => void) {
    const onEventChannel = await createChannel<TransferInfo>(onEvent);
    return call<TransferInfo[]>("transfers_subscribe", { onEvent: onEventChannel });
  },
  transferPause: (id: string) => call<void>("transfer_pause", { id }),
  transferResume: (id: string) => call<void>("transfer_resume", { id }),
  transferCancel: (id: string) => call<void>("transfer_cancel", { id }),
  transferRetry: (id: string) => call<void>("transfer_retry", { id }),
  transfersClearFinished: () => call<void>("transfers_clear_finished"),
  listTransferHistory: (limit = 500) => call<TransferRecord[]>("list_transfer_history", { limit }),
  clearTransferHistory: () => call<number>("clear_transfer_history"),

  listTerminals: () => call<TerminalInfo[]>("list_terminals"),

  // SSH keys
  listSshKeys: () => call<SshKey[]>("list_ssh_keys"),
  generateSshKey: (request: {
    name: string;
    kind: string;
    bits?: number | null;
    comment?: string | null;
    passphrase?: string | null;
    rememberPassphrase?: boolean;
  }) => call<SshKey>("generate_ssh_key", { request }),
  importSshKey: (name: string, path: string) => call<SshKey>("import_ssh_key", { name, path }),
  updateSshKey: (id: string, name: string, passphraseCredentialId: string | null) =>
    call<SshKey>("update_ssh_key", { id, name, passphraseCredentialId }),
  deleteSshKey: (id: string, deleteFile: boolean) => call<void>("delete_ssh_key", { id, deleteFile }),
  sshKeyUsage: (id: string) => call<[string, string][]>("ssh_key_usage", { id }),
  exportPublicKey: (id: string, path: string) => call<void>("export_public_key", { id, path }),

  // Tunnels
  listTunnels: () => call<Tunnel[]>("list_tunnels"),
  saveTunnel: (id: string | null, input: TunnelInput) => call<Tunnel>("save_tunnel", { id, input }),
  deleteTunnel: (id: string) => call<void>("delete_tunnel", { id }),
  async tunnelsSubscribe(onEvent: (s: TunnelStatus) => void) {
    const onEventChannel = await createChannel<TunnelStatus>(onEvent);
    return call<TunnelStatus[]>("tunnels_subscribe", { onEvent: onEventChannel });
  },
  startTunnel: (id: string, secret: { password?: string; passphrase?: string } | null) =>
    call<void>("start_tunnel", { id, secret }),
  stopTunnel: (id: string) => call<void>("stop_tunnel", { id }),

  // Mount as drive (rclone)
  mountDependencies: () => call<MountDependencies>("mount_dependencies"),
  downloadRclone: () => call<RcloneInfo>("download_rclone"),
  listMounts: () => call<MountStatus[]>("list_mounts"),
  mountSession: (
    sessionId: string,
    secret: { password?: string; passphrase?: string } | null,
    options: MountOptions | null,
    overrides?: MountOverrides | null,
  ) =>
    call<MountStatus>("mount_session", {
      sessionId,
      secret,
      options,
      // One-off per-mount overrides from the dialog. `null` = "use the session's
      // stored value"; an empty string clears the preference (home / Auto / default).
      remotePathOverride: overrides?.remotePath ?? null,
      driveLetterOverride: overrides?.driveLetter ?? null,
      mountPathOverride: overrides?.mountPath ?? null,
      cacheModeOverride: overrides?.cacheMode ?? null,
    }),
  mountStartupSessions: () => call<MountStatus[]>("mount_startup_sessions"),
  // Standalone network drives (SMB/WebDAV/FTP), managed from the Mounts view.
  listNetworkMounts: () => call<NetworkMount[]>("list_network_mounts"),
  saveNetworkMount: (id: string | null, input: NetworkMountInput) =>
    call<NetworkMount>("save_network_mount", { id, input }),
  deleteNetworkMount: (id: string) => call<void>("delete_network_mount", { id }),
  mountNetworkDrive: (id: string, options?: MountOptions | null) =>
    call<MountStatus>("mount_network_drive", { id, options: options ?? null }),
  unmount: (mountId: string) => call<void>("unmount", { mountId }),
  remount: (mountId: string) => call<MountStatus>("remount", { mountId }),
  mountReveal: (mountId: string) => call<void>("mount_reveal", { mountId }),
  async mountsSubscribe(onEvent: (s: MountStatus) => void) {
    const onEventChannel = await createChannel<MountStatus>(onEvent);
    return call<MountStatus[]>("mounts_subscribe", { onEvent: onEventChannel });
  },

  // Multi-execution & macros
  checkDangerous: (commands: string[]) => call<string | null>("check_dangerous", { commands }),
  async multiExecRun(
    request: {
      sessionIds: string[];
      steps: MacroStep[];
      timeoutSecs?: number;
      stopOnError?: boolean;
      confirmDangerous?: boolean;
      source?: string;
      label?: string;
    },
    onEvent: (e: ExecEvent) => void,
  ) {
    const onEventChannel = await createChannel<ExecEvent>(onEvent);
    return call<string>("multi_exec_run", { request, onEvent: onEventChannel });
  },
  terminalsBroadcast: (terminalIds: string[], text: string, confirmDangerous: boolean, source?: string) =>
    call<string[]>("terminals_broadcast", { terminalIds, text, confirmDangerous, source: source ?? null }),
  listMacros: () => call<Macro[]>("list_macros"),
  saveMacro: (id: string | null, input: MacroInput) => call<Macro>("save_macro", { id, input }),
  deleteMacro: (id: string) => call<void>("delete_macro", { id }),
  logMacroRun: (name: string, targets: number) => call<void>("log_macro_run", { name, targets }),

  // Command snippets library
  listSnippets: () => call<Snippet[]>("list_snippets"),
  createSnippet: (input: SnippetInput) => call<Snippet>("create_snippet", { input }),
  updateSnippet: (id: string, input: SnippetInput) => call<Snippet>("update_snippet", { id, input }),
  deleteSnippet: (id: string) => call<void>("delete_snippet", { id }),

  // History
  listCommandHistory: (limit = 500) => call<CommandRecord[]>("list_command_history", { limit }),
  clearCommandHistory: () => call<number>("clear_command_history"),
  listActivity: (query: {
    category?: string;
    categories?: string[];
    sessionId?: string;
    search?: string;
    from?: string;
    to?: string;
    limit?: number;
  }) => call<ActivityEntry[]>("list_activity", { query }),
  clearActivity: () => call<number>("clear_activity"),
  /** Serialises filtered activity to CSV/JSON; when `path` is given, also writes it there. */
  exportActivity: (query: ActivityFilter, format: "csv" | "json", path?: string | null) =>
    call<string>("export_activity", { query, format, path: path ?? null }),

  // Remote desktop
  async vncConnect(sessionId: string, secret: { password?: string } | null, onEvent: (e: VncEvent) => void, onFrame: (f: ArrayBuffer) => void) {
    const ev = await createChannel<VncEvent>(onEvent);
    const fr = await createChannel<ArrayBuffer>(onFrame);
    return call<VncInfo>("vnc_connect", { sessionId, secret, onEvent: ev, onFrame: fr });
  },
  vncInput: (id: string, input: VncInput) => call<void>("vnc_input", { id, input }),
  vncDisconnect: (id: string) => call<void>("vnc_disconnect", { id }),
  async rdpViewConnect(
    sessionId: string,
    size: { width: number; height: number },
    secret: { password?: string } | null,
    onEvent: (e: RdpViewEvent) => void,
    onFrame: (f: ArrayBuffer) => void,
  ) {
    const ev = await createChannel<RdpViewEvent>(onEvent);
    const fr = await createChannel<ArrayBuffer>(onFrame);
    return call<RdpViewInfo>("rdp_view_connect", { sessionId, width: size.width, height: size.height, secret, onEvent: ev, onFrame: fr });
  },
  rdpViewInput: (id: string, input: RdpInput) => call<void>("rdp_view_input", { id, input }),
  rdpViewDisconnect: (id: string) => call<void>("rdp_view_disconnect", { id }),
  rdpClientInfo: () => call<RdpClient | null>("rdp_client_info"),
  async rdpLaunch(sessionId: string, secret: { password?: string } | null, onEvent: (e: RdpEvent) => void) {
    const ev = await createChannel<RdpEvent>(onEvent);
    return call<RdpLaunch>("rdp_launch", { sessionId, secret, onEvent: ev });
  },
  rdpStop: (id: string) => call<boolean>("rdp_stop", { id }),

  // Network toolbox
  async netRunProcess(tool: "ping" | "traceroute" | "routes" | "connections", host: string | null, count: number | null, onEvent: (e: LineEvent) => void) {
    const ch = await createChannel<LineEvent>(onEvent);
    return call<string>("net_run_process", { tool, host, count, onEvent: ch });
  },
  netCancel: (id: string) => call<boolean>("net_cancel", { id }),
  netDns: (name: string, recordType: string, server: string | null) => call<DnsResult>("net_dns", { name, recordType, server }),
  netReverseDns: (ip: string, server: string | null) => call<DnsResult>("net_reverse_dns", { ip, server }),
  async netPortCheck(host: string, ports: string, timeoutMs: number, onEvent: (e: PortEvent) => void) {
    const ch = await createChannel<PortEvent>(onEvent);
    return call<string>("net_port_check", { host, ports, timeoutMs, onEvent: ch });
  },
  netUdpProbe: (host: string, port: number, payload: string, timeoutMs: number) => call<UdpResult>("net_udp_probe", { host, port, payload, timeoutMs }),
  netWhois: (query: string) => call<{ server: string; text: string }>("net_whois", { query }),
  netLocalInfo: () => call<LocalNetwork>("net_local_info"),
  netPublicIp: (consent: boolean) => call<string>("net_public_ip", { consent }),
  netHttp: (request: { method: string; url: string; headers: [string, string][]; body: string | null; timeoutSecs?: number }) => call<HttpResponse>("net_http", { request }),
  netTls: (host: string, port: number, sni: string | null) => call<TlsReport>("net_tls", { host, port, sni }),
  async netBandwidth(url: string, maxMb: number, onEvent: (e: BandwidthEvent) => void) {
    const ch = await createChannel<BandwidthEvent>(onEvent);
    return call<string>("net_bandwidth", { url, maxMb, onEvent: ch });
  },

  // Monitoring
  async monitorStart(sessionId: string, intervalSecs: number, secret: { password?: string; passphrase?: string } | null, onEvent: (e: MonitorEvent) => void) {
    const ch = await createChannel<MonitorEvent>(onEvent);
    return call<string>("monitor_start", { sessionId, intervalSecs, secret, onEvent: ch });
  },
  /** Status bar under an SSH terminal, over that terminal's own connection. */
  async terminalMonitorStart(terminalId: string, intervalSecs: number, onEvent: (e: MonitorEvent) => void) {
    const ch = await createChannel<MonitorEvent>(onEvent);
    return call<string>("terminal_monitor_start", { terminalId, intervalSecs, onEvent: ch });
  },
  monitorStop: (id: string) => call<boolean>("monitor_stop", { id }),
  monitorList: () => call<MonitorSummary[]>("monitor_list"),

  // Maintenance
  backupCreate: (path: string) => call<BackupInfo>("backup_create", { path }),
  backupInspect: (path: string) => call<BackupInfo>("backup_inspect", { path }),
  backupListAuto: () => call<BackupInfo[]>("backup_list_auto"),
  backupRestore: (path: string) => call<{ info: BackupInfo; restartRequired: boolean }>("backup_restore", { path }),
  backupCancelRestore: () => call<boolean>("backup_cancel_restore"),
  fullBackupCreate: (password: string, destPath: string) =>
    call<FullBackupInfo>("full_backup_create", { password, destPath }),
  fullBackupInspect: (password: string, srcPath: string) =>
    call<FullBackupInfo>("full_backup_inspect", { password, srcPath }),
  fullBackupRestore: (password: string, srcPath: string) =>
    call<{ info: FullBackupInfo; restartRequired: boolean }>("full_backup_restore", { password, srcPath }),
  /**
   * Pops a session out into a new OS window (multi-monitor). The new window
   * opens a FRESH instance of the session (new connection / fresh view), not a
   * move of the live one. Returns the new window's label. Outside the desktop
   * runtime the mock backend no-ops (preview/tests).
   */
  openSessionWindow: (sessionId: string, title?: string | null) =>
    call<string>("open_session_window", { sessionId, title: title ?? null }),

  crashReportsPending: () => call<CrashReport[]>("crash_reports_pending"),
  crashReportsDismiss: () => call<number>("crash_reports_dismiss"),
  logFrontendError: (message: string, stack: string | null) => call<void>("log_frontend_error", { message, stack }),
};
