// Filesystem adapters: the same pane component drives the local disk and an
// SFTP connection.

import { api } from "@/lib/ipc";
import type { DirListing, FileEntry } from "@/types";

export interface FsAdapter {
  kind: "local" | "remote";
  /** SFTP connection id (remote only). */
  sftpId: string | null;
  separator: string;
  list(path: string): Promise<DirListing>;
  mkdir(dir: string, name: string): Promise<FileEntry>;
  createFile(dir: string, name: string): Promise<FileEntry>;
  rename(path: string, newName: string, newDir?: string | null): Promise<FileEntry>;
  remove(paths: string[]): Promise<number>;
  copy(paths: string[], destDir: string): Promise<number>;
  chmod(path: string, mode: number, recursive: boolean): Promise<void>;
  join(dir: string, name: string): string;
  /** Splits a path into breadcrumb segments [label, path]. */
  crumbs(path: string): [string, string][];
}

function localSep(path: string) {
  return /^[A-Za-z]:\\/.test(path) || path.startsWith("\\\\") ? "\\" : "/";
}

export const localFs: FsAdapter = {
  kind: "local",
  sftpId: null,
  separator: "/",
  list: (p) => api.fsList(p),
  mkdir: (d, n) => api.fsMkdir(d, n),
  createFile: (d, n) => api.fsCreateFile(d, n),
  rename: (p, n, d) => api.fsRename(p, n, d ?? null),
  remove: (ps) => api.fsDelete(ps),
  copy: (ps, d) => api.fsCopy(ps, d),
  chmod: (p, m) => api.fsChmod(p, m),
  join(dir, name) {
    const sep = localSep(dir);
    return dir.endsWith(sep) ? dir + name : dir + sep + name;
  },
  crumbs: (path) => crumbs(path, localSep(path)),
};

export function remoteFs(sftpId: string): FsAdapter {
  return {
    kind: "remote",
    sftpId,
    separator: "/",
    list: (p) => api.sftpList(sftpId, p),
    mkdir: (d, n) => api.sftpMkdir(sftpId, d, n),
    createFile: (d, n) => api.sftpCreateFile(sftpId, d, n),
    rename: (p, n, d) => api.sftpRename(sftpId, p, n, d ?? null),
    remove: (ps) => api.sftpDelete(sftpId, ps),
    copy: (ps, d) => api.sftpCopy(sftpId, ps, d),
    chmod: (p, m, r) => api.sftpChmod(sftpId, p, m, r),
    join: (dir, name) => (dir.endsWith("/") ? dir + name : `${dir}/${name}`),
    crumbs: (path) => crumbs(path, "/"),
  };
}

export function crumbs(path: string, sep: string): [string, string][] {
  if (sep === "\\") {
    const parts = path.split("\\").filter(Boolean);
    const out: [string, string][] = [];
    let acc = "";
    parts.forEach((p, i) => {
      acc = i === 0 ? `${p}\\` : acc.endsWith("\\") ? acc + p : `${acc}\\${p}`;
      out.push([p, acc]);
    });
    return out;
  }
  const parts = path.split("/").filter(Boolean);
  const out: [string, string][] = [["/", "/"]];
  let acc = "";
  for (const p of parts) {
    acc += `/${p}`;
    out.push([p, acc]);
  }
  return out;
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

/** "rwxr-xr-x" from mode bits. */
export function modeString(mode: number | null, kind: string): string {
  if (mode == null) return "—";
  const t = kind === "dir" ? "d" : kind === "symlink" ? "l" : "-";
  const bits = ["r", "w", "x"];
  let s = t;
  for (let i = 8; i >= 0; i--) s += mode & (1 << i) ? bits[(8 - i) % 3] : "-";
  return s;
}

export function isDirLike(e: FileEntry) {
  return e.kind === "dir" || (e.kind === "symlink" && e.targetIsDir);
}

export type SortKey = "name" | "size" | "modified" | "permissions";

export function sortEntries(entries: FileEntry[], key: SortKey, asc: boolean): FileEntry[] {
  const dir = asc ? 1 : -1;
  return [...entries].sort((a, b) => {
    const da = isDirLike(a) ? 0 : 1;
    const db = isDirLike(b) ? 0 : 1;
    if (da !== db) return da - db;
    let c = 0;
    if (key === "size") c = a.size - b.size;
    else if (key === "modified") c = (a.modified ?? 0) - (b.modified ?? 0);
    else if (key === "permissions") c = (a.permissions ?? 0) - (b.permissions ?? 0);
    if (c === 0) c = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    return c * dir;
  });
}

/** Language id for Monaco from a file name. */
export function languageFor(name: string): string {
  const lower = name.toLowerCase();
  if (lower === "dockerfile" || lower.startsWith("dockerfile.") || lower.endsWith(".dockerfile")) return "dockerfile";
  if (lower.endsWith("nginx.conf") || lower.includes("/nginx/") || /\.nginx$/.test(lower)) return "nginx";
  if (lower === ".htaccess" || lower === "httpd.conf" || lower === "apache2.conf") return "apache";
  if (lower === "makefile") return "makefile";
  const ext = lower.includes(".") ? lower.slice(lower.lastIndexOf(".") + 1) : "";
  const map: Record<string, string> = {
    json: "json", jsonc: "json", yaml: "yaml", yml: "yaml", xml: "xml", svg: "xml", xsd: "xml", plist: "xml",
    php: "php", js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript", ts: "typescript",
    tsx: "typescript", py: "python", sh: "shell", bash: "shell", zsh: "shell", ksh: "shell", sql: "sql",
    ini: "ini", cfg: "ini", conf: "ini", env: "ini", toml: "ini", properties: "ini", service: "ini",
    md: "markdown", markdown: "markdown", html: "html", htm: "html", css: "css", scss: "scss", less: "less",
    go: "go", rs: "rust", java: "java", c: "c", h: "c", cpp: "cpp", hpp: "cpp", cs: "csharp", rb: "ruby",
    lua: "lua", ps1: "powershell", psm1: "powershell", bat: "bat", cmd: "bat", dockerfile: "dockerfile",
    vhost: "apache",
  };
  return map[ext] ?? "plaintext";
}
