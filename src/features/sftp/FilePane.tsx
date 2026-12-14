import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpFromLine,
  ArrowDownToLine,
  Copy,
  Eye,
  EyeOff,
  File,
  FilePlus,
  FileSymlink,
  Folder,
  FolderPlus,
  Home,
  Info,
  Lock,
  Pencil,
  RefreshCw,
  Scissors,
  ClipboardPaste,
  ShieldCheck,
  SquarePen,
  Trash2,
  Search,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ContextMenu, type MenuEntry } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/misc";
import { confirmDialog, promptText } from "@/components/ui/prompt";
import { writeClipboard as copyText } from "@/lib/clipboard";
import { errorMessage } from "@/lib/errors";
import { useT, type MessageKey } from "@/lib/i18n";
import type { FileEntry } from "@/types";
import { collectDropped, hasOsFiles, type DroppedItem } from "./osDrop";
import { formatBytes, isDirLike, modeString, sortEntries, type FsAdapter, type SortKey } from "./fs";

export const DRAG_MIME = "application/x-nexterm-files";

export interface DragPayload {
  side: "local" | "remote";
  sftpId: string | null;
  paths: string[];
}

/** Clipboard shared by panes of the same filesystem (cut/copy + paste). */
const fileClipboard: { mode: "copy" | "cut"; side: string; sftpId: string | null; paths: string[] } = {
  mode: "copy",
  side: "",
  sftpId: null,
  paths: [],
};

export interface FilePaneHandle {
  path: string;
  refresh: () => void;
}

export function FilePane({
  fs,
  label,
  initialPath,
  places,
  transferLabel,
  onTransfer,
  onDropFromOther,
  onDropOsFiles,
  onDragOut,
  compact = false,
  onOpenFile,
  onProperties,
  onPermissions,
  onPathChange,
  goTo,
  refreshSignal,
  className,
}: {
  fs: FsAdapter;
  label: string;
  initialPath: string;
  places?: { name: string; path: string }[];
  /** "Upload" / "Download" — action sending the selection to the other pane. */
  transferLabel?: string;
  onTransfer?: (entries: FileEntry[]) => void;
  onDropFromOther?: (payload: DragPayload, destDir: string) => void;
  /** Files or folders dragged in from the operating system (Explorer, Finder…). */
  onDropOsFiles?: (items: DroppedItem[], destDir: string) => void;
  /** When set, dragging rows starts a native drag of the files out of NexTerm instead of an in-app drag. */
  onDragOut?: (entries: FileEntry[]) => void;
  /** Narrow layout: hides the modified and permissions columns. */
  compact?: boolean;
  onOpenFile?: (entry: FileEntry) => void;
  onProperties?: (entry: FileEntry) => void;
  onPermissions?: (entry: FileEntry) => void;
  onPathChange?: (path: string) => void;
  /** Moves the pane to this folder whenever `seq` changes (e.g. following a terminal's `cd`). */
  goTo?: { path: string; seq: number } | null;
  refreshSignal?: number;
  className?: string;
}) {
  const t = useT();
  const [path, setPath] = useState(initialPath);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [parent, setParent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({ key: "name", asc: true });
  const [back, setBack] = useState<string[]>([]);
  const [forward, setForward] = useState<string[]>([]);
  const [editingPath, setEditingPath] = useState(false);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const cols = compact ? "grid-cols-[minmax(0,1fr)_72px]" : "grid-cols-[minmax(0,1fr)_80px_136px_92px]";
  const loadSeq = useRef(0);

  const load = useCallback(
    async (target: string, opts: { keepSelection?: boolean } = {}) => {
      const seq = ++loadSeq.current;
      setLoading(true);
      try {
        const listing = await fs.list(target);
        if (seq !== loadSeq.current) return false;
        setEntries(listing.entries);
        setParent(listing.parent);
        setPath(listing.path);
        setError(null);
        if (!opts.keepSelection) setSelected(new Set());
        onPathChange?.(listing.path);
        return true;
      } catch (e) {
        if (seq === loadSeq.current) setError(errorMessage(e));
        return false;
      } finally {
        if (seq === loadSeq.current) setLoading(false);
      }
    },
    [fs, onPathChange],
  );

  useEffect(() => {
    load(initialPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fs]);

  useEffect(() => {
    if (goTo && goTo.path !== path) navigate(goTo.path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goTo?.seq]);

  useEffect(() => {
    if (refreshSignal) load(path, { keepSelection: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSignal]);

  const navigate = async (target: string) => {
    if (target === path) return;
    const prev = path;
    if (await load(target)) {
      setBack((b) => [...b.slice(-49), prev]);
      setForward([]);
      setFilter("");
    }
  };
  const goBack = async () => {
    const target = back[back.length - 1];
    if (target && (await load(target))) {
      setBack((b) => b.slice(0, -1));
      setForward((f) => [path, ...f]);
    }
  };
  const goForward = async () => {
    const target = forward[0];
    if (target && (await load(target))) {
      setForward((f) => f.slice(1));
      setBack((b) => [...b, path]);
    }
  };
  const refresh = () => load(path, { keepSelection: true });

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return sortEntries(
      entries.filter((e) => (showHidden || !e.hidden) && (!q || e.name.toLowerCase().includes(q))),
      sort.key,
      sort.asc,
    );
  }, [entries, showHidden, filter, sort]);

  const selectedEntries = useMemo(() => visible.filter((e) => selected.has(e.path)), [visible, selected]);

  const rowVirtualizer = useVirtualizer({
    count: visible.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 26,
    overscan: 12,
    initialRect: { width: 800, height: 600 },
  });

  const open = (e: FileEntry) => {
    if (isDirLike(e)) navigate(e.path);
    else onOpenFile?.(e);
  };

  const clickRow = (e: React.MouseEvent, entry: FileEntry, index: number) => {
    if (e.shiftKey && anchor) {
      const a = visible.findIndex((x) => x.path === anchor);
      const [from, to] = a < index ? [a, index] : [index, a];
      setSelected(new Set(visible.slice(from, to + 1).map((x) => x.path)));
    } else if (e.ctrlKey || e.metaKey) {
      setSelected((s) => {
        const n = new Set(s);
        if (n.has(entry.path)) n.delete(entry.path);
        else n.add(entry.path);
        return n;
      });
      setAnchor(entry.path);
    } else {
      setSelected(new Set([entry.path]));
      setAnchor(entry.path);
    }
  };

  const run = async (failKey: MessageKey, fn: () => Promise<unknown>) => {
    try {
      await fn();
      await refresh();
    } catch (e) {
      toast.error(t(failKey), { description: errorMessage(e) });
    }
  };

  const newFolder = async () => {
    const name = await promptText({ title: t("files.newFolder"), label: t("files.folderName"), confirmLabel: t("files.create") });
    if (name) run("files.opCreateFolder", () => fs.mkdir(path, name));
  };
  const newFile = async () => {
    const name = await promptText({ title: t("files.newFile"), label: t("files.fileName"), confirmLabel: t("files.create") });
    if (name) run("files.opCreateFile", () => fs.createFile(path, name));
  };
  const rename = async (entry: FileEntry) => {
    const name = await promptText({
      title: t("files.renameTitle", { name: entry.name }),
      label: t("files.newName"),
      initial: entry.name,
      selectStem: !isDirLike(entry),
      confirmLabel: t("files.rename"),
    });
    if (name && name !== entry.name) run("files.opRename", () => fs.rename(entry.path, name));
  };
  const remove = async (list: FileEntry[]) => {
    if (list.length === 0) return;
    const dirs = list.filter(isDirLike).length;
    const ok = await confirmDialog({
      title: list.length === 1 ? t("files.deleteOne", { name: list[0].name }) : t("files.deleteMany", { count: list.length }),
      message:
        (dirs ? t("files.deleteFoldersNote") : "") +
        (fs.kind === "remote" ? t("files.deleteRemoteNote") : t("files.deleteLocalNote")),
      confirmLabel: t("files.delete"),
      danger: true,
    });
    if (ok) run("files.opDelete", () => fs.remove(list.map((e) => e.path)));
  };
  const clip = (mode: "copy" | "cut", list: FileEntry[]) => {
    Object.assign(fileClipboard, { mode, side: fs.kind, sftpId: fs.sftpId, paths: list.map((e) => e.path) });
    toast.message(t(mode === "cut" ? "files.clipCut" : "files.clipCopied", { count: list.length }));
  };
  const canPaste = fileClipboard.paths.length > 0 && fileClipboard.side === fs.kind && fileClipboard.sftpId === fs.sftpId;
  const paste = (destDir: string) => {
    if (!canPaste) return;
    const paths = [...fileClipboard.paths];
    if (fileClipboard.mode === "cut") {
      fileClipboard.paths = [];
      run("files.opMove", async () => {
        for (const p of paths) {
          const name = p.split(/[\\/]/).filter(Boolean).pop() ?? "";
          await fs.rename(p, name, destDir);
        }
      });
    } else {
      run("files.opCopy", () => fs.copy(paths, destDir));
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    const first = selectedEntries[0];
    if (e.key === "Enter" && first) open(first);
    else if (e.key === "Backspace" && parent) navigate(parent);
    else if (e.key === "Delete") remove(selectedEntries);
    else if (e.key === "F2" && first) rename(first);
    else if (e.key === "F5") refresh();
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") setSelected(new Set(visible.map((x) => x.path)));
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && selectedEntries.length) clip("copy", selectedEntries);
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "x" && selectedEntries.length) clip("cut", selectedEntries);
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") paste(path);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const idx = visible.findIndex((x) => x.path === anchor);
      const next = Math.max(0, Math.min(visible.length - 1, idx + (e.key === "ArrowDown" ? 1 : -1)));
      const n = visible[next];
      if (n) {
        setSelected(new Set([n.path]));
        setAnchor(n.path);
        rowVirtualizer.scrollToIndex(next);
      }
    } else return;
    e.preventDefault();
  };

  // ---- drag and drop ----
  const onDragStart = (e: React.DragEvent, entry: FileEntry) => {
    const list = selected.has(entry.path) ? selectedEntries : [entry];
    if (!selected.has(entry.path)) setSelected(new Set([entry.path]));
    if (onDragOut) {
      // The mouse button is still down: the native drag takes over from here.
      e.preventDefault();
      onDragOut(list);
      return;
    }
    const payload: DragPayload = { side: fs.kind, sftpId: fs.sftpId, paths: list.map((x) => x.path) };
    e.dataTransfer.setData(DRAG_MIME, JSON.stringify(payload));
    e.dataTransfer.effectAllowed = "copyMove";
  };
  const handleDrop = (e: React.DragEvent, destDir: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDropTarget(null);
    const raw = e.dataTransfer.getData(DRAG_MIME);
    if (!raw) {
      // Must be read synchronously: the browser empties the DataTransfer after the event.
      if (onDropOsFiles && hasOsFiles(e.dataTransfer)) {
        const items = collectDropped(e.dataTransfer);
        if (items.length) onDropOsFiles(items, destDir);
      }
      return;
    }
    const payload = JSON.parse(raw) as DragPayload;
    if (payload.side === fs.kind && payload.sftpId === fs.sftpId) {
      // Same filesystem: move into the folder (never onto itself).
      const paths = payload.paths.filter((p) => p !== destDir);
      if (paths.length === 0 || destDir === path) return;
      run("files.opMove", async () => {
        for (const p of paths) {
          const name = p.split(/[\\/]/).filter(Boolean).pop() ?? "";
          await fs.rename(p, name, destDir);
        }
      });
    } else {
      onDropFromOther?.(payload, destDir);
    }
  };
  const allowDrop = (e: React.DragEvent, target: string) => {
    if (!e.dataTransfer.types.includes(DRAG_MIME) && !(onDropOsFiles && hasOsFiles(e.dataTransfer))) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (dropTarget !== target) setDropTarget(target);
  };

  const first = selectedEntries[0];
  const menu: MenuEntry[] = first
    ? [
        { label: isDirLike(first) ? t("files.open") : t("files.edit"), icon: isDirLike(first) ? <Folder /> : <SquarePen />, shortcut: "Enter", onSelect: () => open(first), disabled: selectedEntries.length > 1 },
        ...(onTransfer && transferLabel
          ? [{ label: t("files.transferN", { label: transferLabel, count: selectedEntries.length }), icon: fs.kind === "local" ? <ArrowUpFromLine /> : <ArrowDownToLine />, onSelect: () => onTransfer(selectedEntries) }]
          : []),
        { separator: true },
        { label: t("files.rename"), icon: <Pencil />, shortcut: "F2", onSelect: () => rename(first), disabled: selectedEntries.length > 1 },
        { label: t("files.copy"), icon: <Copy />, shortcut: "Ctrl+C", onSelect: () => clip("copy", selectedEntries) },
        { label: t("files.cut"), icon: <Scissors />, shortcut: "Ctrl+X", onSelect: () => clip("cut", selectedEntries) },
        { label: t("files.pasteInto"), icon: <ClipboardPaste />, disabled: !canPaste || !isDirLike(first), onSelect: () => paste(first.path) },
        { label: t("files.copyPath"), icon: <Copy />, onSelect: () => copyText(selectedEntries.map((x) => x.path).join("\n")) },
        { separator: true },
        ...(onPermissions ? [{ label: t("files.permissions"), icon: <ShieldCheck />, onSelect: () => onPermissions(first), disabled: selectedEntries.length > 1 }] : []),
        ...(onProperties ? [{ label: t("files.properties"), icon: <Info />, onSelect: () => onProperties(first), disabled: selectedEntries.length > 1 }] : []),
        { separator: true },
        { label: t("files.delete"), icon: <Trash2 />, shortcut: "Delete", danger: true, onSelect: () => remove(selectedEntries) },
      ]
    : [
        { label: t("files.newFolder"), icon: <FolderPlus />, onSelect: newFolder },
        { label: t("files.newFile"), icon: <FilePlus />, onSelect: newFile },
        { label: t("files.paste"), icon: <ClipboardPaste />, shortcut: "Ctrl+V", disabled: !canPaste, onSelect: () => paste(path) },
        { separator: true },
        { label: t("files.refresh"), icon: <RefreshCw />, shortcut: "F5", onSelect: refresh },
        { label: showHidden ? t("files.hideHidden") : t("files.showHidden"), icon: showHidden ? <EyeOff /> : <Eye />, onSelect: () => setShowHidden((v) => !v) },
        { label: t("files.copyCurrentPath"), icon: <Copy />, onSelect: () => copyText(path) },
      ];

  const header = (key: SortKey, text: string, cls: string) => (
    <button
      className={cn("flex items-center gap-1 truncate text-left hover:text-fg", cls)}
      onClick={() => setSort((s) => ({ key, asc: s.key === key ? !s.asc : true }))}
    >
      {text}
      {sort.key === key && (sort.asc ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
    </button>
  );

  return (
    <section
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col bg-main", className)}
      aria-label={label}
      onKeyDown={onKeyDown}
    >
      {/* Toolbar */}
      <div className="flex h-9 shrink-0 items-center gap-0.5 border-b border-border bg-sidebar px-1.5">
        {!compact && (
          <span className="mr-1.5 rounded bg-panel px-1.5 py-0.5 text-[0.72rem] font-semibold tracking-wide text-fg-2 uppercase">
            {label}
          </span>
        )}
        <Tooltip content={t("files.back")}>
          <Button variant="ghost" size="icon-sm" disabled={!back.length} onClick={goBack} aria-label={t("files.back")}>
            <ArrowLeft />
          </Button>
        </Tooltip>
        <Tooltip content={t("files.forward")}>
          <Button variant="ghost" size="icon-sm" disabled={!forward.length} onClick={goForward} aria-label={t("files.forward")}>
            <ArrowRight />
          </Button>
        </Tooltip>
        <Tooltip content={t("files.parentTip")}>
          <Button variant="ghost" size="icon-sm" disabled={!parent} onClick={() => parent && navigate(parent)} aria-label={t("files.parent")}>
            <ArrowUp />
          </Button>
        </Tooltip>
        <Tooltip content={t("files.home")}>
          <Button variant="ghost" size="icon-sm" onClick={() => navigate(initialPath)} aria-label={t("files.home")}>
            <Home />
          </Button>
        </Tooltip>
        <Tooltip content={t("files.refreshTip")}>
          <Button variant="ghost" size="icon-sm" onClick={refresh} aria-label={t("files.refresh")}>
            <RefreshCw className={cn(loading && "animate-spin")} />
          </Button>
        </Tooltip>
        <div className="mx-1 h-4 w-px bg-border" />
        <Tooltip content={t("files.newFolder")}>
          <Button variant="ghost" size="icon-sm" onClick={newFolder} aria-label={t("files.newFolder")}>
            <FolderPlus />
          </Button>
        </Tooltip>
        <Tooltip content={t("files.newFile")}>
          <Button variant="ghost" size="icon-sm" onClick={newFile} aria-label={t("files.newFile")}>
            <FilePlus />
          </Button>
        </Tooltip>
        <Tooltip content={showHidden ? t("files.hideHidden") : t("files.showHidden")}>
          <Button variant="ghost" size="icon-sm" onClick={() => setShowHidden((v) => !v)} aria-label={t("files.toggleHidden")} aria-pressed={showHidden}>
            {showHidden ? <Eye /> : <EyeOff />}
          </Button>
        </Tooltip>
        {onTransfer && transferLabel && (
          <Tooltip content={t("files.transferSelection", { label: transferLabel })}>
            <Button
              variant="ghost"
              size="sm"
              className="ml-0.5"
              disabled={!selectedEntries.length}
              onClick={() => onTransfer(selectedEntries)}
            >
              {fs.kind === "local" ? <ArrowUpFromLine /> : <ArrowDownToLine />}
              {transferLabel}
            </Button>
          </Tooltip>
        )}
        <div className="ml-auto flex h-6 items-center gap-1 rounded border border-border bg-main px-1.5">
          <Search className="size-3 text-muted" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t("files.filter")}
            aria-label={t("files.filterAria", { label })}
            className="w-24 bg-transparent text-[0.82rem] outline-none placeholder:text-muted"
          />
        </div>
      </div>

      {/* Breadcrumb */}
      <div className="flex h-7 shrink-0 items-center gap-1 border-b border-border px-2 text-[0.82rem]">
        {places && places.length > 0 && (
          <select
            aria-label={t("files.places")}
            className="mr-1 h-5 rounded border border-border bg-panel px-1 text-[0.78rem] text-fg-2"
            value=""
            onChange={(e) => e.target.value && navigate(e.target.value)}
          >
            <option value="">{t("files.places")}</option>
            {places.map((p) => (
              <option key={p.path} value={p.path}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        {editingPath ? (
          <form
            className="flex-1"
            onSubmit={(e) => {
              e.preventDefault();
              const v = new FormData(e.currentTarget).get("p") as string;
              setEditingPath(false);
              if (v) navigate(v.trim());
            }}
          >
            <input
              name="p"
              autoFocus
              defaultValue={path}
              onBlur={() => setEditingPath(false)}
              className="h-5 w-full rounded border border-accent bg-main px-1 font-mono text-[0.8rem] outline-none"
            />
          </form>
        ) : (
          <div
            className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden"
            onDoubleClick={() => setEditingPath(true)}
            title={t("files.typePathTip")}
          >
            {fs.crumbs(path).map(([name, p], i, arr) => (
              <span key={p} className="flex min-w-0 items-center gap-0.5">
                {i > 0 && arr[i - 1][0] !== "/" && <span className="text-muted">/</span>}
                <button
                  className={cn("truncate rounded px-1 hover:bg-hover", i === arr.length - 1 ? "text-fg" : "text-fg-2")}
                  onClick={() => navigate(p)}
                  onDragOver={(e) => allowDrop(e, p)}
                  onDrop={(e) => handleDrop(e, p)}
                >
                  {name}
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Header */}
      <div className={cn("grid h-6 shrink-0 items-center gap-2 border-b border-border px-2 text-[0.76rem] text-muted", cols)}>
        {header("name", t("files.colName"), "")}
        {header("size", t("files.colSize"), "justify-end")}
        {!compact && header("modified", t("files.colModified"), "")}
        {!compact && header("permissions", t("files.colPermissions"), "")}
      </div>

      {/* Rows */}
      <ContextMenu entries={menu}>
        <div
          ref={scrollRef}
          tabIndex={0}
          className={cn(
            "relative min-h-0 flex-1 overflow-auto outline-none",
            dropTarget === path && "bg-accent/5 ring-1 ring-accent/50 ring-inset",
          )}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSelected(new Set());
          }}
          onContextMenu={(e) => {
            if (e.target === e.currentTarget) setSelected(new Set());
          }}
          onDragOver={(e) => allowDrop(e, path)}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setDropTarget(null);
          }}
          onDrop={(e) => handleDrop(e, path)}
        >
          {error ? (
            <div className="p-4 text-[0.88rem] text-error">
              <Lock className="mb-1 inline size-4" /> {error}
            </div>
          ) : visible.length === 0 && !loading ? (
            <div className="p-6 text-center text-[0.85rem] text-muted">
              {filter ? t("files.noMatch") : t("files.empty")}
            </div>
          ) : (
            <div style={{ height: rowVirtualizer.getTotalSize(), position: "relative" }}>
              {rowVirtualizer.getVirtualItems().map((v) => {
                const entry = visible[v.index];
                const isSel = selected.has(entry.path);
                const dir = isDirLike(entry);
                return (
                  <div
                    key={entry.path}
                    role="row"
                    aria-selected={isSel}
                    draggable
                    onDragStart={(e) => onDragStart(e, entry)}
                    onDragOver={(e) => dir && allowDrop(e, entry.path)}
                    onDrop={(e) => dir && handleDrop(e, entry.path)}
                    onClick={(e) => clickRow(e, entry, v.index)}
                    onDoubleClick={() => open(entry)}
                    onContextMenu={() => {
                      if (!selected.has(entry.path)) {
                        setSelected(new Set([entry.path]));
                        setAnchor(entry.path);
                      }
                    }}
                    className={cn(
                      "absolute inset-x-0 grid cursor-default items-center gap-2 px-2 text-[0.86rem]",
                      cols,
                      isSel ? "bg-selected text-fg" : "hover:bg-hover",
                      entry.hidden && "opacity-60",
                      dropTarget === entry.path && "ring-1 ring-accent ring-inset",
                    )}
                    style={{ top: v.start, height: v.size }}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {entry.kind === "symlink" ? (
                        <FileSymlink className={cn("size-4 shrink-0", dir ? "text-accent" : "text-fg-2")} />
                      ) : dir ? (
                        <Folder className="size-4 shrink-0 fill-accent/25 text-accent" />
                      ) : (
                        <File className="size-4 shrink-0 text-fg-2" />
                      )}
                      <span className="truncate">{entry.name}</span>
                    </span>
                    <span className="text-right text-[0.8rem] text-fg-2 tabular-nums">
                      {dir ? "" : formatBytes(entry.size)}
                    </span>
                    {!compact && (
                      <>
                        <span className="truncate text-[0.8rem] text-fg-2 tabular-nums">
                          {entry.modified ? new Date(entry.modified * 1000).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }) : "—"}
                        </span>
                        <span className="font-mono text-[0.76rem] text-muted">{modeString(entry.permissions, entry.kind)}</span>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </ContextMenu>

      {/* Footer */}
      <div className="flex h-6 shrink-0 items-center gap-3 border-t border-border bg-sidebar px-2 text-[0.75rem] text-muted">
        <span>
          {t("files.items", { count: visible.length })}
          {entries.length !== visible.length && t("files.hiddenCount", { count: entries.length - visible.length })}
        </span>
        {selectedEntries.length > 0 && (
          <span>
            {t("files.selectedInfo", {
              count: selectedEntries.length,
              size: formatBytes(selectedEntries.filter((e) => !isDirLike(e)).reduce((a, e) => a + e.size, 0)),
            })}
          </span>
        )}
      </div>
    </section>
  );
}
