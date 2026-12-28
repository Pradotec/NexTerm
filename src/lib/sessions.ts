import type { Environment, Folder, Protocol, Session, SessionInput } from "@/types";

export const PROTOCOLS: { value: Protocol; label: string; defaultPort: number | null; available: boolean }[] = [
  { value: "ssh", label: "SSH", defaultPort: 22, available: true },
  { value: "local", label: "Local Terminal", defaultPort: null, available: true },
  { value: "sftp", label: "SFTP", defaultPort: 22, available: true },
  { value: "ftp", label: "FTP / FTPS", defaultPort: 21, available: true },
  { value: "s3", label: "S3 (object storage)", defaultPort: null, available: true },
  { value: "rdp", label: "RDP", defaultPort: 3389, available: true },
  { value: "vnc", label: "VNC", defaultPort: 5900, available: true },
  { value: "telnet", label: "Telnet", defaultPort: 23, available: true },
  { value: "rlogin", label: "Rlogin", defaultPort: 513, available: true },
  { value: "serial", label: "Serial", defaultPort: null, available: true },
];

export const ENVIRONMENTS: { value: Environment; label: string; color: string }[] = [
  { value: "production", label: "Production", color: "#E45C68" },
  { value: "staging", label: "Staging", color: "#E5AD4E" },
  { value: "development", label: "Development", color: "#5B9CF5" },
  { value: "test", label: "Test", color: "#A57CF0" },
  { value: "local", label: "Local", color: "#36B879" },
  { value: "other", label: "Other", color: "#657181" },
];

export const envMeta = (e: Environment) => ENVIRONMENTS.find((x) => x.value === e) ?? ENVIRONMENTS[5];
export const protocolLabel = (p: Protocol) => PROTOCOLS.find((x) => x.value === p)?.label ?? p;
export const defaultPort = (p: Protocol) => PROTOCOLS.find((x) => x.value === p)?.defaultPort ?? null;

export function emptySessionInput(overrides: Partial<SessionInput> = {}): SessionInput {
  return {
    name: "",
    protocol: "ssh",
    host: "",
    port: null,
    username: "",
    authMethod: "password",
    credentialId: null,
    sshKeyId: null,
    privateKeyPath: null,
    folderId: null,
    environment: "other",
    favorite: false,
    color: null,
    icon: null,
    description: null,
    options: { env: [], shellArgs: [] },
    tags: [],
    ...overrides,
  };
}

export function sessionToInput(s: Session): SessionInput {
  const { id: _i, sortOrder: _o, lastConnectedAt: _l, createdAt: _c, updatedAt: _u, ...rest } = s;
  return rest;
}

/** `user@host:port` or a short description for non-network sessions. */
export function sessionAddress(s: Pick<Session, "protocol" | "host" | "port" | "username" | "options">): string {
  if (s.protocol === "local") return s.options.shell ? `Local · ${s.options.shell}` : "Local terminal";
  if (s.protocol === "serial") return s.options.serialPort ?? "Serial";
  if (s.protocol === "s3") {
    const where = s.options.endpoint?.replace(/^https?:\/\//, "") || "AWS S3";
    return s.options.bucket ? `${where} / ${s.options.bucket}` : where;
  }
  const port = s.port && s.port !== defaultPort(s.protocol) ? `:${s.port}` : "";
  return `${s.username ? `${s.username}@` : ""}${s.host}${port}`;
}

/**
 * Search syntax: free text matches name/host/user/tags/description/notes;
 * `tag:x`, `env:prod`, `proto:ssh`, `is:fav` narrow results.
 */
export function matchesQuery(s: Session, query: string, folderPath = ""): boolean {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return terms.every((t) => {
    const [k, ...rest] = t.split(":");
    const v = rest.join(":");
    if (v) {
      switch (k) {
        case "tag":
          return s.tags.some((x) => x.toLowerCase().includes(v));
        case "env":
          return s.environment.startsWith(v);
        case "proto":
        case "protocol":
          return s.protocol.startsWith(v);
        case "is":
          return v.startsWith("fav") ? s.favorite : true;
        case "host":
          return s.host.toLowerCase().includes(v);
        case "user":
          return (s.username ?? "").toLowerCase().includes(v);
      }
    }
    const hay = [s.name, s.host, s.username ?? "", s.description ?? "", s.options.notes ?? "", folderPath, ...s.tags]
      .join(" ")
      .toLowerCase();
    return hay.includes(t);
  });
}

export type SortKey = "manual" | "name" | "recent" | "host";

export function sortSessions(list: Session[], key: SortKey): Session[] {
  const out = [...list];
  switch (key) {
    case "name":
      return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    case "host":
      return out.sort((a, b) => a.host.localeCompare(b.host, undefined, { numeric: true }));
    case "recent":
      return out.sort((a, b) => (b.lastConnectedAt ?? "").localeCompare(a.lastConnectedAt ?? ""));
    default:
      return out.sort((a, b) => a.sortOrder - b.sortOrder);
  }
}

export interface FolderNode {
  folder: Folder;
  children: FolderNode[];
  sessions: Session[];
  /** Number of sessions in this folder and all sub-folders. */
  total: number;
}

export interface SessionTree {
  roots: FolderNode[];
  rootSessions: Session[];
}

export function folderPath(folders: Folder[], id: string | null): string {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const parts: string[] = [];
  let cur = id ? byId.get(id) : undefined;
  let guard = 0;
  while (cur && guard++ < 64) {
    parts.unshift(cur.name);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return parts.join(" / ");
}

/** Builds the folder tree. When `prune` is set, folders without matching sessions are dropped. */
export function buildTree(folders: Folder[], sessions: Session[], prune = false): SessionTree {
  const nodes = new Map<string, FolderNode>();
  for (const f of folders) nodes.set(f.id, { folder: f, children: [], sessions: [], total: 0 });
  const roots: FolderNode[] = [];
  for (const f of folders) {
    const node = nodes.get(f.id)!;
    const parent = f.parentId ? nodes.get(f.parentId) : undefined;
    (parent ? parent.children : roots).push(node);
  }
  const rootSessions: Session[] = [];
  for (const s of sessions) {
    const n = s.folderId ? nodes.get(s.folderId) : undefined;
    (n ? n.sessions : rootSessions).push(s);
  }
  const total = (n: FolderNode): number => (n.total = n.sessions.length + n.children.reduce((a, c) => a + total(c), 0));
  roots.forEach(total);
  const sortNodes = (list: FolderNode[]) => {
    list.sort((a, b) => a.folder.sortOrder - b.folder.sortOrder || a.folder.name.localeCompare(b.folder.name));
    list.forEach((n) => sortNodes(n.children));
  };
  sortNodes(roots);
  if (prune) {
    const pruneList = (list: FolderNode[]): FolderNode[] =>
      list.filter((n) => {
        n.children = pruneList(n.children);
        return n.total > 0;
      });
    return { roots: pruneList(roots), rootSessions };
  }
  return { roots, rootSessions };
}
