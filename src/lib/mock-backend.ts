// In-memory implementation of the backend commands. Used ONLY outside the
// desktop runtime: by unit tests and by UI previews. It never runs inside
// the packaged application (see transport.ts).

import { emptySessionInput } from "./sessions";
import { fileHandlers, resetMockFiles, seedPreviewTransfers } from "./mock-files";
import { demoData } from "./mock-demo";
import { resetMockTools, seedDemoTools, toolHandlers } from "./mock-tools";
import { netHandlers, resetMockNet } from "./mock-net";
import type { Credential, Folder, Session, TerminalEvent } from "@/types";

interface MockState {
  sessions: Session[];
  folders: Folder[];
  settings: Record<string, unknown>;
  credentials: (Credential & { secret?: string })[];
  layouts: Record<string, unknown>;
  /** Simulated encrypted file vault (tests); absent = OS / in-memory vault. */
  fileVault?: { password: string | null; unlocked: boolean };
}

/** Version reported by the mock `app_info`, shared with the default settings so
 *  the onboarding/what's-new UI treats the mock user as already-onboarded. */
export const MOCK_APP_VERSION = "0.7.0";

/** A fresh, already-onboarded settings map for the mock backend: full-App tests
 *  represent a returning user, so the first-run onboarding modal stays hidden.
 *  The dedicated onboarding test opts back into first-run explicitly. */
const defaultMockSettings = (): Record<string, unknown> => ({
  "onboarding.done": true,
  "app.lastSeenVersion": MOCK_APP_VERSION,
});

const now = () => new Date().toISOString();
const uid = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

export const mockState: MockState = { sessions: [], folders: [], settings: defaultMockSettings(), credentials: [], layouts: {} };

export function resetMockBackend() {
  resetMockFiles();
  resetMockTools();
  resetMockNet();
  mockState.sessions = [];
  mockState.folders = [];
  mockState.settings = defaultMockSettings();
  mockState.credentials = [];
  mockState.layouts = {};
  delete mockState.fileVault;
}

function fail(kind: string, message: string): never {
  throw { kind, message, hostKey: null };
}

function validate(input: Record<string, unknown>) {
  const name = String(input.name ?? "").trim();
  if (!name) fail("validation", "session name is required");
  const protocol = input.protocol as string;
  const host = String(input.host ?? "").trim();
  if (protocol !== "local" && protocol !== "serial" && protocol !== "s3") {
    if (!host) fail("validation", "host is required");
    if (!/^[A-Za-z0-9._:\-[\]]+$/.test(host)) fail("validation", `'${host}' is not a valid host name or IP address`);
  }
  const tags = Array.from(
    new Map(
      ((input.tags as string[]) ?? []).map((t) => t.trim()).filter(Boolean).map((t) => [t.toLowerCase(), t]),
    ).values(),
  ).sort((a, b) => a.localeCompare(b));
  return { ...input, name, host, tags };
}

type Handler = (args: Record<string, any>) => unknown;

let demoMode = false;

const MOCK_SSH_CONFIG = [
  { alias: "bastion", hostName: "bastion.example.com", user: "jump", port: 2222, identityFile: "/home/user/.ssh/id_ed25519", proxyJump: [], forwardAgent: false, serverAliveInterval: 30, connectTimeout: null, unsupported: [] },
  { alias: "app-01", hostName: "10.20.0.11", user: "deploy", port: null, identityFile: "/home/user/.ssh/deploy_ed25519", proxyJump: ["bastion"], forwardAgent: true, serverAliveInterval: 30, connectTimeout: null, unsupported: [] },
  { alias: "app-02", hostName: "10.20.0.12", user: "deploy", port: null, identityFile: "/home/user/.ssh/deploy_ed25519", proxyJump: ["bastion"], forwardAgent: true, serverAliveInterval: 30, connectTimeout: null, unsupported: [] },
  { alias: "legacy-nas", hostName: "nas.lan", user: "admin", port: null, identityFile: null, proxyJump: [], forwardAgent: false, serverAliveInterval: 30, connectTimeout: 10, unsupported: ["ProxyCommand nc -X 5 -x proxy:1080 %h %p", "LocalForward 8080 localhost:80"] },
  { alias: "gw-chain", hostName: "10.30.0.9", user: "deploy", port: null, identityFile: "/home/user/.ssh/deploy_ed25519", proxyJump: ["bastion", "app-01"], forwardAgent: false, serverAliveInterval: 30, connectTimeout: null, unsupported: [] },
];

const handlers: Record<string, Handler> = {
  list_sessions: () => mockState.sessions,
  get_session: ({ id }) => mockState.sessions.find((s) => s.id === id) ?? fail("not_found", `session ${id}`),
  create_session: ({ input }) => {
    const v = validate(input);
    const s: Session = {
      ...(v as unknown as Session),
      id: uid(),
      sortOrder: mockState.sessions.length + 1,
      lastConnectedAt: null,
      createdAt: now(),
      updatedAt: now(),
    };
    mockState.sessions.push(s);
    return s;
  },
  update_session: ({ id, input }) => {
    const i = mockState.sessions.findIndex((s) => s.id === id);
    if (i < 0) fail("not_found", `session ${id}`);
    mockState.sessions[i] = { ...mockState.sessions[i], ...(validate(input) as object), updatedAt: now() };
    return mockState.sessions[i];
  },
  delete_sessions: ({ ids }) => {
    const before = mockState.sessions.length;
    mockState.sessions = mockState.sessions.filter((s) => !ids.includes(s.id));
    return before - mockState.sessions.length;
  },
  duplicate_session: ({ id }) => {
    const s = mockState.sessions.find((x) => x.id === id) ?? fail("not_found", id);
    return handlers.create_session({ input: { ...s, name: `${s.name} (copy)`, favorite: false } });
  },
  set_session_favorite: ({ id, favorite }) => {
    const s = mockState.sessions.find((x) => x.id === id) ?? fail("not_found", id);
    s.favorite = favorite;
    return s;
  },
  move_sessions: ({ ids, folderId }) => {
    mockState.sessions.forEach((s) => ids.includes(s.id) && (s.folderId = folderId));
  },
  bulk_update_sessions: ({ ids, update }) => {
    mockState.sessions.forEach((s) => {
      if (!ids.includes(s.id)) return;
      if ("folderId" in update) s.folderId = update.folderId;
      if (update.environment) s.environment = update.environment;
      if (update.favorite !== undefined) s.favorite = update.favorite;
      const remove = new Set(((update.removeTags ?? []) as string[]).map((t) => t.toLowerCase()));
      const tags = s.tags.filter((t) => !remove.has(t.toLowerCase()));
      for (const t of (update.addTags ?? []) as string[]) if (!tags.some((x) => x.toLowerCase() === t.toLowerCase())) tags.push(t);
      s.tags = tags.sort((a, b) => a.localeCompare(b));
    });
  },
  list_tags: () => Array.from(new Set(mockState.sessions.flatMap((s) => s.tags))).sort(),
  export_sessions: () => mockState.sessions.length,
  import_sessions: () => ({ folders: 0, sessions: 0, skipped: [] }),
  ssh_config_preview: ({ path }) => {
    const hosts = MOCK_SSH_CONFIG;
    const existing = hosts
      .filter((h) => mockState.sessions.some((x) => x.name.toLowerCase() === h.alias.toLowerCase()))
      .map((h) => h.alias);
    return { path: (path as string | null) ?? "/home/user/.ssh/config", hosts, existing };
  },
  ssh_config_import: ({ aliases, folderId }) => {
    let sessions = 0;
    const skipped: string[] = [];
    const created: { id: string; name: string; hops: string[] }[] = [];
    for (const h of MOCK_SSH_CONFIG.filter((x) => (aliases as string[]).includes(x.alias))) {
      if (mockState.sessions.some((x) => x.name.toLowerCase() === h.alias.toLowerCase())) {
        skipped.push(`${h.alias}: a session for this host already exists`);
        continue;
      }
      const s = handlers.create_session({
        input: {
          ...emptySessionInput(),
          name: h.alias,
          host: h.hostName,
          port: h.port,
          username: h.user,
          authMethod: h.identityFile ? "key" : "password",
          privateKeyPath: h.identityFile,
          folderId: folderId ?? null,
          tags: ["ssh-config"],
        },
      }) as Session;
      created.push({ id: s.id, name: s.name, hops: h.proxyJump });
      sessions++;
    }
    // Link each ProxyJump hop to the session of that alias, preserving order.
    for (const c of created) {
      if (!c.hops.length) continue;
      const chain: { sessionId: string }[] = [];
      let missing: string | undefined;
      for (const hop of c.hops) {
        const target = mockState.sessions.find((t) => t.name.toLowerCase() === hop.toLowerCase() && t.id !== c.id);
        if (!target) {
          missing = hop;
          break;
        }
        chain.push({ sessionId: target.id });
      }
      if (missing) {
        skipped.push(`${c.name}: jump host '${missing}' is not a known session`);
        continue;
      }
      const s = mockState.sessions.find((x) => x.id === c.id);
      if (!s) continue;
      if (chain.length === 1) s.options.jumpHost = { sessionId: chain[0].sessionId };
      else s.options.jumpChain = chain;
    }
    return { folders: 0, sessions, skipped };
  },
  ssh_config_export: () => mockState.sessions.filter((x) => x.protocol === "ssh").length,
  mobaxterm_preview: ({ path }) => ({
    path: path as string,
    passwordEntries: 2,
    hosts: [
      { key: "\nWeb server", name: "Web server", folder: "", protocol: "ssh", host: "192.168.1.10", port: 22, username: "deploy", hasPassword: true, existing: false, supported: true, unsupported: [] },
      { key: "Pro/Infra\nGateway", name: "Gateway", folder: "Pro/Infra", protocol: "rdp", host: "10.0.0.1", port: 3389, username: "administrator", hasPassword: true, existing: false, supported: true, unsupported: [] },
      { key: "Pro/Infra\nLegacy FTP", name: "Legacy FTP", folder: "Pro/Infra", protocol: "ftp", host: "ftp.example.com", port: 21, username: "anon", hasPassword: false, existing: false, supported: true, unsupported: [] },
    ],
  }),
  mobaxterm_import: ({ keys }) => {
    const n = (keys as string[]).filter((k) => !k.endsWith("Legacy FTP")).length;
    return { folders: 1, sessions: n, passwords: n, passwordsFailed: 0, skipped: [] };
  },
  putty_preview: ({ path }) => ({
    path: path as string,
    hosts: [
      { key: "Web Server", name: "Web Server", protocol: "ssh", host: "192.0.2.10", port: 22, username: "deploy", hasKey: true, compression: true, existing: false, supported: true, unsupported: ["PuTTY .ppk key (add it in the key manager after import)"] },
      { key: "Old Box", name: "Old Box", protocol: "telnet", host: "10.0.0.9", port: 23, username: null, hasKey: false, compression: false, existing: false, supported: true, unsupported: [] },
      { key: "Bare", name: "Bare", protocol: "unsupported", host: "example.test", port: null, username: null, hasKey: false, compression: false, existing: false, supported: false, unsupported: ["protocol 'raw' is not supported by NexTerm"] },
    ],
  }),
  putty_import: ({ keys, folderId }) => {
    let sessions = 0;
    const skipped: string[] = [];
    const supported: Record<string, { protocol: string; host: string; port: number | null; username: string | null; hasKey: boolean }> = {
      "Web Server": { protocol: "ssh", host: "192.0.2.10", port: 22, username: "deploy", hasKey: true },
      "Old Box": { protocol: "telnet", host: "10.0.0.9", port: 23, username: null, hasKey: false },
    };
    for (const key of keys as string[]) {
      const s = supported[key];
      if (!s) {
        skipped.push(`${key}: unsupported protocol 'raw'`);
        continue;
      }
      handlers.create_session({
        input: {
          ...emptySessionInput(),
          name: key,
          protocol: s.protocol,
          host: s.host,
          port: s.port,
          username: s.username,
          authMethod: s.hasKey ? "key" : "password",
          folderId: folderId ?? null,
          tags: ["putty"],
        },
      });
      sessions++;
    }
    return { sessions, skipped };
  },
  list_folders: () => mockState.folders,
  create_folder: ({ input }) => {
    if (!String(input.name).trim()) fail("validation", "folder name is required");
    const f: Folder = {
      id: uid(),
      parentId: input.parentId ?? null,
      name: String(input.name).trim(),
      color: null,
      sortOrder: mockState.folders.length,
      expanded: true,
      createdAt: now(),
      updatedAt: now(),
    };
    mockState.folders.push(f);
    return f;
  },
  rename_folder: ({ id, name }) => {
    const f = mockState.folders.find((x) => x.id === id) ?? fail("not_found", id);
    f.name = name;
    return f;
  },
  move_folder: ({ id, parentId }) => {
    const f = mockState.folders.find((x) => x.id === id) ?? fail("not_found", id);
    f.parentId = parentId;
    return f;
  },
  set_folder_expanded: ({ id, expanded }) => {
    const f = mockState.folders.find((x) => x.id === id);
    if (f) f.expanded = expanded;
  },
  delete_folder: ({ id }) => {
    const f = mockState.folders.find((x) => x.id === id);
    mockState.folders = mockState.folders.filter((x) => x.id !== id);
    mockState.sessions.forEach((s) => s.folderId === id && (s.folderId = f?.parentId ?? null));
  },
  get_settings: () => mockState.settings,
  set_settings: ({ values }) => Object.assign(mockState.settings, values),
  reset_settings: () => (mockState.settings = {}),
  get_layout: ({ name }) => mockState.layouts[name] ?? null,
  save_layout: ({ name, layout }) => (mockState.layouts[name] = layout),
  list_credentials: () => mockState.credentials.map(({ secret: _s, ...c }) => c),
  create_credential: ({ input }) => {
    const c = { ...input, id: uid(), hasSecret: !!input.secret, createdAt: now(), updatedAt: now() };
    mockState.credentials.push(c);
    const { secret: _s, ...pub } = c;
    return pub;
  },
  update_credential: ({ id, input }) => {
    const c = mockState.credentials.find((x) => x.id === id) ?? fail("not_found", id);
    Object.assign(c, input, { hasSecret: input.secret === undefined || input.secret === null ? c.hasSecret : !!input.secret });
    const { secret: _s, ...pub } = c;
    return pub;
  },
  delete_credential: ({ id }) => {
    mockState.credentials = mockState.credentials.filter((c) => c.id !== id);
  },
  vault_info: () =>
    demoMode
      ? { backend: "Windows Credential Manager", persistent: true, kind: "os", locked: false, initialized: true }
      : mockState.fileVault
        ? { backend: "Encrypted file vault", persistent: true, kind: "file", locked: !mockState.fileVault.unlocked, initialized: !!mockState.fileVault.password }
        : { backend: "Preview (in-memory)", persistent: false, kind: "memory", locked: false, initialized: true },
  vault_unlock: (a) => {
    const v = mockState.fileVault;
    if (!v) fail("validation", "the OS credential store does not need unlocking");
    if (!v.password) {
      if (a.password.length < 8) fail("validation", "the master password needs at least 8 characters");
      v.password = a.password;
    } else if (v.password !== a.password) fail("vault", "wrong master password");
    v.unlocked = true;
  },
  vault_lock: () => {
    if (mockState.fileVault) mockState.fileVault.unlocked = false;
  },
  trust_host_key: () => undefined,
  list_known_hosts: () => [],
  remove_known_host: () => undefined,
  export_known_hosts: () => "",
  list_connection_history: ({ query }) => demoHistory.filter((h) => !query?.event || h.event === query.event).slice(0, query?.limit ?? 500),
  clear_connection_history: () => 0,
  prune_history_now: () => ({ connectionHistory: 0, commandHistory: 0, transferHistory: 0, activityLog: 0, total: 0 }),
  dashboard_stats: () => ({
    totalSessions: mockState.sessions.length,
    favoriteSessions: mockState.sessions.filter((s) => s.favorite).length,
    totalFolders: mockState.folders.length,
    byProtocol: Object.entries(
      mockState.sessions.reduce<Record<string, number>>((a, s) => ((a[s.protocol] = (a[s.protocol] ?? 0) + 1), a), {}),
    ),
    byEnvironment: Object.entries(
      mockState.sessions.reduce<Record<string, number>>((a, s) => ((a[s.environment] = (a[s.environment] ?? 0) + 1), a), {}),
    ),
    failures24h: demoHistory.filter((h) => h.event === "error").length,
    connections24h: demoHistory.filter((h) => h.event === "connected").length,
  }),
  recent_sessions: () => mockState.sessions.filter((s) => s.lastConnectedAt),
  app_info: () => ({
    name: "NexTerm",
    version: MOCK_APP_VERSION,
    os: demoMode ? "windows" : "preview",
    arch: demoMode ? "x86_64" : "",
    dataDir: demoMode ? "C:\\Users\\admin\\AppData\\Roaming\\NexTerm" : "(preview)",
    databasePath: demoMode ? "C:\\Users\\admin\\AppData\\Roaming\\NexTerm\\nexterm.db" : "(preview)",
    logDir: demoMode ? "C:\\Users\\admin\\AppData\\Local\\NexTerm\\logs" : "(preview)",
    vaultBackend: demoMode ? "Windows Credential Manager" : "Preview (in-memory)",
    updatesConfigured: false,
  }),
  list_shells: () => [{ id: "preview", name: "Preview shell", program: "preview", args: [], isDefault: true }],
  // Multi-window pop-out: the desktop runtime spawns a real OS window. In the
  // browser preview / tests there is no Tauri multiwindow, so open a plain
  // browser window as a best-effort stand-in (and never throw). Returns a label.
  open_session_window: ({ sessionId }) => {
    const id = typeof sessionId === "string" ? sessionId.trim() : "";
    if (id === "") fail("validation", "a session id is required to open a new window");
    const label = `popout-${id}`;
    if (typeof window !== "undefined" && typeof window.open === "function") {
      const url = `${window.location.pathname}?popout=${encodeURIComponent(id)}`;
      try {
        window.open(url, label);
      } catch {
        // Popup blocked or unavailable (e.g. jsdom): ignore — this is a preview no-op.
      }
    }
    return label;
  },
  open_logs_folder: () => undefined,
  list_session_logs: () => [],
  open_app_logs_folder: () => undefined,
  read_app_log: () => ({
    name: "nexterm.log.2026-12-29",
    content:
      "2026-12-29T09:12:44Z  INFO opening database path=/preview/nexterm.db\n" +
      "2026-12-29T09:12:45Z  INFO history retention applied pruned=3\n" +
      "2026-12-29T09:13:01Z  WARN automatic backup skipped: nothing changed\n",
  }),
  copy_diagnostics: () =>
    [
      "NexTerm diagnostics",
      `version: ${MOCK_APP_VERSION}`,
      "os: preview ",
      "app log dir: (preview)/logs",
      "vault: Preview (in-memory)",
      "",
      "--- nexterm.log.2026-12-29 (last 64 KiB) ---",
      "2026-12-29T09:12:44Z  INFO opening database",
    ].join("\n") + "\n",
  open_local_terminal: ({ onEvent }) => mockTerminal(onEvent, "Preview shell"),
  connect_ssh: ({ onEvent }) => {
    if (!demoMode) fail("ssh", "SSH connections are only available in the NexTerm desktop application");
    const info = mockTerminal(onEvent as { onmessage: (e: TerminalEvent) => void }, "web-01", true);
    return { ...info, kind: "ssh" };
  },
  test_ssh_connection: () => fail("ssh", "SSH connections are only available in the NexTerm desktop application"),
  terminal_write: ({ id, data }) => {
    const t = terminals.get(id);
    if (!t) return;
    // Minimal line echo so previews show interaction.
    for (const ch of data as string) {
      if (ch === "\r") {
        t({ type: "data", data: `\r\n(preview) ${"$"} ` });
      } else if (ch === "\u007f") {
        t({ type: "data", data: "\b \b" });
      } else {
        t({ type: "data", data: ch });
      }
    }
  },
  terminal_resize: () => undefined,
  terminal_close: ({ id }) => {
    terminals.get(id)?.({ type: "exit", code: 0 });
    terminals.delete(id);
  },
};

const terminals = new Map<string, (e: TerminalEvent) => void>();

function mockTerminal(channel: { onmessage: (e: TerminalEvent) => void }, title: string, ssh = false) {
  const id = uid();
  const send = (e: TerminalEvent) => channel.onmessage(e);
  terminals.set(id, send);
  setTimeout(() => {
    send({ type: "status", status: "connected", message: null });
    send({
      type: "data",
      data: ssh
        ? "Welcome to Ubuntu 24.04.1 LTS (GNU/Linux 6.8.0-49-generic x86_64)\r\n\r\nLast login: Thu Dec 10 09:12:44 2026 from 10.0.0.12\r\n\x1b[32mdeploy@web-01\x1b[0m:\x1b[34m~\x1b[0m$ "
        : "\x1b[38;2;91;156;245mNexTerm preview terminal\x1b[0m — the real PTY runs in the desktop app.\r\n(preview) $ ",
    });
  }, 0);
  return { id, kind: "local", sessionId: null, title };
}

Object.assign(handlers, fileHandlers, toolHandlers(() => mockState.sessions), netHandlers(() => mockState.sessions));

let demoHistory: import("@/types").ConnectionEvent[] = [];
if (typeof window !== "undefined" && /[?&]demo\b/.test(window.location.search)) {
  demoMode = true;
  const d = demoData();
  mockState.folders = d.folders;
  mockState.sessions = d.sessions;
  demoHistory = d.history;
  seedDemoTools(d.sessions);
  (window as unknown as Record<string, unknown>).__nxSeedTransfers = seedPreviewTransfers;
}

export async function mockInvoke<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const h = handlers[cmd];
  if (!h) fail("other", `unknown command ${cmd}`);
  // Return deep copies so callers cannot mutate the mock store.
  const r = h(args);
  return (r === undefined ? undefined : JSON.parse(JSON.stringify(r))) as T;
}
