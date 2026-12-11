import { useRef, useState } from "react";
import {
  ChevronDown,
  FileCode2,
  FolderTree,
  Gauge,
  Monitor,
  Rows3,
  Columns2,
  Copy,
  History,
  KeyRound,
  LayoutDashboard,
  Network,
  Pencil,
  Plus,
  Rows2,
  Server,
  Settings,
  ShieldCheck,
  SquareTerminal,
  Waypoints,
  Workflow,
  X,
} from "lucide-react";
import { useWorkspace, leaves, type Tab } from "@/stores/workspace";
import { aggregateStatus, useTerminals } from "@/stores/terminals";
import { useUi } from "@/stores/ui";
import { useShells } from "@/hooks/useData";
import { ContextMenu, DropdownMenu } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/misc";
import { cn } from "@/lib/utils";
import { envMeta } from "@/lib/sessions";
import { openLocalShell } from "@/features/sessions/connect";
import type { Environment } from "@/types";
import { keysFor } from "@/lib/shortcuts";

const VIEW_ICONS: Record<string, React.ReactNode> = {
  dashboard: <LayoutDashboard />,
  settings: <Settings />,
  history: <History />,
  vault: <ShieldCheck />,
  "ssh-keys": <KeyRound />,
  tunnels: <Waypoints />,
  macros: <Workflow />,
  "network-tools": <Network />,
  sessions: <Server />,
  sftp: <FolderTree />,
  editor: <FileCode2 />,
  "remote-desktop": <Monitor />,
  monitor: <Gauge />,
  "multi-exec": <Rows3 />,
};

const STATUS_COLOR: Record<string, string> = {
  connected: "bg-success",
  connecting: "bg-warning animate-pulse",
  error: "bg-error",
  disconnected: "bg-muted",
  idle: "bg-muted",
};

function TabItem({ tab, active }: { tab: Tab; active: boolean }) {
  const ws = useWorkspace();
  const panes = useTerminals((s) => s.panes);
  const [renaming, setRenaming] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const status =
    tab.kind === "terminal" && tab.root ? aggregateStatus(leaves(tab.root).map((l) => panes[l.id]?.status)) : null;
  const env = tab.environment && tab.environment !== "other" ? envMeta(tab.environment as Environment) : null;

  return (
    <ContextMenu
      entries={[
        { label: "Close", icon: <X />, shortcut: keysFor("closeTab"), onSelect: () => ws.closeTab(tab.id) },
        { label: "Close other tabs", onSelect: () => ws.closeOtherTabs(tab.id) },
        { separator: true },
        { label: "Rename", icon: <Pencil />, onSelect: () => setRenaming(true) },
        ...(tab.kind === "terminal"
          ? [
              { label: "Duplicate", icon: <Copy />, onSelect: () => ws.duplicateTab(tab.id) },
              {
                label: "Split right",
                icon: <Columns2 />,
                shortcut: keysFor("splitRight"),
                onSelect: () => tab.activePaneId && ws.splitPane(tab.id, tab.activePaneId, "horizontal"),
              },
              {
                label: "Split down",
                icon: <Rows2 />,
                shortcut: keysFor("splitDown"),
                onSelect: () => tab.activePaneId && ws.splitPane(tab.id, tab.activePaneId, "vertical"),
              },
            ]
          : []),
      ]}
    >
      <div
        role="tab"
        aria-selected={active}
        tabIndex={active ? 0 : -1}
        draggable={!renaming}
        onDragStart={(e) => e.dataTransfer.setData("application/x-nexterm-tab", tab.id)}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("application/x-nexterm-tab")) {
            e.preventDefault();
            setDragOver(true);
          }
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          setDragOver(false);
          const from = e.dataTransfer.getData("application/x-nexterm-tab");
          if (from) ws.moveTab(from, tab.id);
        }}
        onMouseDown={(e) => {
          if (e.button === 1) {
            e.preventDefault();
            ws.closeTab(tab.id);
          } else if (e.button === 0) ws.activateTab(tab.id);
        }}
        onDoubleClick={() => setRenaming(true)}
        title={tab.title}
        className={cn(
          "group relative flex h-full max-w-[220px] min-w-[120px] shrink-0 cursor-default items-center gap-1.5 border-r border-border pr-1 pl-3 text-fg-2 hover:bg-hover hover:text-fg [&>svg]:size-3.5",
          active && "bg-bg text-fg hover:bg-bg",
          dragOver && "bg-selected",
        )}
      >
        {active && <span className="absolute inset-x-0 top-0 h-[2px] bg-accent" />}
        {env && <span className="absolute inset-x-0 bottom-0 h-[2px]" style={{ background: env.color }} />}
        {tab.kind === "terminal" ? <SquareTerminal /> : VIEW_ICONS[tab.kind]}
        {renaming ? (
          <input
            autoFocus
            defaultValue={tab.title}
            onMouseDown={(e) => e.stopPropagation()}
            onBlur={(e) => {
              ws.renameTab(tab.id, e.target.value);
              setRenaming(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") setRenaming(false);
            }}
            className="h-5 min-w-0 flex-1 rounded border border-accent bg-secondary px-1 text-fg outline-none"
          />
        ) : (
          <span className="min-w-0 flex-1 truncate">{tab.title}</span>
        )}
        {status && <span aria-label={`status ${status}`} className={cn("size-1.5 shrink-0 rounded-full", STATUS_COLOR[status])} />}
        <button
          aria-label={`Close ${tab.title}`}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={() => ws.closeTab(tab.id)}
          className={cn(
            "rounded p-0.5 text-muted opacity-0 group-hover:opacity-100 hover:bg-hover hover:text-fg",
            active && "opacity-100",
          )}
        >
          <X className="size-3.5" />
        </button>
      </div>
    </ContextMenu>
  );
}

export function TabBar() {
  const { tabs, activeTabId } = useWorkspace();
  const openEditor = useUi((s) => s.openEditor);
  const shells = useShells();
  const scroller = useRef<HTMLDivElement>(null);

  return (
    <div className="flex h-[34px] shrink-0 items-stretch border-b border-border bg-sidebar">
      <div
        ref={scroller}
        role="tablist"
        aria-label="Open tabs"
        onWheel={(e) => scroller.current && (scroller.current.scrollLeft += e.deltaY)}
        className="flex min-w-0 items-stretch overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((t) => (
          <TabItem key={t.id} tab={t} active={t.id === activeTabId} />
        ))}
      </div>
      <div className="flex items-center px-1">
        <Tooltip content="New terminal" shortcut={keysFor("newTerminal")}>
          <button
            aria-label="New terminal"
            onClick={() => openLocalShell()}
            className="rounded p-1 text-fg-2 hover:bg-hover hover:text-fg"
          >
            <Plus className="size-4" />
          </button>
        </Tooltip>
        <DropdownMenu
          entries={[
            ...(shells.data ?? []).map((s) => ({
              label: s.name,
              icon: <SquareTerminal />,
              shortcut: s.isDefault ? "Ctrl+T" : undefined,
              onSelect: () => openLocalShell(s.id, s.name),
            })),
            { separator: true },
            { label: "New SSH session…", icon: <Server />, shortcut: keysFor("newSsh"), onSelect: () => openEditor({ mode: "new" }) },
          ]}
        >
          <button aria-label="Choose shell" className="rounded p-1 text-fg-2 hover:bg-hover hover:text-fg">
            <ChevronDown className="size-3.5" />
          </button>
        </DropdownMenu>
      </div>
      <div data-tauri-drag-region className="flex-1" />
    </div>
  );
}
