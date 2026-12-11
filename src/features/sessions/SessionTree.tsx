import { useMemo, useState } from "react";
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
import { ProtocolIcon } from "./SessionIcon";
import { connectSession, sessionExtraActions } from "./connect";
import { BulkEditDialog } from "./BulkEdit";

const DRAG_MIME = "application/x-nexterm";

interface DragPayload {
  sessions?: string[];
  folder?: string;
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
  const { sessionFilter, selectedSessionIds, setSelection, toggleSelection, openEditor } = useUi();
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
    { label: "New session here", icon: <Plus />, onSelect: () => openEditor({ mode: "new", folderId: f.id }) },
    {
      label: "New sub-folder",
      icon: <FolderPlus />,
      onSelect: () => createFolder.mutate({ name: "New folder", parentId: f.id }),
    },
    { separator: true },
    { label: "Rename", icon: <Pencil />, shortcut: "F2", onSelect: () => setRenaming(f.id) },
    { label: "Move to root", icon: <FolderInput />, disabled: !f.parentId, onSelect: () => moveFolder.mutate({ id: f.id, parentId: null }) },
    { separator: true },
    {
      label: "Delete folder",
      icon: <Trash2 />,
      danger: true,
      onSelect: () => {
        if (window.confirm(`Delete folder "${f.name}"?\nSessions inside are kept and moved to the parent folder.`))
          deleteFolder.mutate(f.id);
      },
    },
  ];

  const sessionMenu = (s: Session): MenuEntry[] => {
    const ids = selectedSessionIds.includes(s.id) && selectedSessionIds.length > 1 ? selectedSessionIds : [s.id];
    const many = ids.length > 1;
    return [
      { label: many ? `Connect ${ids.length} sessions` : "Connect", icon: <Play />, onSelect: () => ids.forEach((id) => {
        const x = sessions.find((y) => y.id === id);
        if (x) connectSession(x);
      }) },
      ...(many ? [] : sessionExtraActions(s)),
      { separator: true },
      {
        label: many ? `Edit ${ids.length} sessions…` : "Edit…",
        icon: <Pencil />,
        onSelect: () => (many ? setBulkIds(ids) : openEditor({ mode: "edit", id: s.id })),
      },
      { label: "Duplicate", icon: <Copy />, disabled: many, onSelect: () => duplicate.mutate(s.id) },
      {
        label: s.favorite ? "Remove from favorites" : "Add to favorites",
        icon: s.favorite ? <StarOff /> : <Star />,
        onSelect: () => ids.forEach((id) => toggleFav.mutate({ id, favorite: !s.favorite })),
      },
      {
        label: "Move to",
        icon: <FolderInput />,
        items: [
          { label: "(root)", onSelect: () => moveSessions.mutate({ ids, folderId: null }) },
          ...folders.map((f) => ({
            label: folderPath(folders, f.id),
            onSelect: () => moveSessions.mutate({ ids, folderId: f.id }),
          })),
        ],
      },
      {
        label: "Copy address",
        icon: <Copy />,
        disabled: many || s.protocol === "local",
        onSelect: () => navigator.clipboard?.writeText(sessionAddress(s)).then(() => toast.success("Copied")),
      },
      { separator: true },
      {
        label: many ? `Delete ${ids.length} sessions` : "Delete",
        icon: <Trash2 />,
        danger: true,
        shortcut: "Del",
        onSelect: async () => {
          if (!window.confirm(many ? `Delete ${ids.length} sessions?` : `Delete session "${s.name}"?`)) return;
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
            if (e.key === "Delete" && window.confirm(`Delete session "${s.name}"?`)) deleteSessions.mutate([s.id]);
          }}
          title={`${s.name}\n${sessionAddress(s)}${s.tags.length ? `\nTags: ${s.tags.join(", ")}` : ""}`}
          className={cn(
            "group flex h-[26px] cursor-default items-center gap-1.5 rounded pr-1.5 text-fg-2 hover:bg-hover hover:text-fg",
            selected && "bg-selected text-fg",
          )}
          style={{ paddingLeft: 8 + depth * 14 }}
        >
          <span className="w-3" />
          <ProtocolIcon protocol={s.protocol} color={s.color ?? (s.environment !== "other" ? env.color : null)} />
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

  const renderFolder = (n: FolderNode, depth: number): React.ReactNode => {
    const f = n.folder;
    const isCollapsed = !!collapsed[f.id] && !sessionFilter;
    const key = `f:${f.id}`;
    return (
      <div key={f.id} role="group">
        <ContextMenu entries={folderMenu(f)}>
          <div
            role="treeitem"
            aria-expanded={!isCollapsed}
            tabIndex={0}
            draggable={renaming !== f.id}
            onDragStart={(e) => {
              e.dataTransfer.setData(DRAG_MIME, JSON.stringify({ folder: f.id }));
              e.dataTransfer.effectAllowed = "move";
            }}
            {...dropProps(key, f.id)}
            onClick={() => {
              const next = !isCollapsed;
              setCollapsed((c) => ({ ...c, [f.id]: next }));
              api.setFolderExpanded(f.id, !next).catch(() => {});
            }}
            onKeyDown={(e) => e.key === "F2" && setRenaming(f.id)}
            className={cn(
              "flex h-[26px] cursor-default items-center gap-1.5 rounded pr-1.5 text-fg hover:bg-hover",
              dropTarget === key && "bg-selected ring-1 ring-accent",
            )}
            style={{ paddingLeft: 8 + depth * 14 }}
          >
            <ChevronRight className={cn("size-3 shrink-0 text-muted transition-transform", !isCollapsed && "rotate-90")} />
            {isCollapsed ? (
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
        {!isCollapsed && (
          <>
            {n.children.map((c) => renderFolder(c, depth + 1))}
            {n.sessions.map((s) => renderSession(s, depth + 1))}
          </>
        )}
      </div>
    );
  };

  if (flat) {
    const list = mode === "recent" ? recentList : filtered;
    if (list.length === 0) {
      return (
        <p className="px-3 py-6 text-center text-[0.85rem] text-muted">
          {mode === "recent" ? "No recent connections yet." : "No favorite sessions. Star a session to pin it here."}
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
    <div role="tree" aria-label="Sessions" className="min-h-full pb-6" {...dropProps("root", null)}>
      {empty ? (
        <p className="px-3 py-6 text-center text-[0.85rem] text-muted">
          {sessionFilter ? "No sessions match your search." : "No sessions yet."}
        </p>
      ) : null}
      {tree.roots.map((n) => renderFolder(n, 0))}
      {tree.rootSessions.map((s) => renderSession(s, 0))}
      <BulkEditDialog ids={bulkIds} onClose={() => setBulkIds(null)} />
    </div>
  );
}
