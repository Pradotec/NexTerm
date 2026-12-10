// Types mirroring the Rust models (serde camelCase).

export type Protocol = "ssh" | "sftp" | "rdp" | "vnc" | "telnet" | "serial" | "local";
export type AuthMethod = "password" | "key" | "agent" | "keyboard_interactive" | "none";
export type Environment = "production" | "staging" | "development" | "test" | "local" | "other";

export interface EnvVar {
  name: string;
  value: string;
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
  jumpHost?: { sessionId?: string | null } | null;
  agentForwarding?: boolean;
  domain?: string | null;
  resolution?: string | null;
  serialPort?: string | null;
  baudRate?: number | null;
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

export interface ImportReport {
  folders: number;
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

export interface ActivityEntry {
  id: string;
  category: "tunnel" | "macro" | "multi_exec" | "network" | "monitoring" | "transfer" | "system";
  sessionId: string | null;
  title: string;
  detail: string | null;
  status: string;
  createdAt: string;
}
