import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ChevronRight,
  Copy,
  Folder as FolderIcon,
  FolderOpen,
  FolderPlus,
  Pencil,
  Play,
  Plus,
  Star,
  StarOff,
  Trash2,
  FolderInput,
} from "lucide-react";
import { toast } from "sonner";
import type { Folder, Session } from "@/types";
import {
  buildTree,
  envMeta,
  folderPath,
  matchesQuery,
  sessionAddress,
  sortSessions,
  type FolderNode,
  type SortKey,
} from "@/lib/sessions";
import { cn } from "@/lib/utils";
import { ContextMenu, type MenuEntry } from "@/components/ui/menu";
import { useUi } from "@/stores/ui";
import {
  useCreateFolder,
  useDeleteFolder,
  useDeleteSessions,
  useDuplicateSession,
  useMoveFolder,
  useMoveSessions,
  useRenameFolder,
  useToggleFavorite,
} from "@/hooks/useData";
import { api } from "@/lib/ipc";
import { useSettings } from "@/stores/settings";
import { environmentColor } from "@/lib/sessionIcons";
import { ProtocolIcon, SessionBadge, IconBadge } from "./SessionIcon";
import { connectSession, sessionExtraActions } from "./connect";
import { BulkEditDialog } from "./BulkEdit";
import { useT } from "@/lib/i18n";

const DRAG_MIME = "application/x-nexterm";
/** Above this many visible rows the tree only renders what is on screen. */
export const VIRTUALIZE_ABOVE = 150;
const ROW_HEIGHT = 26;

type Row = { kind: "folder"; node: FolderNode; depth: number } | { kind: "session"; session: Session; depth: number };

function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if (oy === "auto" || oy === "scroll") return p;
  }
  return null;
}

interface DragPayload {
  sessions?: string[];
  folder?: string;
}

/** The environment shared by most sessions under a folder, for the colourful folder tint. */
function dominantEnvironment(node: FolderNode): Session["environment"] {
  const counts: Record<string, number> = {};
  const walk = (n: FolderNode) => {
    for (const s of n.sessions) counts[s.environment] = (counts[s.environment] ?? 0) + 1;
    n.children.forEach(walk);
  };
  walk(node);
  let best: Session["environment"] = "other";
  let max = 0;
  for (const [env, n] of Object.entries(counts))
    if (n > max) {
      max = n;
      best = env as Session["environment"];
    }
  return best;
}

function readDrag(e: React.DragEvent): DragPayload | null {
  try {
    return JSON.parse(e.dataTransfer.getData(DRAG_MIME));
  } catch {
    return null;
  }
}

export function SessionTree({
  sessions,
  folders,
  mode,
  sort,
  recentIds,
}: {
  sessions: Session[];
  folders: Folder[];
  mode: "all" | "favorites" | "recent";
  sort: SortKey;
  recentIds: string[];
}) {
  const t = useT();
  const { sessionFilter, selectedSessionIds, setSelection, toggleSelection, openEditor } = useUi();
  const iconStyle = useSettings((s) => s.values["appearance.sessionIcons"]);
  const colorful = iconStyle !== "classic";
  const [renaming, setRenaming] = useState<string | null>(null);
  const [bulkIds, setBulkIds] = useState<string[] | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(folders.filter((f) => !f.expanded).map((f) => [f.id, true])),
  );

  const moveSessions = useMoveSessions();
  const moveFolder = useMoveFolder();
  const createFolder = useCreateFolder();
  const renameFolder = useRenameFolder();
  const deleteFolder = useDeleteFolder();
  const deleteSessions = useDeleteSessions();
  const duplicate = useDuplicateSession();
  const toggleFav = useToggleFavorite();

  const filtered = useMemo(() => {
    let list = sessions.filter((s) => matchesQuery(s, sessionFilter, folderPath(folders, s.folderId)));
    if (mode === "favorites") list = list.filter((s) => s.favorite);
    return sortSessions(list, sort);
  }, [sessions, folders, sessionFilter, mode, sort]);

  const flat = mode === "recent" || (mode === "favorites" && !sessionFilter);
  const tree = useMemo(
    () => buildTree(folders, filtered, sessionFilter.trim().length > 0 || mode !== "all"),
    [folders, filtered, sessionFilter, mode],
  );

  const recentList = useMemo(() => {
    const byId = new Map(sessions.map((s) => [s.id, s]));
    return recentIds.map((id) => byId.get(id)).filter((s): s is Session => !!s && filtered.includes(s));
  }, [recentIds, sessions, filtered]);

  const onDrop = async (e: React.DragEvent, folderId: string | null) => {
    e.preventDefault();
    setDropTarget(null);
    const p = readDrag(e);
    if (!p) return;
    if (p.sessions?.length) moveSessions.mutate({ ids: p.sessions, folderId });
    if (p.folder && p.folder !== folderId) moveFolder.mutate({ id: p.folder, parentId: folderId });
  };

  const dropProps = (key: string, folderId: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(DRAG_MIME)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setDropTarget(key);
    },
    onDragLeave: () => setDropTarget((t) => (t === key ? null : t)),
    onDrop: (e: React.DragEvent) => onDrop(e, folderId),
  });

  const folderMenu = (f: Folder): MenuEntry[] => [
    { label: t("tree.newSessionHere"), icon: <Plus />, onSelect: () => openEditor({ mode: "new", folderId: f.id }) },
    {
      label: t("tree.newSubFolder"),
      icon: <FolderPlus />,
      onSelect: () => createFolder.mutate({ name: t("sidebar.newFolderName"), parentId: f.id }),
    },
    { separator: true },
    { label: t("tree.rename"), icon: <Pencil />, shortcut: "F2", onSelect: () => setRenaming(f.id) },
    { label: t("tree.moveToRoot"), icon: <FolderInput />, disabled: !f.parentId, onSelect: () => moveFolder.mutate({ id: f.id, parentId: null }) },
    { separator: true },
    {
      label: t("tree.deleteFolder"),
      icon: <Trash2 />,
      danger: true,
      onSelect: () => {
        if (window.confirm(t("tree.confirmDeleteFolder", { name: f.name })))
          deleteFolder.mutate(f.id);
      },
    },
  ];

  const sessionMenu = (s: Session): MenuEntry[] => {
    const ids = selectedSessionIds.includes(s.id) && selectedSessionIds.length > 1 ? selectedSessionIds : [s.id];
    const many = ids.length > 1;
    return [
      { label: many ? t("tree.connectMany", { count: ids.length }) : t("tree.connect"), icon: <Play />, onSelect: () => ids.forEach((id) => {
        const x = sessions.find((y) => y.id === id);
        if (x) connectSession(x);
      }) },
      ...(many ? [] : sessionExtraActions(s)),
      { separator: true },
      {
        label: many ? t("tree.editMany", { count: ids.length }) : t("tree.edit"),
        icon: <Pencil />,
        onSelect: () => (many ? setBulkIds(ids) : openEditor({ mode: "edit", id: s.id })),
      },
      { label: t("tree.duplicate"), icon: <Copy />, disabled: many, onSelect: () => duplicate.mutate(s.id) },
      {
        label: s.favorite ? t("tree.removeFavorite") : t("tree.addFavorite"),
        icon: s.favorite ? <StarOff /> : <Star />,
        onSelect: () => ids.forEach((id) => toggleFav.mutate({ id, favorite: !s.favorite })),
      },
      {
        label: t("tree.moveTo"),
        icon: <FolderInput />,
        items: [
          { label: t("common.root"), onSelect: () => moveSessions.mutate({ ids, folderId: null }) },
          ...folders.map((f) => ({
            label: folderPath(folders, f.id),
            onSelect: () => moveSessions.mutate({ ids, folderId: f.id }),
          })),
        ],
      },
      {
        label: t("tree.copyAddress"),
        icon: <Copy />,
        disabled: many || s.protocol === "local",
        onSelect: () => navigator.clipboard?.writeText(sessionAddress(s)).then(() => toast.success(t("common.copied"))),
      },
      { separator: true },
      {
        label: many ? t("tree.deleteMany", { count: ids.length }) : t("tree.delete"),
        icon: <Trash2 />,
        danger: true,
        shortcut: "Del",
        onSelect: async () => {
          if (!window.confirm(many ? t("tree.confirmDeleteMany", { count: ids.length }) : t("tree.confirmDeleteOne", { name: s.name }))) return;
          deleteSessions.mutate(ids);
          setSelection([]);
        },
      },
    ];
  };

  const onSessionClick = (e: React.MouseEvent, s: Session, ordered: Session[]) => {
    if (e.ctrlKey || e.metaKey) return toggleSelection(s.id);
    if (e.shiftKey && selectedSessionIds.length) {
      const last = selectedSessionIds[selectedSessionIds.length - 1];
      const a = ordered.findIndex((x) => x.id === last);
      const b = ordered.findIndex((x) => x.id === s.id);
      if (a >= 0 && b >= 0) {
        const [from, to] = a < b ? [a, b] : [b, a];
        return setSelection(ordered.slice(from, to + 1).map((x) => x.id));
      }
    }
    setSelection([s.id]);
  };

  const orderedVisible: Session[] = [];
  const collect = (n: FolderNode) => {
    if (collapsed[n.folder.id] && !sessionFilter) return;
    n.children.forEach(collect);
    orderedVisible.push(...n.sessions);
  };
  if (flat) orderedVisible.push(...(mode === "recent" ? recentList : filtered));
  else {
    tree.roots.forEach(collect);
    orderedVisible.push(...tree.rootSessions);
  }

  const renderSession = (s: Session, depth: number) => {
    const env = envMeta(s.environment);
    const selected = selectedSessionIds.includes(s.id);
    return (
      <ContextMenu key={s.id} entries={sessionMenu(s)}>
        <div
          role="treeitem"
          aria-selected={selected}
          tabIndex={0}
          draggable
          onDragStart={(e) => {
            const ids = selected ? selectedSessionIds : [s.id];
            e.dataTransfer.setData(DRAG_MIME, JSON.stringify({ sessions: ids }));
            e.dataTransfer.effectAllowed = "move";
          }}
          onClick={(e) => onSessionClick(e, s, orderedVisible)}
          onDoubleClick={() => connectSession(s)}
          onContextMenu={() => !selected && setSelection([s.id])}
          onKeyDown={(e) => {
            if (e.key === "Enter") connectSession(s);
            if (e.key === "F2" || (e.key === "e" && (e.ctrlKey || e.metaKey))) openEditor({ mode: "edit", id: s.id });
            if (e.key === "Delete" && window.confirm(t("tree.confirmDeleteOne", { name: s.name }))) deleteSessions.mutate([s.id]);
          }}
          title={`${s.name}\n${sessionAddress(s)}${s.tags.length ? `\n${t("tree.tagsTitle", { tags: s.tags.join(", ") })}` : ""}`}
          className={cn(
            "nx-session-row group flex h-[26px] cursor-default items-center gap-1.5 rounded pr-1.5 text-fg-2 hover:bg-hover hover:text-fg",
            selected && "bg-selected text-fg",
          )}
          style={{ paddingLeft: 8 + depth * 14 }}
        >
          <span className="w-3" />
          {colorful ? (
            <SessionBadge protocol={s.protocol} environment={s.environment} size={20} showEnv />
          ) : (
            <ProtocolIcon protocol={s.protocol} color={s.color ?? (s.environment !== "other" ? env.color : null)} />
          )}
          <span className="min-w-0 flex-1 truncate">{s.name}</span>
          {s.favorite && <Star className="size-3 shrink-0 fill-warning text-warning" />}
          {s.environment === "production" && (
            <span className="shrink-0 rounded px-1 text-[0.68rem] font-bold text-error" style={{ background: "color-mix(in srgb, var(--nx-error) 15%, transparent)" }}>
              PROD
            </span>
          )}
        </div>
      </ContextMenu>
    );
  };

  const renderFolderRow = (n: FolderNode, depth: number, key?: string) => {
    const f = n.folder;
    const isCollapsed = !!collapsed[f.id] && !sessionFilter;
    const dropKey = `f:${f.id}`;
    return (
        <ContextMenu key={key} entries={folderMenu(f)}>
          <div
            role="treeitem"
            aria-level={depth + 1}
            aria-expanded={!isCollapsed}
            tabIndex={0}
            draggable={renaming !== f.id}
            onDragStart={(e) => {
              e.dataTransfer.setData(DRAG_MIME, JSON.stringify({ folder: f.id }));
              e.dataTransfer.effectAllowed = "move";
            }}
            {...dropProps(dropKey, f.id)}
            onClick={() => {
              const next = !isCollapsed;
              setCollapsed((c) => ({ ...c, [f.id]: next }));
              api.setFolderExpanded(f.id, !next).catch(() => {});
            }}
            onKeyDown={(e) => {
              if (e.key === "F2") setRenaming(f.id);
              // Toggle expand/collapse from the keyboard (Enter / Space), matching
              // the row's aria-expanded and its click behaviour.
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                const next = !isCollapsed;
                setCollapsed((c) => ({ ...c, [f.id]: next }));
                api.setFolderExpanded(f.id, !next).catch(() => {});
              }
            }}
            className={cn(
              "nx-folder-row flex h-[26px] cursor-default items-center gap-1.5 rounded pr-1.5 text-fg hover:bg-hover",
              dropTarget === dropKey && "bg-selected ring-1 ring-accent",
            )}
            style={{ paddingLeft: 8 + depth * 14 }}
          >
            <ChevronRight className={cn("size-3 shrink-0 text-muted transition-transform", !isCollapsed && "rotate-90")} />
            {colorful ? (
              <IconBadge hue={environmentColor(dominantEnvironment(n))} style={iconStyle} size={20}>
                {isCollapsed ? <FolderIcon className="size-full" /> : <FolderOpen className="size-full" />}
              </IconBadge>
            ) : isCollapsed ? (
              <FolderIcon className="size-3.5 shrink-0 text-fg-2" />
            ) : (
              <FolderOpen className="size-3.5 shrink-0 text-fg-2" />
            )}
            {renaming === f.id ? (
              <input
                autoFocus
                defaultValue={f.name}
                onClick={(e) => e.stopPropagation()}
                onBlur={(e) => {
                  setRenaming(null);
                  if (e.target.value.trim() && e.target.value !== f.name) renameFolder.mutate({ id: f.id, name: e.target.value });
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                  if (e.key === "Escape") setRenaming(null);
                }}
                className="h-5 min-w-0 flex-1 rounded border border-accent bg-secondary px-1 text-fg outline-none"
              />
            ) : (
              <span className="min-w-0 flex-1 truncate font-medium">{f.name}</span>
            )}
            <span className="text-[0.75rem] text-muted">{n.total}</span>
          </div>
        </ContextMenu>
    );
  };

  const renderFolder = (n: FolderNode, depth: number): React.ReactNode => {
    const isCollapsed = !!collapsed[n.folder.id] && !sessionFilter;
    return (
      <div key={n.folder.id} role="group">
        {renderFolderRow(n, depth)}
        {!isCollapsed && (
          <>
            {n.children.map((c) => renderFolder(c, depth + 1))}
            {n.sessions.map((s) => renderSession(s, depth + 1))}
          </>
        )}
      </div>
    );
  };

  const rows: Row[] = [];
  if (flat) {
    for (const s of mode === "recent" ? recentList : filtered) rows.push({ kind: "session", session: s, depth: 0 });
  } else {
    const walk = (n: FolderNode, depth: number) => {
      rows.push({ kind: "folder", node: n, depth });
      if (collapsed[n.folder.id] && !sessionFilter) return;
      n.children.forEach((c) => walk(c, depth + 1));
      n.sessions.forEach((s) => rows.push({ kind: "session", session: s, depth: depth + 1 }));
    };
    tree.roots.forEach((n) => walk(n, 0));
    tree.rootSessions.forEach((s) => rows.push({ kind: "session", session: s, depth: 0 }));
  }
  const virtual = rows.length > VIRTUALIZE_ABOVE;
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    if (!virtual) return;
    const el = scrollParent(listRef.current);
    setScrollEl(el);
    if (el && listRef.current)
      setMargin(listRef.current.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop);
  }, [virtual]);
  const virtualizer = useVirtualizer({
    count: virtual ? rows.length : 0,
    getScrollElement: () => scrollEl,
    estimateSize: () => ROW_HEIGHT,
    overscan: 20,
    scrollMargin: margin,
    initialRect: { width: 300, height: 800 },
  });

  if (virtual) {
    return (
      <div role="tree" aria-label={t("sidebar.sessions")} className="pb-6" ref={listRef} {...(flat ? {} : dropProps("root", null))}>
        <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
          {virtualizer.getVirtualItems().map((v) => {
            const row = rows[v.index];
            return (
              <div
                key={row.kind === "folder" ? `f:${row.node.folder.id}` : row.session.id}
                style={{ position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${v.start - margin}px)` }}
              >
                {row.kind === "folder" ? renderFolderRow(row.node, row.depth) : renderSession(row.session, row.depth)}
              </div>
            );
          })}
        </div>
        <BulkEditDialog ids={bulkIds} onClose={() => setBulkIds(null)} />
      </div>
    );
  }

  if (flat) {
    const list = mode === "recent" ? recentList : filtered;
    if (list.length === 0) {
      return (
        <p className="px-3 py-6 text-center text-[0.85rem] text-muted">
          {mode === "recent" ? t("tree.noRecent") : t("tree.noFavorites")}
        </p>
      );
    }
    return (
      <div role="tree">
        {list.map((s) => renderSession(s, 0))}
        <BulkEditDialog ids={bulkIds} onClose={() => setBulkIds(null)} />
      </div>
    );
  }

  const empty = tree.roots.length === 0 && tree.rootSessions.length === 0;
  return (
    <div role="tree" aria-label={t("sidebar.sessions")} className="min-h-full pb-6" {...dropProps("root", null)}>
      {empty ? (
        <p className="px-3 py-6 text-center text-[0.85rem] text-muted">
          {sessionFilter ? t("tree.noMatch") : t("tree.noSessions")}
        </p>
      ) : null}
      {tree.roots.map((n) => renderFolder(n, 0))}
      {tree.rootSessions.map((s) => renderSession(s, 0))}
      <BulkEditDialog ids={bulkIds} onClose={() => setBulkIds(null)} />
    </div>
  );
}
