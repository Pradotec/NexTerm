// In-memory SSH keys, tunnels, macros and multi-exec for tests and UI
// previews only. Nothing here touches the network.

import { encodeFrame } from "@/features/remote-desktop/frames";
import type { ActivityEntry, CommandRecord, ExecEvent, Macro, MountStatus, NetworkMount, NetworkMountInput, Session, Snippet, SshKey, Tunnel, TunnelStatus } from "@/types";

type Handler = (args: Record<string, any>) => unknown;
type Chan<T> = { onmessage: (t: T) => void };

const now = () => new Date().toISOString();
let seq = 0;
const uid = (p: string) => `${p}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export const toolState = {
  keys: [] as SshKey[],
  tunnels: [] as Tunnel[],
  status: {} as Record<string, TunnelStatus>,
  macros: [] as Macro[],
  snippets: [] as Snippet[],
  commands: [] as CommandRecord[],
  activity: [] as ActivityEntry[],
  mounts: {} as Record<string, MountStatus>,
  networkMounts: [] as NetworkMount[],
  /** Inputs sent to the demo RDP view, and its event channel. */
  rdpInputs: [] as Record<string, unknown>[],
  rdpEvents: null as Chan<unknown> | null,
};
let tunnelSub: Chan<TunnelStatus> | null = null;
let mountSub: Chan<MountStatus> | null = null;

export function resetMockTools() {
  toolState.keys = [];
  toolState.tunnels = [];
  toolState.status = {};
  toolState.macros = [];
  toolState.snippets = [];
  toolState.commands = [];
  toolState.activity = baseActivity();
  toolState.mounts = {};
  toolState.networkMounts = [];
  toolState.rdpInputs = [];
  toolState.rdpEvents = null;
  tunnelSub = null;
  mountSub = null;
}

function fail(kind: string, message: string): never {
  throw { kind, message, hostKey: null };
}

const DANGEROUS: [RegExp, string][] = [
  [/\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r)\b/i, "recursive forced delete (rm -rf)"],
  [/\bmkfs(\.\w+)?\b/, "formats a filesystem (mkfs)"],
  [/\bdd\b.*\bof=\/dev\//, "writes directly to a block device (dd)"],
  [/(^|[;&|]\s*)(sudo\s+)?(reboot|shutdown|halt|poweroff)\b/, "reboots or powers off the machine"],
];
export const dangerousReason = (cmds: string[]) => {
  for (const c of cmds) for (const [re, why] of DANGEROUS) if (re.test(c)) return why;
  return null;
};

/** Mirrors the backend SnippetInput validation (trim, non-empty, fold blanks to null). */
function validateSnippetInput(input: Record<string, any>): Pick<Snippet, "name" | "command" | "description" | "folder"> {
  const name = String(input.name ?? "").trim();
  if (!name) fail("validation", "snippet name is required");
  const command = String(input.command ?? "").trim();
  if (!command) fail("validation", "snippet command is required");
  const opt = (v: unknown) => {
    const s = String(v ?? "").trim();
    return s ? s : null;
  };
  return { name, command, description: opt(input.description), folder: opt(input.folder) };
}

function log(category: ActivityEntry["category"], title: string, detail: string | null, status: string) {
  toolState.activity.unshift({ id: uid("a"), category, sessionId: null, title, detail, status, createdAt: now() });
}

/** A few demo audit entries so the audit view (and its tests) always show content. */
export function baseActivity(): ActivityEntry[] {
  const iso = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  return [
    { id: "ba1", category: "tunnel", sessionId: null, title: "Tunnel 'Postgres prod' started", detail: "127.0.0.1:15432 → 127.0.0.1:5432", status: "ok", createdAt: iso(8) },
    { id: "ba2", category: "transfer", sessionId: null, title: "Uploaded release.tar.gz", detail: "/local/release.tar.gz → /srv/app", status: "ok", createdAt: iso(20) },
    { id: "ba3", category: "system", sessionId: null, title: "Mounted 'web-01' at Z:", detail: null, status: "info", createdAt: iso(42) },
    { id: "ba4", category: "multi_exec", sessionId: null, title: "Ran on 3 servers", detail: "uptime ; df -h", status: "info", createdAt: iso(66) },
    { id: "ba5", category: "system", sessionId: null, title: "Dangerous command confirmed on 1 server", detail: "recursive forced delete (rm -rf)", status: "warn", createdAt: iso(90) },
    { id: "ba6", category: "network", sessionId: null, title: "Ping 10.0.0.9", detail: "4 packets, 0% loss", status: "ok", createdAt: iso(130) },
    { id: "ba7", category: "transfer", sessionId: null, title: "Downloaded backup.img", detail: "connection reset by peer", status: "error", createdAt: iso(180) },
  ];
}
// Seed at module load so previews (which never call resetMockTools) have content.
toolState.activity = baseActivity();

/** Mirrors the backend ActivityQuery filtering (categories set, session, text, date range). */
function filterActivity(query: Record<string, any>): ActivityEntry[] {
  const cats: string[] | undefined = query.categories?.length ? query.categories : undefined;
  const q = String(query.search ?? "").trim().toLowerCase();
  return toolState.activity
    .filter((a) => !query.category || a.category === query.category)
    .filter((a) => !cats || cats.includes(a.category))
    .filter((a) => !query.sessionId || a.sessionId === query.sessionId)
    .filter((a) => !q || `${a.title} ${a.detail ?? ""}`.toLowerCase().includes(q))
    .filter((a) => !query.from || a.createdAt >= query.from)
    .filter((a) => !query.to || a.createdAt <= query.to)
    .slice(0, query.limit ?? 1000);
}

const emit = (s: TunnelStatus) => {
  toolState.status[s.id] = s;
  tunnelSub?.onmessage(s);
};

function fakeFingerprint() {
  const b = Array.from({ length: 32 }, () => Math.floor(Math.random() * 256));
  return `SHA256:${btoa(String.fromCharCode(...b)).replace(/=+$/, "")}`;
}

export function toolHandlers(sessions: () => Session[]): Record<string, Handler> {
  return {
    list_ssh_keys: () => toolState.keys,
    generate_ssh_key: ({ request }) => {
      if (!String(request.name ?? "").trim()) fail("validation", "key name is required");
      const type = request.kind === "rsa" ? "rsa" : request.kind.startsWith("ecdsa") ? `ecdsa-sha2-nistp${request.kind.slice(-3)}` : "ed25519";
      const k: SshKey = {
        id: uid("k"),
        name: request.name.trim(),
        keyType: type,
        fingerprint: fakeFingerprint(),
        publicKey: `ssh-${type === "rsa" ? "rsa" : type} AAAAC3NzaC1lZDI1NTE5AAAAI${Math.random().toString(36).slice(2, 30)} ${request.comment ?? "nexterm"}`,
        privateKeyPath: `~/.local/share/nexterm/keys/${request.name.trim()}`,
        passphraseCredentialId: null,
        managed: true,
        encrypted: !!request.passphrase,
        createdAt: now(),
        updatedAt: now(),
      };
      toolState.keys.push(k);
      return k;
    },
    import_ssh_key: ({ name, path }) => {
      const k: SshKey = { id: uid("k"), name, keyType: "ed25519", fingerprint: fakeFingerprint(), publicKey: null, privateKeyPath: path, passphraseCredentialId: null, managed: false, encrypted: false, createdAt: now(), updatedAt: now() };
      toolState.keys.push(k);
      return k;
    },
    update_ssh_key: ({ id, name, passphraseCredentialId }) => {
      const k = toolState.keys.find((x) => x.id === id) ?? fail("not_found", `key ${id}`);
      Object.assign(k, { name, passphraseCredentialId, updatedAt: now() });
      return k;
    },
    delete_ssh_key: ({ id }) => void (toolState.keys = toolState.keys.filter((k) => k.id !== id)),
    ssh_key_usage: ({ id }) => sessions().filter((s) => s.sshKeyId === id).map((s) => [s.id, s.name]),
    export_public_key: () => undefined,

    list_tunnels: () => toolState.tunnels,
    save_tunnel: ({ id, input }) => {
      if (!String(input.name ?? "").trim()) fail("validation", "tunnel name is required");
      const clash = toolState.tunnels.find((t) => t.id !== id && t.kind !== "remote" && input.kind !== "remote" && t.bindPort === input.bindPort && t.bindAddress === input.bindAddress);
      if (clash) fail("conflict", `port ${input.bindPort} is already used by tunnel '${clash.name}'`);
      if (id) {
        const t = toolState.tunnels.find((x) => x.id === id) ?? fail("not_found", `tunnel ${id}`);
        Object.assign(t, input, { updatedAt: now() });
        return t;
      }
      const t: Tunnel = { ...input, id: uid("t"), createdAt: now(), updatedAt: now() };
      toolState.tunnels.push(t);
      return t;
    },
    delete_tunnel: ({ id }) => {
      toolState.tunnels = toolState.tunnels.filter((t) => t.id !== id);
      delete toolState.status[id];
    },
    tunnels_subscribe: ({ onEvent }) => {
      tunnelSub = onEvent as Chan<TunnelStatus>;
      return Object.values(toolState.status);
    },
    start_tunnel: ({ id }) => {
      const t = toolState.tunnels.find((x) => x.id === id) ?? fail("not_found", `tunnel ${id}`);
      emit({ id, state: "running", error: null, activeConnections: 0, totalConnections: 0, startedAt: now(), boundPort: t.bindPort });
      log("tunnel", `Tunnel '${t.name}' started`, null, "ok");
    },
    stop_tunnel: ({ id }) => emit({ id, state: "stopped", error: null, activeConnections: 0, totalConnections: 0, startedAt: null, boundPort: null }),

    // --- Mount as drive (preview/tests): rclone + driver are reported present.
    mount_dependencies: () => ({
      rclone: { path: "/usr/bin/rclone", version: "v1.68.0", source: "path" },
      driverPresent: true,
      driverName: "fuse",
      ready: true,
    }),
    download_rclone: () => ({ path: "/data/bin/rclone", version: "v1.68.0", source: "managed" }),
    list_mounts: () => Object.values(toolState.mounts),
    mounts_subscribe: ({ onEvent }) => {
      mountSub = onEvent as Chan<MountStatus>;
      return Object.values(toolState.mounts);
    },
    mount_session: ({ sessionId }) => {
      const s = sessions().find((x) => x.id === sessionId) ?? fail("not_found", "session");
      const id = uid("mnt");
      const target = `/mnt/${s.name.replace(/[^A-Za-z0-9_-]+/g, "-")}`;
      const status: MountStatus = { id, sessionId, sessionName: s.name, state: "mounting", target, pid: 4321, startedAt: now(), error: null };
      toolState.mounts[id] = status;
      mountSub?.onmessage(status);
      setTimeout(() => {
        const m = toolState.mounts[id];
        if (m) {
          m.state = "mounted";
          mountSub?.onmessage(m);
        }
      }, 20);
      log("system", `Mounted '${s.name}' at ${target}`, null, "info");
      return status;
    },
    unmount: ({ mountId }) => {
      // Works for any tracked row — including a terminal "error" row — so a
      // failed mount can be dismissed. Never throws on an unknown id.
      const m = toolState.mounts[mountId];
      if (m) {
        m.state = "unmounted";
        m.pid = null;
        mountSub?.onmessage(m);
        delete toolState.mounts[mountId];
      }
    },
    remount: ({ mountId }) => {
      // Re-arm a failed/stopped row in place: flip it back to mounting, then
      // mounted. Keeps the same id so the row is replaced, not duplicated.
      // Never throws (a missing row is a no-op) so previews/tests stay green.
      const m = toolState.mounts[mountId];
      if (!m) return undefined;
      m.state = "mounting";
      m.pid = 4321;
      m.error = null;
      m.startedAt = now();
      mountSub?.onmessage(m);
      setTimeout(() => {
        const cur = toolState.mounts[mountId];
        if (cur) {
          cur.state = "mounted";
          mountSub?.onmessage(cur);
        }
      }, 20);
      return { ...m };
    },
    mount_reveal: () => undefined,
    // Startup auto-mount is a no-op in preview/tests (mounts are driven
    // explicitly by the UI flows that exercise them).
    mount_startup_sessions: () => [],

    // --- Standalone network drives (preview/tests). Never throws; sample data. ---
    list_network_mounts: () => toolState.networkMounts,
    save_network_mount: ({ id, input }) => {
      const nmInput = input as NetworkMountInput;
      const { password: _pw, ...rest } = nmInput;
      const hasPassword = typeof nmInput.password === "string" ? nmInput.password.length > 0 : undefined;
      if (id) {
        const i = toolState.networkMounts.findIndex((n) => n.id === id);
        if (i < 0) fail("not_found", `network mount ${id}`);
        const prev = toolState.networkMounts[i];
        toolState.networkMounts[i] = {
          ...prev,
          ...(rest as object),
          hasPassword: hasPassword === undefined ? prev.hasPassword : hasPassword,
          updatedAt: now(),
        } as NetworkMount;
        return toolState.networkMounts[i];
      }
      const nm: NetworkMount = {
        host: null, port: null, share: null, url: null, domain: null, vendor: null, username: null,
        remotePath: null, driveLetter: null, mountPath: null, cacheMode: null, cacheMaxSize: null,
        explicitTls: false, autoMount: false,
        ...(rest as object),
        id: uid("nm"),
        hasPassword: hasPassword ?? false,
        createdAt: now(),
        updatedAt: now(),
      } as NetworkMount;
      toolState.networkMounts.push(nm);
      return nm;
    },
    delete_network_mount: ({ id }) => {
      toolState.networkMounts = toolState.networkMounts.filter((n) => n.id !== id);
      // Drop any active mount row for this drive (keyed by sessionId = drive id).
      for (const [mid, m] of Object.entries(toolState.mounts)) {
        if (m.sessionId === id) {
          delete toolState.mounts[mid];
          mountSub?.onmessage({ ...m, state: "unmounted", pid: null });
        }
      }
      return undefined;
    },
    mount_network_drive: ({ id }) => {
      const nm = toolState.networkMounts.find((n) => n.id === id) ?? fail("not_found", "network mount");
      const mid = uid("mnt");
      const target = nm.driveLetter ? `${nm.driveLetter}:` : `/mnt/${nm.name.replace(/[^A-Za-z0-9_-]+/g, "-")}`;
      const status: MountStatus = { id: mid, sessionId: nm.id, sessionName: nm.name, state: "mounting", target, pid: 4321, startedAt: now(), error: null };
      toolState.mounts[mid] = status;
      mountSub?.onmessage(status);
      setTimeout(() => {
        const m = toolState.mounts[mid];
        if (m) {
          m.state = "mounted";
          mountSub?.onmessage(m);
        }
      }, 20);
      log("system", `Mounted network drive '${nm.name}' at ${target}`, null, "info");
      return status;
    },

    check_dangerous: ({ commands }) => dangerousReason(commands),
    multi_exec_run: ({ request, onEvent }) => {
      const ch = onEvent as Chan<ExecEvent>;
      const steps = request.steps.filter((s: { kind: string }) => s.kind === "command");
      const reason = dangerousReason(steps.map((s: { value: string }) => s.value));
      if (reason && !request.confirmDangerous) fail("validation", `confirmation required: ${reason}`);
      const runId = uid("run");
      for (const id of request.sessionIds as string[]) {
        const s = sessions().find((x) => x.id === id);
        const base = { runId, sessionId: id, sessionName: s?.name ?? id, host: s?.host ?? "", exitCode: null, message: null, durationMs: 0 };
        if (!s || s.protocol !== "ssh") {
          ch.onmessage({ ...base, status: "skipped", step: 0, output: null, message: "not an SSH session" });
          continue;
        }
        if (s.authMethod === "password" && !s.credentialId) {
          ch.onmessage({ ...base, status: "skipped", step: 0, output: null, message: "skipped: needs a password typed at connect time" });
          continue;
        }
        const output = steps.map((st: { value: string }) => `${s.name}$ ${st.value}\n(preview output)`).join("\n");
        ch.onmessage({ ...base, status: "ok", step: steps.length, exitCode: 0, output, durationMs: 40 + Math.floor(Math.random() * 400) });
        for (const st of steps) toolState.commands.unshift({ id: uid("c"), sessionId: id, sessionName: s.name, command: st.value, source: request.source ?? "multi_exec", exitStatus: 0, createdAt: now() });
      }
      log(request.source === "macro" ? "macro" : "multi_exec", `${request.label || "Commands"} on ${request.sessionIds.length} server(s)`, null, "info");
      return runId;
    },
    terminals_broadcast: ({ terminalIds }) => {
      void terminalIds;
      return [];
    },
    list_terminals: () => [],
    vnc_connect: ({ sessionId, onFrame }) => {
      const s = sessions().find((x) => x.id === sessionId) ?? fail("not_found", "session");
      const [w, h] = [1280, 720];
      setTimeout(() => (onFrame as Chan<ArrayBuffer>).onmessage(encodeFrame([{ kind: 0, x: 0, y: 0, w, h, rgba: demoDesktop(w, h) }])), 30);
      return { id: uid("vnc"), width: w, height: h, name: `${s.name} (preview)`, viaBastion: !!(s.options.jumpHost?.sessionId || s.options.jumpChain?.length) };
    },
    vnc_input: () => undefined,
    list_serial_ports: () => [{ name: "COM3", description: "USB Serial (CH340)" }],
    vnc_disconnect: () => undefined,
    rdp_view_connect: ({ sessionId, onFrame, onEvent, width, height }) => {
      toolState.rdpEvents = onEvent as Chan<unknown>;
      const s = sessions().find((x) => x.id === sessionId) ?? fail("not_found", "session");
      if (!s.username) fail("validation", `'${s.name}' has no user name: set one in the session to connect`);
      const fixed = /^(\d+)x(\d+)$/.exec(s.options.resolution ?? "");
      const [w, h] = fixed ? [Number(fixed[1]), Number(fixed[2])] : [Math.max(640, Number(width) || 1280), Math.max(480, Number(height) || 720)];
      setTimeout(() => (onFrame as Chan<ArrayBuffer>).onmessage(encodeFrame([{ kind: 0, x: 0, y: 0, w, h, rgba: demoDesktop(w, h) }])), 30);
      return { id: uid("rdpv"), width: w, height: h, viaBastion: !!(s.options.jumpHost?.sessionId || s.options.jumpChain?.length) };
    },
    rdp_view_input: ({ input }) => {
      toolState.rdpInputs.push(input as Record<string, unknown>);
    },
    rdp_view_disconnect: () => undefined,
    rdp_client_info: () => ({ kind: "mstsc", path: "C:\\Windows\\System32\\mstsc.exe", name: "Remote Desktop Connection (mstsc)" }),
    rdp_launch: ({ onEvent }) => {
      setTimeout(() => (onEvent as Chan<unknown>).onmessage({ state: "running", pid: 4812 }), 20);
      return { id: uid("rdp"), client: { kind: "mstsc", path: "mstsc.exe", name: "Remote Desktop Connection (mstsc)" }, tunnelPort: null, passwordSent: false };
    },
    rdp_stop: () => true,
    list_macros: () => toolState.macros,
    save_macro: ({ id, input }) => {
      if (!String(input.name ?? "").trim()) fail("validation", "macro name is required");
      if (id) {
        const m = toolState.macros.find((x) => x.id === id) ?? fail("not_found", `macro ${id}`);
        Object.assign(m, input, { updatedAt: now() });
        return m;
      }
      const m: Macro = { ...input, id: uid("m"), createdAt: now(), updatedAt: now() };
      toolState.macros.push(m);
      return m;
    },
    delete_macro: ({ id }) => void (toolState.macros = toolState.macros.filter((m) => m.id !== id)),
    log_macro_run: ({ name, targets }) => log("macro", `Macro '${name}' sent to ${targets} terminal(s)`, null, "info"),
    list_snippets: () => [...toolState.snippets].sort((a, b) => a.name.localeCompare(b.name)),
    create_snippet: ({ input }) => {
      const i = validateSnippetInput(input);
      const s: Snippet = { ...i, id: uid("sn"), createdAt: now(), updatedAt: now() };
      toolState.snippets.push(s);
      return s;
    },
    update_snippet: ({ id, input }) => {
      const i = validateSnippetInput(input);
      const s = toolState.snippets.find((x) => x.id === id) ?? fail("not_found", `snippet ${id}`);
      Object.assign(s, i, { updatedAt: now() });
      return s;
    },
    delete_snippet: ({ id }) => void (toolState.snippets = toolState.snippets.filter((s) => s.id !== id)),
    list_command_history: () => toolState.commands,
    clear_command_history: () => {
      const n = toolState.commands.length;
      toolState.commands = [];
      return n;
    },
    list_activity: ({ query }) => filterActivity(query ?? {}),
    clear_activity: () => {
      const n = toolState.activity.length;
      toolState.activity = [];
      return n;
    },
    export_activity: ({ query, format }) => {
      const rows = filterActivity(query ?? {});
      if (format === "json") return JSON.stringify(rows, null, 2);
      const esc = (v: string | null) => {
        const s = v ?? "";
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const header = "time,category,title,detail,status,session";
      const lines = rows.map((r) =>
        [r.createdAt, r.category, r.title, r.detail, r.status, r.sessionId].map((v) => esc(v as string | null)).join(","),
      );
      return [header, ...lines].join("\r\n") + "\r\n";
    },
  };
}

/** Demo content for `?demo` previews. */
export function seedDemoTools(sessions: Session[]) {
  const iso = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  const web = sessions.find((s) => s.name === "web-01");
  const db = sessions.find((s) => s.name === "db-01");
  toolState.keys = [
    { id: "k1", name: "deploy-2026", keyType: "ed25519", fingerprint: "SHA256:q8V1mHkC3n0vF6p5yQm9JpQ1bS1n3uY4pGz2cX8wQeA", publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJ6s1Q2y5c8VqTn0Wb3pXr7Lk9mN2fD4hG6jK8lM0nO1 deploy@nexterm", privateKeyPath: "C:\\Users\\admin\\AppData\\Roaming\\NexTerm\\keys\\deploy-2026", passphraseCredentialId: "c1", managed: true, encrypted: true, createdAt: iso(60 * 24 * 12), updatedAt: iso(600) },
    { id: "k2", name: "legacy-rsa", keyType: "rsa", fingerprint: "SHA256:7cH2wP0bTt4rLk1sYv9eQx3uZj6mNa5dFg8hJk2lQwE", publicKey: "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAACAQC7x… ops@legacy", privateKeyPath: "C:\\Users\\admin\\.ssh\\id_rsa", passphraseCredentialId: null, managed: false, encrypted: false, createdAt: iso(60 * 24 * 90), updatedAt: iso(60 * 24 * 90) },
  ];
  if (web && db) {
    toolState.tunnels = [
      { id: "t1", name: "Postgres prod", sessionId: db.id, kind: "local", bindAddress: "127.0.0.1", bindPort: 15432, targetHost: "127.0.0.1", targetPort: 5432, autoStart: false, createdAt: iso(4000), updatedAt: iso(4000) },
      { id: "t2", name: "SOCKS via web-01", sessionId: web.id, kind: "dynamic", bindAddress: "127.0.0.1", bindPort: 1080, targetHost: null, targetPort: null, autoStart: true, createdAt: iso(9000), updatedAt: iso(9000) },
      { id: "t3", name: "Expose local API", sessionId: web.id, kind: "remote", bindAddress: "127.0.0.1", bindPort: 9000, targetHost: "127.0.0.1", targetPort: 3000, autoStart: false, createdAt: iso(300), updatedAt: iso(300) },
    ];
    toolState.status = {
      t1: { id: "t1", state: "running", error: null, activeConnections: 2, totalConnections: 14, startedAt: iso(35), boundPort: 15432 },
      t2: { id: "t2", state: "running", error: null, activeConnections: 0, totalConnections: 3, startedAt: iso(80), boundPort: 1080 },
      t3: { id: "t3", state: "error", error: "remote port forwarding refused by server (AllowTcpForwarding no)", activeConnections: 0, totalConnections: 0, startedAt: null, boundPort: null },
    };
  }
  toolState.macros = [
    { id: "m1", name: "Nginx reload", description: "Test the config, then reload", shortcut: "Ctrl+Alt+N", protocols: ["ssh"], steps: [{ kind: "command", value: "sudo nginx -t" }, { kind: "delay", value: "500" }, { kind: "command", value: "sudo systemctl reload nginx" }, { kind: "command", value: "systemctl status nginx --no-pager | head -5" }], createdAt: iso(5000), updatedAt: iso(100) },
    { id: "m2", name: "Disk & memory check", description: null, shortcut: null, protocols: ["ssh", "local"], steps: [{ kind: "command", value: "df -h /" }, { kind: "command", value: "free -m" }], createdAt: iso(8000), updatedAt: iso(8000) },
    { id: "m3", name: "Apt upgrade (staging)", description: null, shortcut: "Ctrl+Alt+U", protocols: ["ssh"], steps: [{ kind: "command", value: "sudo apt-get update" }, { kind: "command", value: "sudo apt-get -y upgrade" }], createdAt: iso(9000), updatedAt: iso(9000) },
  ];
  toolState.snippets = [
    { id: "sn1", name: "Tail nginx errors", command: "sudo tail -f /var/log/nginx/error.log", description: "Follow the nginx error log live", folder: "Web", createdAt: iso(7000), updatedAt: iso(300) },
    { id: "sn2", name: "SSH to this host", command: "ssh {{user}}@{{host}} -p {{port}}", description: "Open a nested SSH session using the current connection", folder: "SSH", createdAt: iso(9000), updatedAt: iso(9000) },
    { id: "sn3", name: "Disk usage (top 20)", command: "du -ahx / 2>/dev/null | sort -rh | head -n 20", description: null, folder: "Diagnostics", createdAt: iso(12000), updatedAt: iso(12000) },
    { id: "sn4", name: "Docker: running containers", command: "docker ps --format 'table {{.Names}}\\t{{.Status}}\\t{{.Ports}}'", description: "Only expands NexTerm {{placeholders}}, not Go templates", folder: "Docker", createdAt: iso(15000), updatedAt: iso(15000) },
    { id: "sn5", name: "Who is logged in", command: "w", description: null, folder: null, createdAt: iso(20000), updatedAt: iso(20000) },
  ];
  toolState.activity = [
    { id: "a1", category: "tunnel", sessionId: null, title: "Tunnel 'Postgres prod' started", detail: "127.0.0.1:15432 → 127.0.0.1:5432", status: "ok", createdAt: iso(35) },
    { id: "a2", category: "multi_exec", sessionId: null, title: "uptime on 4 server(s)", detail: "3 ok, 0 failed, 1 skipped", status: "info", createdAt: iso(50) },
    { id: "a3", category: "tunnel", sessionId: null, title: "Tunnel 'Expose local API' failed", detail: "remote port forwarding refused by server", status: "error", createdAt: iso(300) },
    { id: "a4", category: "macro", sessionId: null, title: "Macro 'Nginx reload' sent to 2 terminal(s)", detail: null, status: "info", createdAt: iso(620) },
  ];
}

/** A synthetic desktop for VNC previews: wallpaper, a window and a taskbar. */
function demoDesktop(w: number, h: number): Uint8Array {
  const px = new Uint8Array(w * h * 4);
  const fill = (x0: number, y0: number, x1: number, y1: number, f: (x: number, y: number) => [number, number, number]) => {
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const o = (y * w + x) * 4;
        const [r, g, b] = f(x, y);
        px[o] = r;
        px[o + 1] = g;
        px[o + 2] = b;
        px[o + 3] = 255;
      }
  };
  fill(0, 0, w, h, (x, y) => [20 + (x * 30) / w, 40 + (y * 60) / h, 90 + (x * 70) / w]);
  fill(240, 110, 1040, 590, () => [243, 243, 243]);
  fill(240, 110, 1040, 142, () => [255, 255, 255]);
  fill(240, 142, 440, 590, () => [232, 236, 241]);
  for (let i = 0; i < 9; i++) fill(256, 160 + i * 34, 420, 178 + i * 34, () => (i === 2 ? [204, 224, 250] : [222, 226, 232]));
  for (let i = 0; i < 12; i++) fill(460, 160 + i * 34, 1020 - (i % 3) * 120, 174 + i * 34, () => [214, 218, 224]);
  fill(0, h - 48, w, h, () => [32, 32, 36]);
  for (let i = 0; i < 6; i++) fill(560 + i * 40, h - 38, 588 + i * 40, h - 10, () => (i === 0 ? [91, 156, 245] : [120, 124, 132]));
  return px;
}
