// Files dragged in from the operating system (Explorer, Finder, file managers).
//
// The webview only exposes dropped files as browser `File` objects, without
// their path on disk. They are therefore streamed to a private staging folder
// owned by the Rust backend (drop_stage_* commands), and the regular upload
// engine sends them from there. The staging folder is removed once the
// uploads finish, and wiped at every application start.

import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { errorMessage } from "@/lib/errors";
import { t } from "@/lib/i18n";
import { onTransferFinished, useTransfers } from "@/stores/transfers";

export type DroppedItem = { kind: "entry"; entry: FileSystemEntry } | { kind: "file"; file: File };

const CHUNK = 4 * 1024 * 1024;

export function hasOsFiles(dt: DataTransfer): boolean {
  return Array.from(dt.types ?? []).includes("Files");
}

/** Reads the dropped items. Must run inside the drop event handler. */
export function collectDropped(dt: DataTransfer): DroppedItem[] {
  const out: DroppedItem[] = [];
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind !== "file") continue;
    const entry = typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null;
    if (entry) out.push({ kind: "entry", entry });
    else {
      const file = item.getAsFile();
      if (file) out.push({ kind: "file", file });
    }
  }
  if (out.length === 0) for (const file of Array.from(dt.files ?? [])) out.push({ kind: "file", file });
  return out;
}

const fileOf = (entry: FileSystemFileEntry) => new Promise<File>((resolve, reject) => entry.file(resolve, reject));

async function children(dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = dir.createReader();
  const all: FileSystemEntry[] = [];
  // readEntries returns results in batches until an empty batch.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (batch.length === 0) return all;
    all.push(...batch);
  }
}

async function readChunk(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === "function") return new Uint8Array(await blob.arrayBuffer());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

async function writeFile(stage: string, rel: string, file: File) {
  if (file.size === 0) {
    await api.dropStageWrite(stage, rel, new Uint8Array(), true);
    return;
  }
  for (let offset = 0; offset < file.size; offset += CHUNK) {
    const bytes = await readChunk(file.slice(offset, offset + CHUNK));
    await api.dropStageWrite(stage, rel, bytes, offset === 0);
  }
}

async function writeEntry(stage: string, entry: FileSystemEntry, rel: string) {
  if (entry.isFile) {
    await writeFile(stage, rel, await fileOf(entry as FileSystemFileEntry));
  } else if (entry.isDirectory) {
    await api.dropStageMkdir(stage, rel);
    for (const child of await children(entry as FileSystemDirectoryEntry)) {
      await writeEntry(stage, child, `${rel}/${child.name}`);
    }
  }
}

/** Copies the dropped items into a new staging folder; returns their local paths. */
export async function stageDropped(items: DroppedItem[]): Promise<{ stage: string; paths: string[] }> {
  const stage = await api.dropStageBegin();
  try {
    for (const item of items) {
      if (item.kind === "entry") await writeEntry(stage, item.entry, item.entry.name);
      else await writeFile(stage, item.file.name, item.file);
    }
    return { stage, paths: await api.dropStageEntries(stage) };
  } catch (e) {
    api.dropStageRemove(stage).catch(() => {});
    throw e;
  }
}

/**
 * Uploads dropped items to `destDir`. `start` begins the transfers (with the
 * usual conflict handling) and returns their ids, or null if cancelled.
 */
export async function uploadDropped(
  items: DroppedItem[],
  destDir: string,
  start: (paths: string[], destDir: string) => Promise<string[] | null>,
): Promise<void> {
  const label = items.length === 1 ? itemName(items[0]) : t("transfer.itemsCount", { count: items.length });
  const toastId = toast.loading(t("transfer.preparing", { label }));
  let stage: string | null = null;
  try {
    const staged = await stageDropped(items);
    stage = staged.stage;
    toast.dismiss(toastId);
    const ids = await start(staged.paths, destDir);
    if (!ids || ids.length === 0) {
      api.dropStageRemove(stage).catch(() => {});
      return;
    }
    removeWhenDone(stage, ids);
  } catch (e) {
    toast.dismiss(toastId);
    toast.error(t("transfer.dropReadFailed"), {
      description: errorMessage(e),
    });
    if (stage) api.dropStageRemove(stage).catch(() => {});
  }
}

function itemName(item: DroppedItem) {
  return item.kind === "entry" ? item.entry.name : item.file.name;
}

const FINAL = new Set(["completed", "failed", "cancelled"]);

/** Deletes the staging folder once every upload is done, unless one failed (kept for Retry). */
function removeWhenDone(stage: string, ids: string[]) {
  const pending = new Set(ids);
  let failed = false;
  const settle = (id: string, status: string) => {
    if (!pending.has(id) || !FINAL.has(status)) return;
    pending.delete(id);
    if (status === "failed") failed = true;
    if (pending.size === 0) {
      off();
      if (!failed) api.dropStageRemove(stage).catch(() => {});
    }
  };
  const off = onTransferFinished((t) => settle(t.id, t.status));
  // A transfer may already have finished before the listener was registered.
  const items = useTransfers.getState().items;
  for (const id of ids) if (items[id]) settle(id, items[id].status);
}
