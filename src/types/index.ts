// Types mirroring the Rust models (serde camelCase).

export type Protocol = "ssh" | "sftp" | "ftp" | "rdp" | "vnc" | "telnet" | "rlogin" | "serial" | "local" | "s3";
export type AuthMethod = "password" | "key" | "agent" | "keyboard_interactive" | "none";
export type Environment = "production" | "staging" | "development" | "test" | "local" | "other";

export interface EnvVar {
  name: string;
  value: string;
}

/** What an output trigger does when a completed output line matches its pattern. */
export type TriggerAction = "toast" | "highlight" | "both";

/** A per-session (or global) regex that fires an alert on matching output. */
export interface OutputTrigger {
  /** Human label shown in the toast ("web-01: 'deploy failed' matched"). */
  name: string;
  /** JS regular-expression source. Length-capped and ReDoS-screened before use. */
  pattern: string;
  action: TriggerAction;
  enabled: boolean;
  /** Match case-insensitively (adds the `i` flag). */
  caseInsensitive?: boolean;
}

/** One hop in a ProxyJump chain: a saved SSH session, or inline details. */
export interface JumpHop {
  /** A saved SSH session to connect through (wins over the inline fields). */
  sessionId?: string | null;
  /** Inline host (used when sessionId is empty). */
  host?: string | null;
  port?: number | null;
  username?: string | null;
  authMethod?: AuthMethod | null;
  credentialId?: string | null;
  sshKeyId?: string | null;
  privateKeyPath?: string | null;
}

export interface SessionOptions {
  connectTimeoutSecs?: number | null;
  keepaliveSecs?: number | null;
  startupCommand?: string | null;
  terminalType?: string | null;
  env?: EnvVar[];
  shell?: string | null;
  shellArgs?: string[];
  workingDirectory?: string | null;
  /** Legacy single bastion. Still read; a one-hop chain is preferred for new data. */
  jumpHost?: { sessionId?: string | null } | null;
  /** Ordered ProxyJump chain. When non-empty it takes precedence over jumpHost. */
  jumpChain?: JumpHop[] | null;
  agentForwarding?: boolean;
  x11Forwarding?: boolean;
  x11Display?: string | null;
  mosh?: boolean;
  domain?: string | null;
  resolution?: string | null;
  serialPort?: string | null;
  baudRate?: number | null;
  /** FTP: use explicit FTPS (AUTH TLS) instead of plain, unencrypted FTP. */
  ftps?: boolean;
  /** S3: custom endpoint URL (empty for AWS S3, e.g. https://minio.example.com). */
  endpoint?: string | null;
  /** S3: region (defaults to "us-east-1" when empty). */
  region?: string | null;
  /** S3: default bucket to open at; empty lists all buckets. */
  bucket?: string | null;
  /** S3: path-style addressing (needed by MinIO and most non-AWS providers). */
  pathStyle?: boolean;
  /** Terminal session logging override: null uses the global default. */
  logging?: "off" | "raw" | "clean" | null;
  /** Free-text note (purpose, runbook steps, non-secret hints). Max 8 KiB. */
  notes?: string | null;
  /** Output triggers specific to this session (merged with the global list). */
  triggers?: OutputTrigger[];
  /** SSH only: request zlib transport compression (helps on slow links). */
  compression?: boolean | null;
  // --- Mount as drive (per-session) ---
  /** Mount: preferred Windows drive letter (e.g. "Y"); empty/null = auto. */
  mountDriveLetter?: string | null;
  /** Mount: custom Unix mountpoint; empty/null = default under the data dir. */
  mountPath?: string | null;
  /** Mount: remote subtree exposed as the drive root; empty = home root (SFTP). */
  mountRemotePath?: string | null;
  /** Mount: alternate SSH username for the mount only (SFTP; separate login). */
  mountUser?: string | null;
  /** Mount: managed SSH key id authenticating the alternate mount user. */
  mountSshKeyId?: string | null;
  /** Mount: mount this session automatically at app startup (non-interactive). */
  mountAtStartup?: boolean;
}

/** A recorded terminal session log file (see list_session_logs). */
export interface SessionLogFile {
  name: string;
  path: string;
  bytes: number;
  modified: string | null;
}

/** Tail of the newest app runtime log file (see read_app_log). */
export interface AppLogTail {
  /** The log file name, or null when no log file exists yet. */
  name: string | null;
  /** The last bytes of the file as text; empty when no log file exists. */
  content: string;
}

export interface Session {
  id: string;
  name: string;
  protocol: Protocol;
  host: string;
  port: number | null;
  username: string | null;
  authMethod: AuthMethod;
  credentialId: string | null;
  sshKeyId: string | null;
  privateKeyPath: string | null;
  folderId: string | null;
  environment: Environment;
  favorite: boolean;
  color: string | null;
  icon: string | null;
  description: string | null;
  options: SessionOptions;
  tags: string[];
  sortOrder: number;
  lastConnectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type SessionInput = Omit<Session, "id" | "sortOrder" | "lastConnectedAt" | "createdAt" | "updatedAt">;

export interface Folder {
  id: string;
  parentId: string | null;
  name: string;
  color: string | null;
  sortOrder: number;
  expanded: boolean;
  createdAt: string;
  updatedAt: string;
}

export type CredentialKind = "password" | "passphrase" | "token" | "rdp" | "other";

export interface Credential {
  id: string;
  name: string;
  kind: CredentialKind;
  username: string | null;
  description: string | null;
  hasSecret: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CredentialInput {
  name: string;
  kind: CredentialKind;
  username?: string | null;
  description?: string | null;
  /** Write-only. Omit to keep the stored secret; empty string clears it. */
  secret?: string | null;
}

export interface HostKeyPrompt {
  host: string;
  port: number;
  keyType: string;
  fingerprint: string;
  publicKey: string;
}

export interface KnownHost {
  id: string;
  host: string;
  port: number;
  keyType: string;
  fingerprint: string;
  createdAt: string;
}

export interface ConnectionEvent {
  id: string;
  sessionId: string | null;
  sessionName: string;
  protocol: string;
  host: string;
  event: "attempt" | "connected" | "disconnected" | "error";
  message: string | null;
  createdAt: string;
}

export interface HistoryQuery {
  search?: string;
  event?: string;
  from?: string;
  to?: string;
  limit?: number;
}

export interface DashboardStats {
  totalSessions: number;
  favoriteSessions: number;
  totalFolders: number;
  byProtocol: [string, number][];
  byEnvironment: [string, number][];
  failures24h: number;
  connections24h: number;
}

/** Rows removed per history table by a retention-pruning pass. */
export interface PruneSummary {
  connectionHistory: number;
  commandHistory: number;
  transferHistory: number;
  activityLog: number;
  total: number;
}

export interface ShellInfo {
  id: string;
  name: string;
  program: string;
  args: string[];
  isDefault: boolean;
}

export interface AppInfo {
  name: string;
  version: string;
  os: string;
  arch: string;
  dataDir: string;
  databasePath: string;
  logDir: string;
  vaultBackend: string;
  updatesConfigured: boolean;
}

export interface TerminalInfo {
  id: string;
  kind: string;
  sessionId: string | null;
  title: string;
}

export type ConnectionStatus = "connecting" | "connected" | "disconnected" | "error";

export type TerminalEvent =
  | { type: "data"; data: string }
  | { type: "status"; status: ConnectionStatus; message: string | null }
  | { type: "exit"; code: number | null };

export interface SshConfigHost {
  alias: string;
  hostName: string;
  user: string | null;
  port: number | null;
  identityFile: string | null;
  /** Ordered ProxyJump hops (`ProxyJump a,b,c`); empty when there is no bastion. */
  proxyJump: string[];
  forwardAgent: boolean;
  serverAliveInterval: number | null;
  connectTimeout: number | null;
  unsupported: string[];
}

export interface SshConfigPreview {
  path: string;
  hosts: SshConfigHost[];
  existing: string[];
}

export interface ImportReport {
  folders: number;
  sessions: number;
  skipped: string[];
}

export interface MobaPreviewHost {
  key: string;
  name: string;
  folder: string;
  protocol: string;
  host: string;
  port: number | null;
  username: string | null;
  hasPassword: boolean;
  existing: boolean;
  supported: boolean;
  unsupported: string[];
}

export interface MobaPreview {
  path: string;
  hosts: MobaPreviewHost[];
  passwordEntries: number;
}

export interface MobaImportReport {
  folders: number;
  sessions: number;
  passwords: number;
  passwordsFailed: number;
  skipped: string[];
}

export interface PuttyPreviewHost {
  key: string;
  name: string;
  protocol: string;
  host: string;
  port: number | null;
  username: string | null;
  hasKey: boolean;
  compression: boolean;
  existing: boolean;
  supported: boolean;
  unsupported: string[];
}

export interface PuttyPreview {
  path: string;
  hosts: PuttyPreviewHost[];
}

export interface PuttyImportReport {
  sessions: number;
  skipped: string[];
}

export interface BulkSessionUpdate {
  folderId?: string | null;
  environment?: Environment;
  favorite?: boolean;
  addTags?: string[];
  removeTags?: string[];
}

export interface AppErrorPayload {
  kind:
    | "validation"
    | "not_found"
    | "database"
    | "vault"
    | "terminal"
    | "ssh"
    | "auth_required"
    | "host_key_unknown"
    | "host_key_mismatch"
    | "io"
    | "conflict"
    | "cancelled"
    | "sftp"
    | "serialization"
    | "other";
  message: string;
  hostKey: HostKeyPrompt | null;
}

// ---------------------------------------------------------------- files ---

export type EntryKind = "file" | "dir" | "symlink" | "other";

export interface FileEntry {
  name: string;
  path: string;
  kind: EntryKind;
  targetIsDir: boolean;
  size: number;
  /** Unix seconds. */
  modified: number | null;
  permissions: number | null;
  owner: string | null;
  group: string | null;
  hidden: boolean;
  readonly: boolean;
}

export interface DirListing {
  path: string;
  parent: string | null;
  entries: FileEntry[];
}

export interface Place {
  name: string;
  path: string;
}

export interface SftpInfo {
  id: string;
  sessionId: string;
  title: string;
  home: string;
  protocol: string;
}

export type TransferDirection = "upload" | "download";
export type ConflictPolicy = "replace" | "skip" | "rename";
export type TransferStatus = "queued" | "running" | "paused" | "completed" | "failed" | "cancelled";

export interface TransferInfo {
  id: string;
  sftpId: string;
  sessionId: string;
  direction: TransferDirection;
  name: string;
  source: string;
  destination: string;
  totalBytes: number;
  transferredBytes: number;
  filesTotal: number;
  filesDone: number;
  filesSkipped: number;
  currentFile: string | null;
  status: TransferStatus;
  error: string | null;
  speed: number;
  startedAt: string | null;
  finishedAt: string | null;
  /** Integrity verification (SHA-256) was requested (SFTP only). */
  verify: boolean;
  /** `true` verified, `false` mismatch (failed), `null` not verified. */
  verified: boolean | null;
}

export type SyncAction = "copy" | "update" | "skip" | "extraneous";

export interface SyncPlanItem {
  rel: string;
  action: SyncAction;
  size: number;
}

export interface SyncSummary {
  toCopy: number;
  toUpdate: number;
  extraneous: number;
  unchanged: number;
  bytes: number;
  items: SyncPlanItem[];
}

export interface SyncRunResult {
  transferIds: string[];
  deleted: number;
  toCopy: number;
  toUpdate: number;
}

export type BidiAction = "push" | "pull" | "conflict" | "skip";
export type ConflictResolution = "local" | "remote" | "both" | "skip";

export interface BidiPlanItem {
  rel: string;
  action: BidiAction;
  localSize: number | null;
  remoteSize: number | null;
}

export interface BidiSummary {
  push: number;
  pull: number;
  conflicts: number;
  unchanged: number;
  bytes: number;
  items: BidiPlanItem[];
}

export interface BidiRunResult {
  transferIds: string[];
  pushed: number;
  pulled: number;
  conflicts: number;
  skipped: number;
}

export interface TransferRecord {
  id: string;
  sessionId: string | null;
  direction: TransferDirection;
  source: string;
  destination: string;
  bytes: number;
  status: string;
  message: string | null;
  createdAt: string;
}

export interface EditorFile {
  path: string;
  name: string;
  content: string;
  size: number;
  modified: number | null;
  readonly: boolean;
}

export type ActivityCategory =
  | "tunnel"
  | "macro"
  | "multi_exec"
  | "network"
  | "monitoring"
  | "transfer"
  | "system";

/** Every category, in the order shown in the audit view. */
export const ACTIVITY_CATEGORIES: ActivityCategory[] = [
  "tunnel",
  "macro",
  "multi_exec",
  "network",
  "monitoring",
  "transfer",
  "system",
];

export interface ActivityEntry {
  id: string;
  category: ActivityCategory;
  sessionId: string | null;
  title: string;
  detail: string | null;
  status: string;
  createdAt: string;
}

export interface ActivityFilter {
  categories?: ActivityCategory[];
  sessionId?: string;
  search?: string;
  from?: string;
  to?: string;
  limit?: number;
}

// ----------------------------------------------------------- ssh tools ---

export interface SshKey {
  id: string;
  name: string;
  keyType: string;
  fingerprint: string | null;
  publicKey: string | null;
  privateKeyPath: string | null;
  passphraseCredentialId: string | null;
  managed: boolean;
  encrypted: boolean;
  createdAt: string;
  updatedAt: string;
}

export type TunnelKind = "local" | "remote" | "dynamic";

export interface Tunnel {
  id: string;
  name: string;
  sessionId: string;
  kind: TunnelKind;
  bindAddress: string;
  bindPort: number;
  targetHost: string | null;
  targetPort: number | null;
  autoStart: boolean;
  createdAt: string;
  updatedAt: string;
}

export type TunnelInput = Omit<Tunnel, "id" | "createdAt" | "updatedAt">;

export type TunnelState = "stopped" | "starting" | "running" | "reconnecting" | "error";

export interface TunnelStatus {
  id: string;
  state: TunnelState;
  error: string | null;
  activeConnections: number;
  totalConnections: number;
  startedAt: string | null;
  boundPort: number | null;
}

// --- Mount as drive (rclone-backed virtual drives) ---

export interface RcloneInfo {
  path: string;
  version: string | null;
  source: "path" | "managed";
}

export interface MountDependencies {
  rclone: RcloneInfo | null;
  driverPresent: boolean;
  /** The driver this OS needs: "winfsp" | "macfuse" | "fuse". */
  driverName: string;
  ready: boolean;
}

export type MountState = "mounting" | "mounted" | "reconnecting" | "error" | "unmounted";

export interface MountStatus {
  id: string;
  sessionId: string;
  sessionName: string;
  state: MountState;
  /** The drive letter ("Z:") or mountpoint path. */
  target: string;
  pid: number | null;
  startedAt: string | null;
  error: string | null;
}

/**
 * One-off, per-mount overrides from the "Mount options" dialog, applied on top
 * of the session's stored preferences. Convention mirrors the backend: a present
 * value is an explicit choice that WINS over the session value (an empty string
 * clears the preference — home root / Auto letter / default mountpoint), while a
 * field left `undefined`/`null` means "use the session's stored value".
 */
export interface MountOverrides {
  /** SFTP subtree exposed as the drive root; "" = login/home directory. */
  remotePath?: string | null;
  /** Preferred Windows drive letter; "" = Auto. */
  driveLetter?: string | null;
  /** Custom Unix mountpoint; "" = default under the data dir. */
  mountPath?: string | null;
  /** VFS cache mode (off|minimal|writes|full). */
  cacheMode?: string | null;
}

// --- Standalone network drives (SMB/CIFS, WebDAV, FTP) ---

export type NetworkMountType = "smb" | "webdav" | "ftp";

/** A saved standalone network drive, managed from the Mounts view. Never carries
 *  a password: `hasPassword` reflects whether one is stored in the vault. */
export interface NetworkMount {
  id: string;
  name: string;
  type: NetworkMountType;
  host: string | null;
  port: number | null;
  share: string | null;
  url: string | null;
  domain: string | null;
  vendor: string | null;
  username: string | null;
  remotePath: string | null;
  driveLetter: string | null;
  mountPath: string | null;
  cacheMode: string | null;
  cacheMaxSize: string | null;
  explicitTls: boolean;
  autoMount: boolean;
  hasPassword: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Create/update payload for a network drive. `password`: a non-empty string is
 *  stored in the vault; "" clears a stored password; `undefined`/`null` leaves it
 *  unchanged on update. */
export interface NetworkMountInput {
  name: string;
  type: NetworkMountType;
  host?: string | null;
  port?: number | null;
  share?: string | null;
  url?: string | null;
  domain?: string | null;
  vendor?: string | null;
  username?: string | null;
  remotePath?: string | null;
  driveLetter?: string | null;
  mountPath?: string | null;
  cacheMode?: string | null;
  cacheMaxSize?: string | null;
  explicitTls?: boolean;
  autoMount?: boolean;
  password?: string | null;
}

/** VFS cache tuning overrides sent to the backend (all optional). */
export interface MountOptions {
  cacheMode?: string;
  cacheMaxSize?: string;
  cacheMaxAge?: string;
  dirCacheTime?: string;
  readAhead?: string;
  bufferSize?: string;
  transfers?: number;
  checkers?: number;
  writeBack?: string;
}

/** When a command step runs, judged on the previous command's exit status.
 *  Only runs on servers (background exec) know exit codes. */
export type StepCondition = "always" | "if_succeeded" | "if_failed";

export interface MacroStep {
  kind: "command" | "delay";
  value: string;
  condition?: StepCondition;
}

export interface Macro {
  id: string;
  name: string;
  description: string | null;
  shortcut: string | null;
  protocols: string[];
  steps: MacroStep[];
  createdAt: string;
  updatedAt: string;
}

export type MacroInput = Pick<Macro, "name" | "description" | "shortcut" | "protocols" | "steps">;

export interface Snippet {
  id: string;
  name: string;
  command: string;
  description: string | null;
  /** Optional free-text grouping (nullable). */
  folder: string | null;
  createdAt: string;
  updatedAt: string;
}

export type SnippetInput = Pick<Snippet, "name" | "command" | "description" | "folder">;

export type ExecStatus = "pending" | "connecting" | "running" | "ok" | "failed" | "skipped";

export interface ExecEvent {
  runId: string;
  sessionId: string;
  sessionName: string;
  host: string;
  status: ExecStatus;
  step: number;
  exitCode: number | null;
  output: string | null;
  message: string | null;
  durationMs: number;
}

export interface CommandRecord {
  id: string;
  sessionId: string | null;
  sessionName: string | null;
  command: string;
  source: string;
  exitStatus: number | null;
  createdAt: string;
}

// ------------------------------------------------------- remote desktop ---

export interface VncInfo {
  id: string;
  width: number;
  height: number;
  name: string;
  viaBastion: boolean;
}

export type VncEvent = { type: "bell" } | { type: "clipboard"; text: string } | { type: "closed"; reason: string | null };

export type VncInput =
  | { type: "pointer"; x: number; y: number; buttons: number }
  | { type: "key"; keysym: number; down: boolean }
  | { type: "clipboard"; text: string }
  | { type: "refresh" };

export interface RdpViewInfo {
  id: string;
  width: number;
  height: number;
  viaBastion: boolean;
}

export type RdpViewEvent = { type: "closed"; reason: string | null } | { type: "clipboard"; text: string };

export type RdpInput =
  | { type: "pointer"; x: number; y: number; buttons: number }
  | { type: "wheel"; x: number; y: number; delta: number }
  | { type: "key"; code: string; down: boolean }
  | { type: "text"; text: string }
  | { type: "releaseAll" }
  | { type: "clipboard"; text: string };

export interface RdpClient {
  kind: "free-rdp3" | "free-rdp2" | "mstsc" | "mac-open";
  path: string;
  name: string;
}

export type RdpEvent =
  | { state: "running"; pid: number | null }
  | { state: "output"; line: string }
  | { state: "exited"; code: number | null; message: string | null };

export interface RdpLaunch {
  id: string;
  client: RdpClient;
  tunnelPort: number | null;
  passwordSent: boolean;
}

// ------------------------------------------------------ network & monitor ---

export interface DnsRecord {
  recordType: string;
  value: string;
  ttl: number;
}
export interface DnsResult {
  query: string;
  records: DnsRecord[];
  server: string;
  elapsedMs: number;
}
export type LineEvent = { type: "line"; text: string } | { type: "done"; code: number | null; cancelled: boolean } | { type: "error"; message: string };
export interface PortResult {
  port: number;
  state: "open" | "closed" | "filtered";
  elapsedMs: number;
  address: string | null;
}
export type PortEvent =
  | ({ type: "result" } & PortResult)
  | { type: "done"; open: number; closed: number; filtered: number; cancelled: boolean; elapsedMs: number };
export interface UdpResult {
  address: string;
  reply: string | null;
  replyBytes: number;
  elapsedMs: number;
  note: string;
}
export interface LocalNetwork {
  hostname: string;
  interfaces: { name: string; addresses: string[]; loopback: boolean }[];
  dnsServers: string[];
}
export interface HttpResponse {
  status: number;
  reason: string;
  version: string;
  url: string;
  remoteAddr: string | null;
  headers: [string, string][];
  body: string;
  bodyBytes: number;
  truncated: boolean;
  elapsedMs: number;
}
export interface CertInfo {
  subject: string;
  issuer: string;
  serial: string;
  notBefore: string;
  notAfter: string;
  daysLeft: number;
  san: string[];
  signatureAlgorithm: string;
  publicKey: string;
  sha256: string;
  isCa: boolean;
}
export interface TlsReport {
  host: string;
  port: number;
  address: string;
  trusted: boolean;
  trustError: string | null;
  protocol: string;
  cipherSuite: string;
  alpn: string | null;
  chain: CertInfo[];
  elapsedMs: number;
}
export type BandwidthEvent =
  | { type: "progress"; bytes: number; elapsedMs: number; mbps: number }
  | { type: "done"; bytes: number; elapsedMs: number; mbps: number; cancelled: boolean; error: string | null };

export interface MonitorSample {
  at: string;
  hostname: string;
  kernel: string;
  distro: string;
  /** `ID` from /etc/os-release, e.g. "debian". */
  distroId: string;
  /** Account the probe ran as. */
  user: string;
  cpus: number;
  cpuPercent: number | null;
  memTotalKb: number;
  memAvailableKb: number;
  swapTotalKb: number;
  swapFreeKb: number;
  load: [number, number, number];
  uptimeSecs: number;
  disks: { filesystem: string; mount: string; totalKb: number; usedKb: number }[];
  net: { iface: string; rxBytes: number; txBytes: number; rxRate: number | null; txRate: number | null }[];
  processes: { pid: number; user: string; cpu: number; mem: number; command: string }[];
}
export type MonitorEvent = { type: "sample"; sample: MonitorSample } | { type: "error"; message: string } | { type: "stopped" };
export interface MonitorSummary {
  id: string;
  sessionId: string;
  last: MonitorSample | null;
}

// Phase 7: maintenance
export interface BackupInfo {
  path: string;
  bytes: number;
  modified: string | null;
  schemaVersion: number;
  sessions: number;
  folders: number;
  credentials: number;
  sshKeys: number;
  tunnels: number;
  macros: number;
}
export interface CrashReport {
  path: string;
  createdAt: string | null;
  summary: string;
}
export interface FullBackupInfo {
  appVersion: string;
  createdAt: string;
  schemaVersion: number;
  sessions: number;
  credentials: number;
  sshKeys: number;
  managedKeyFiles: number;
  path: string;
}
