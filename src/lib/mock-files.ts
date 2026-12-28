// In-memory filesystems for the preview/test backend (never used in the app).

import type { DirListing, FileEntry, TransferInfo } from "@/types";

type Node = { dir: boolean; content?: string; size?: number; mode: number; mtime: number; children?: Map<string, Node> };

const T0 = Math.floor(new Date("2026-12-08T09:30:00Z").getTime() / 1000);

function dir(children: Record<string, Node>, mode = 0o755, mtime = T0): Node {
  return { dir: true, mode, mtime, children: new Map(Object.entries(children)) };
}
function file(content: string, mode = 0o644, mtime = T0, size?: number): Node {
  return { dir: false, content, size: size ?? content.length, mode, mtime };
}

const NGINX = `server {
    listen 443 ssl http2;
    server_name app.example.internal;

    ssl_certificate     /etc/ssl/certs/app.pem;
    ssl_certificate_key /etc/ssl/private/app.key;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
`;

function makeRemote(): Node {
  return dir({
    "": dir({}),
    etc: dir({
      nginx: dir({ "nginx.conf": file(NGINX), "sites-enabled": dir({ "app.conf": file(NGINX) }) }),
      hosts: file("127.0.0.1 localhost\n10.0.4.12 db-01\n"),
      "os-release": file('NAME="Debian GNU/Linux"\nVERSION_ID="12"\n'),
    }),
    home: dir({
      deploy: dir({
        ".bashrc": file("# ~/.bashrc\nexport PATH=$HOME/bin:$PATH\n", 0o644, T0 - 86400 * 40),
        ".ssh": dir({ authorized_keys: file("ssh-ed25519 AAAA… deploy@ci\n", 0o600) }, 0o700),
        app: dir({
          "docker-compose.yml": file("services:\n  web:\n    image: registry.local/app:2.4.1\n    ports:\n      - \"8080:8080\"\n", 0o644, T0 - 3600 * 5),
          ".env": file("APP_ENV=production\nLOG_LEVEL=info\n", 0o600, T0 - 86400),
          releases: dir({ "2.4.0": dir({}), "2.4.1": dir({}) }),
          "deploy.sh": file("#!/usr/bin/env bash\nset -euo pipefail\ndocker compose pull && docker compose up -d\n", 0o755, T0 - 7200),
        }),
        backups: dir({
          "db-2026-12-07.sql.gz": file("", 0o640, T0 - 86400 * 2, 184_320_512),
          "db-2026-12-08.sql.gz": file("", 0o640, T0 - 86400, 186_011_648),
        }),
        "README.md": file("# Production web node\n\nManaged by NexTerm.\n", 0o644, T0 - 86400 * 12),
      }),
    }),
    var: dir({ log: dir({ "syslog": file("Dec  8 09:30:01 web-01 CRON[2211]: (root) CMD (run-parts)\n", 0o640, T0, 2_489_211) }) }),
  });
}

function makeLocal(): Node {
  return dir({
    home: dir({
      user: dir({
        Desktop: dir({}),
        Documents: dir({ "runbook.md": file("# Runbook\n\n1. Check disk usage\n2. Rotate logs\n") }),
        Downloads: dir({ "app-2.4.2.tar.gz": file("", 0o644, T0 - 3600, 48_211_002) }),
        projects: dir({
          "infra": dir({ "nginx.conf": file(NGINX), "inventory.yml": file("all:\n  hosts:\n    web-01:\n    web-02:\n") }),
        }),
        ".gitconfig": file("[user]\n  name = Admin\n"),
      }),
    }),
  });
}

let remote = makeRemote();
let local = makeLocal();

export function resetMockFiles() {
  remote = makeRemote();
  local = makeLocal();
  transfers.clear();
}

function rootFor(sftpId: string | null) {
  return sftpId ? remote : local;
}

function split(path: string) {
  return path.split("/").filter(Boolean);
}

function lookup(root: Node, path: string): Node | null {
  let n: Node | undefined = root;
  for (const p of split(path)) {
    n = n?.children?.get(p);
    if (!n) return null;
  }
  return n ?? null;
}

function fail(kind: string, message: string): never {
  throw { kind, message, hostKey: null };
}

function join(dirPath: string, name: string) {
  return dirPath === "/" ? `/${name}` : `${dirPath.replace(/\/$/, "")}/${name}`;
}

function parentOf(path: string): string | null {
  const parts = split(path);
  if (parts.length === 0) return null;
  return parts.length === 1 ? "/" : `/${parts.slice(0, -1).join("/")}`;
}

function entry(name: string, path: string, n: Node): FileEntry {
  return {
    name,
    path,
    kind: n.dir ? "dir" : "file",
    targetIsDir: false,
    size: n.dir ? 0 : (n.size ?? 0),
    modified: n.mtime,
    permissions: n.mode,
    owner: "deploy",
    group: "deploy",
    hidden: name.startsWith("."),
    readonly: false,
  };
}

function list(root: Node, path: string): DirListing {
  const n = lookup(root, path);
  if (!n) fail("io", `No such file or directory: ${path}`);
  if (!n.dir) fail("io", `Not a directory: ${path}`);
  const norm = path === "/" ? "/" : `/${split(path).join("/")}`;
  return {
    path: norm,
    parent: parentOf(norm),
    entries: [...n.children!.entries()].filter(([k]) => k).map(([k, v]) => entry(k, join(norm, k), v)),
  };
}

function validName(name: string) {
  if (!name || name === "." || name === ".." || /[/\\\0]/.test(name)) fail("validation", "invalid file name");
}

function create(root: Node, dirPath: string, name: string, node: Node) {
  validName(name);
  const d = lookup(root, dirPath);
  if (!d?.dir) fail("io", "destination is not a directory");
  if (d.children!.has(name)) fail("conflict", `'${name}' already exists`);
  d.children!.set(name, node);
  return entry(name, join(dirPath, name), node);
}

function mkdirp(root: Node, path: string): Node {
  let cur = root;
  for (const seg of split(path)) {
    if (!cur.children!.has(seg)) cur.children!.set(seg, dir({}));
    cur = cur.children!.get(seg)!;
    if (!cur.dir) fail("io", "not a directory");
  }
  return cur;
}

const DROP_ROOT = "/tmp/nexterm-drop";
const stagePath = (stage: unknown) => `${DROP_ROOT}/${String(stage)}`;
function stageRel(rel: string) {
  const parts = rel.replace(/\\/g, "/").split("/");
  if (!rel || parts.some((p) => !p || p === "." || p === "..")) fail("validation", "invalid dropped path");
  return parts;
}

function remove(root: Node, path: string) {
  const parent = lookup(root, parentOf(path) ?? "/");
  parent?.children?.delete(split(path).pop() ?? "");
}

function clone(n: Node): Node {
  return n.dir
    ? { ...n, children: new Map([...n.children!].map(([k, v]) => [k, clone(v)])) }
    : { ...n };
}

const transfers = new Map<string, TransferInfo>();
type Channel = { onmessage: (t: TransferInfo) => void };
let subscriber: Channel | null = null;
let seq = 0;

function totalSize(n: Node): number {
  return n.dir ? [...n.children!.values()].reduce((a, c) => a + totalSize(c), 0) : (n.size ?? 0);
}

function runTransfer(t: TransferInfo, node: Node, destRoot: Node, destDir: string, name: string, policy: string) {
  const emit = () => subscriber?.onmessage({ ...t });
  const destDirNode = lookup(destRoot, destDir);
  let finalName = name;
  if (destDirNode?.children?.has(name)) {
    if (policy === "skip") {
      t.status = "completed";
      t.filesSkipped = 1;
      emit();
      return;
    }
    if (policy === "rename") {
      let i = 1;
      const dot = name.lastIndexOf(".");
      const mk = (k: number) => (dot > 0 ? `${name.slice(0, dot)} (${k})${name.slice(dot)}` : `${name} (${k})`);
      while (destDirNode.children.has(mk(i))) i++;
      finalName = mk(i);
    }
  }
  t.destination = join(destDir, finalName);
  t.status = "running";
  t.speed = 12_400_000;
  emit();
  const step = () => {
    if (t.status !== "running") return;
    t.transferredBytes = Math.min(t.totalBytes, t.transferredBytes + Math.max(1, t.totalBytes / 8));
    if (t.transferredBytes >= t.totalBytes) {
      destDirNode?.children?.set(finalName, clone(node));
      t.status = "completed";
      t.filesDone = t.filesTotal;
      t.speed = 0;
      t.finishedAt = new Date().toISOString();
      if (t.verify) t.verified = true;
    }
    emit();
    if (t.status === "running") setTimeout(step, 120);
  };
  setTimeout(step, 120);
}

type Handler = (args: Record<string, any>) => unknown;

export const fileHandlers: Record<string, Handler> = {
  fs_list: ({ path }) => list(local, path),
  fs_places: () => [
    { name: "Home", path: "/home/user" },
    { name: "Documents", path: "/home/user/Documents" },
    { name: "Downloads", path: "/home/user/Downloads" },
    { name: "/", path: "/" },
  ],
  fs_home: () => "/home/user",
  fs_mkdir: ({ dir: d, name }) => create(local, d, name, dir({})),
  fs_create_file: ({ dir: d, name }) => create(local, d, name, file("")),
  fs_rename: ({ path, newDir, newName }) => {
    const n = lookup(local, path) ?? fail("not_found", path);
    const e = create(local, newDir ?? parentOf(path) ?? "/", newName, n);
    remove(local, path);
    return e;
  },
  fs_delete: ({ paths }) => (paths as string[]).forEach((p) => remove(local, p)),
  fs_copy: ({ paths, destDir }) =>
    (paths as string[]).forEach((p) => create(local, destDir, split(p).pop()!, clone(lookup(local, p)!))),
  fs_chmod: ({ path, mode }) => {
    const n = lookup(local, path);
    if (n) n.mode = mode;
  },
  fs_stat: ({ path }) => entry(split(path).pop() ?? "/", path, lookup(local, path) ?? fail("not_found", path)),

  sftp_open: ({ sessionId }) => ({ id: `sftp-${sessionId}`, sessionId, title: "web-01", home: "/home/deploy", protocol: "sftp" }),
  sftp_close: () => undefined,
  sftp_attach_terminal: ({ terminalId }) => ({
    id: `sftp-term-${terminalId}`,
    sessionId: "",
    title: "web-01",
    home: "/home/deploy",
  }),
  drag_out_stage: ({ paths }) => {
    if (!(paths as string[]).length) throw { kind: "validation", message: "drag between 1 and 100 files", hostKey: null };
    return `drag-${++seq}`;
  },
  drag_out_start: () => {
    throw { kind: "validation", message: "dragging files out is available on Windows: use Download", hostKey: null };
  },
  drag_out_discard: () => undefined,
  drop_stage_begin: () => {
    const id = `stage-${++seq}`;
    mkdirp(local, stagePath(id));
    return id;
  },
  drop_stage_write: ({ body, headers }) => {
    const h = headers as Record<string, string>;
    const parts = stageRel(decodeURIComponent(h["x-path"]));
    const parent = mkdirp(local, `${stagePath(h["x-stage"])}/${parts.slice(0, -1).join("/")}`);
    const name = parts[parts.length - 1];
    const text = new TextDecoder().decode(body as Uint8Array);
    const prev = h["x-first"] === "1" ? "" : (parent.children!.get(name)?.content ?? "");
    parent.children!.set(name, file(prev + text));
  },
  drop_stage_mkdir: ({ stage, rel }) => {
    mkdirp(local, `${stagePath(stage)}/${stageRel(rel as string).join("/")}`);
  },
  drop_stage_entries: ({ stage }) =>
    [...(lookup(local, stagePath(stage))?.children?.keys() ?? [])].map((n) => `${stagePath(stage)}/${n}`),
  drop_stage_remove: ({ stage }) => remove(local, stagePath(stage)),
  sftp_list: ({ path }) => list(remote, path),
  sftp_stat: ({ path }) => entry(split(path).pop() ?? "/", path, lookup(remote, path) ?? fail("not_found", path)),
  sftp_mkdir: ({ dir: d, name }) => create(remote, d, name, dir({})),
  sftp_create_file: ({ dir: d, name }) => create(remote, d, name, file("")),
  sftp_rename: ({ path, newDir, newName }) => {
    const n = lookup(remote, path) ?? fail("not_found", path);
    const e = create(remote, newDir ?? parentOf(path) ?? "/", newName, n);
    remove(remote, path);
    return e;
  },
  sftp_delete: ({ paths }) => (paths as string[]).forEach((p) => remove(remote, p)),
  sftp_copy: ({ paths, destDir }) =>
    (paths as string[]).forEach((p) => create(remote, destDir, split(p).pop()!, clone(lookup(remote, p)!))),
  sftp_chmod: ({ path, mode }) => {
    const n = lookup(remote, path);
    if (n) n.mode = mode;
  },
  editor_open: ({ sftpId, path }) => {
    const n = lookup(rootFor(sftpId), path) ?? fail("not_found", path);
    if (n.dir) fail("validation", "cannot edit a directory");
    return { path, name: split(path).pop(), content: n.content ?? "", size: n.size ?? 0, modified: n.mtime, readonly: false };
  },
  editor_save: ({ sftpId, path, content, expected, force }) => {
    const n = lookup(rootFor(sftpId), path) ?? fail("not_found", path);
    if (!force && expected && (expected.size !== n.size || expected.modified !== n.mtime))
      fail("conflict", "the file was modified on the server since it was opened");
    n.content = content;
    n.size = content.length;
    n.mtime += 1;
    return entry(split(path).pop()!, path, n);
  },
  transfer_check_conflicts: ({ sftpId, direction, sources, destDir }) => {
    const destRoot = direction === "upload" ? rootFor(sftpId) : local;
    const d = lookup(destRoot, destDir);
    return (sources as string[]).map((s) => split(s).pop()!).filter((n) => d?.children?.has(n));
  },
  transfer_start: ({ request }) => {
    const { sftpId, direction, sources, destDir, conflict, verify } = request;
    const srcRoot = direction === "upload" ? local : remote;
    const destRoot = direction === "upload" ? remote : local;
    return (sources as string[]).map((src) => {
      const node = lookup(srcRoot, src) ?? fail("not_found", src);
      const name = split(src).pop()!;
      const id = `tr-${++seq}`;
      const t: TransferInfo = {
        id, sftpId, sessionId: "", direction, name, source: src, destination: join(destDir, name),
        totalBytes: Math.max(1, totalSize(node)), transferredBytes: 0, filesTotal: node.dir ? 3 : 1, filesDone: 0,
        filesSkipped: 0, currentFile: src, status: "queued", error: null, speed: 0,
        startedAt: new Date().toISOString(), finishedAt: null, verify: !!verify, verified: null,
      };
      transfers.set(id, t);
      runTransfer(t, node, destRoot, destDir, name, conflict);
      return id;
    });
  },
  sftp_sync_plan: ({ sftpId, direction, localDir, remoteDir }) => {
    const srcRoot = direction === "upload" ? local : rootFor(sftpId);
    const destRoot = direction === "upload" ? rootFor(sftpId) : local;
    const srcDir = lookup(srcRoot, direction === "upload" ? localDir : remoteDir);
    const dstDir = lookup(destRoot, direction === "upload" ? remoteDir : localDir);
    const items: Array<{ rel: string; action: string; size: number }> = [];
    let toCopy = 0, toUpdate = 0, extraneous = 0, unchanged = 0, bytes = 0;
    for (const [name, n] of srcDir?.children ?? new Map()) {
      if (n.dir) continue;
      const other = dstDir?.children?.get(name);
      if (!other) {
        items.push({ rel: name, action: "copy", size: n.size ?? 0 });
        toCopy++;
        bytes += n.size ?? 0;
      } else if ((other.size ?? 0) !== (n.size ?? 0)) {
        items.push({ rel: name, action: "update", size: n.size ?? 0 });
        toUpdate++;
        bytes += n.size ?? 0;
      } else {
        items.push({ rel: name, action: "skip", size: n.size ?? 0 });
        unchanged++;
      }
    }
    for (const [name, n] of dstDir?.children ?? new Map()) {
      if (!n.dir && !srcDir?.children?.has(name)) {
        items.push({ rel: name, action: "extraneous", size: n.size ?? 0 });
        extraneous++;
      }
    }
    items.sort((a, b) => a.rel.localeCompare(b.rel));
    return { toCopy, toUpdate, extraneous, unchanged, bytes, items };
  },
  sftp_sync_run: ({ sftpId, direction, localDir, remoteDir, deleteExtraneous }) => {
    const plan = (fileHandlers.sftp_sync_plan as Handler)({ sftpId, direction, localDir, remoteDir }) as {
      toCopy: number;
      toUpdate: number;
      items: Array<{ rel: string; action: string }>;
    };
    const srcRoot = direction === "upload" ? local : rootFor(sftpId);
    const destRoot = direction === "upload" ? rootFor(sftpId) : local;
    const srcBase = direction === "upload" ? localDir : remoteDir;
    const destBase = direction === "upload" ? remoteDir : localDir;
    const transferIds: string[] = [];
    let deleted = 0;
    for (const it of plan.items) {
      if (it.action === "copy" || it.action === "update") {
        const n = lookup(srcRoot, join(srcBase, it.rel));
        const destDirNode = mkdirp(destRoot, destBase);
        if (n) destDirNode.children!.set(it.rel, clone(n));
      } else if (it.action === "extraneous" && deleteExtraneous) {
        remove(destRoot, join(destBase, it.rel));
        deleted++;
      }
    }
    return { transferIds, deleted, toCopy: plan.toCopy, toUpdate: plan.toUpdate };
  },
  sftp_sync_plan_bidi: ({ sftpId, localDir, remoteDir }) => {
    const localD = lookup(local, localDir);
    const remoteD = lookup(rootFor(sftpId), remoteDir);
    const names = new Set<string>();
    for (const [name, n] of localD?.children ?? new Map()) if (!n.dir) names.add(name);
    for (const [name, n] of remoteD?.children ?? new Map()) if (!n.dir) names.add(name);
    const items: Array<{ rel: string; action: string; localSize: number | null; remoteSize: number | null }> = [];
    let push = 0, pull = 0, conflicts = 0, unchanged = 0, bytes = 0;
    for (const name of [...names].sort((a, b) => a.localeCompare(b))) {
      const l = localD?.children?.get(name);
      const r = remoteD?.children?.get(name);
      const ls = l ? (l.size ?? 0) : null;
      const rs = r ? (r.size ?? 0) : null;
      let action: string;
      if (l && !r) { action = "push"; push++; bytes += ls ?? 0; }
      else if (!l && r) { action = "pull"; pull++; bytes += rs ?? 0; }
      else if ((ls ?? 0) === (rs ?? 0)) { action = "skip"; unchanged++; }
      else { action = "conflict"; conflicts++; }
      items.push({ rel: name, action, localSize: ls, remoteSize: rs });
    }
    return { push, pull, conflicts, unchanged, bytes, items };
  },
  sftp_sync_run_bidi: ({ sftpId, localDir, remoteDir, resolutions }) => {
    const plan = (fileHandlers.sftp_sync_plan_bidi as Handler)({ sftpId, localDir, remoteDir }) as {
      items: Array<{ rel: string; action: string }>;
    };
    const res = (resolutions ?? {}) as Record<string, string>;
    let pushed = 0, pulled = 0, conflicts = 0, skipped = 0;
    for (const it of plan.items) {
      const act = it.action === "conflict" ? (res[it.rel] ?? "skip") : it.action;
      if (act === "push" || act === "local") pushed++;
      else if (act === "pull" || act === "remote") pulled++;
      else if (act === "both") { pushed++; pulled++; }
      else if (it.action === "conflict") { conflicts++; }
      else skipped++;
    }
    return { transferIds: [], pushed, pulled, conflicts, skipped };
  },
  transfers_subscribe: ({ onEvent }) => {
    subscriber = onEvent as Channel;
    return [...transfers.values()];
  },
  transfer_pause: ({ id }) => {
    const t = transfers.get(id);
    if (t) {
      t.status = "paused";
      subscriber?.onmessage({ ...t });
    }
  },
  transfer_resume: ({ id }) => {
    const t = transfers.get(id);
    if (t) {
      t.status = "running";
      subscriber?.onmessage({ ...t });
    }
  },
  transfer_cancel: ({ id }) => {
    const t = transfers.get(id);
    if (t) {
      t.status = "cancelled";
      subscriber?.onmessage({ ...t });
    }
  },
  transfer_retry: () => undefined,
  transfers_clear_finished: () => {
    for (const [id, t] of transfers) if (["completed", "failed", "cancelled"].includes(t.status)) transfers.delete(id);
  },
  list_transfer_history: () => [],
  clear_transfer_history: () => 0,
};

/** Seeds a few transfers in various states (UI previews only). */
export function seedPreviewTransfers(sftpId: string) {
  const base = { sftpId, sessionId: "", filesSkipped: 0, currentFile: null, error: null, finishedAt: null, startedAt: new Date().toISOString(), verify: false, verified: null };
  const items: TransferInfo[] = [
    { ...base, id: "p1", direction: "download", name: "db-2026-12-08.sql.gz", source: "/home/deploy/backups/db-2026-12-08.sql.gz", destination: "/home/user/Downloads/db-2026-12-08.sql.gz", totalBytes: 186_011_648, transferredBytes: 121_634_816, filesTotal: 1, filesDone: 0, status: "running", speed: 23_800_000 },
    { ...base, id: "p2", direction: "upload", name: "infra", source: "/home/user/projects/infra", destination: "/home/deploy/infra", totalBytes: 4_210_000, transferredBytes: 4_210_000, filesTotal: 14, filesDone: 14, status: "completed", speed: 0 },
    { ...base, id: "p3", direction: "upload", name: "app-2.4.2.tar.gz", source: "/home/user/Downloads/app-2.4.2.tar.gz", destination: "/home/deploy/app-2.4.2.tar.gz", totalBytes: 48_211_002, transferredBytes: 9_402_112, filesTotal: 1, filesDone: 0, status: "paused", speed: 0 },
  ];
  for (const t of items) {
    transfers.set(t.id, t);
    subscriber?.onmessage({ ...t });
  }
}
