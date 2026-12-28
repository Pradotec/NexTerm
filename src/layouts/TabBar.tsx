import { useRef, useState } from "react";
import {
  ChevronDown,
  FileCode2,
  FolderTree,
  Gauge,
  Globe,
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
  SquareArrowOutUpRight,
  SquareTerminal,
  Waypoints,
  Workflow,
  X,
} from "lucide-react";
import { useWorkspace, leaves, SINGLETON_TITLES, type Tab } from "@/stores/workspace";
import { aggregateStatus, useTerminals } from "@/stores/terminals";
import { useUi } from "@/stores/ui";
import { useShells } from "@/hooks/useData";
import { ContextMenu, DropdownMenu } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/misc";
import { cn } from "@/lib/utils";
import { envMeta } from "@/lib/sessions";
import { useSettings } from "@/stores/settings";
import { SessionBadge } from "@/features/sessions/SessionIcon";
import { openLocalShell, popoutSession } from "@/features/sessions/connect";
import type { Environment, Protocol } from "@/types";
import { keysFor } from "@/lib/shortcuts";
import { useT, type MessageKey } from "@/lib/i18n";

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
  browser: <Globe />,
};

const STATUS_COLOR: Record<string, string> = {
  connected: "bg-success",
  connecting: "bg-warning animate-pulse",
  error: "bg-error",
  disconnected: "bg-muted",
  idle: "bg-muted",
};

export function TabItem({
  tab,
  active,
  orientation = "top",
}: {
  tab: Tab;
  active: boolean;
  /** "top" / "bottom": in a tab bar; "vertical": in the sidebar's open-tab list. */
  orientation?: "top" | "bottom" | "vertical";
}) {
  const t = useT();
  const ws = useWorkspace();
  const panes = useTerminals((s) => s.panes);
  const iconStyle = useSettings((s) => s.values["appearance.sessionIcons"]);
  const [renaming, setRenaming] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const status =
    tab.kind === "terminal" && tab.root ? aggregateStatus(leaves(tab.root).map((l) => panes[l.id]?.status)) : null;
  const env = tab.environment && tab.environment !== "other" ? envMeta(tab.environment as Environment) : null;
  // Singleton views keep their default English title in the store; translate it for display
  // unless the user has renamed the tab.
  // Browser tabs aren't singletons but keep a fixed default title we still translate.
  const defaultTitle = SINGLETON_TITLES[tab.kind] ?? (tab.kind === "browser" ? "Browser" : undefined);
  const displayTitle = defaultTitle === tab.title ? t(`view.${tab.kind}` as MessageKey) : tab.title;

  return (
    <ContextMenu
      entries={[
        { label: t("tabs.close"), icon: <X />, shortcut: keysFor("closeTab"), onSelect: () => ws.closeTab(tab.id) },
        { label: t("tabs.closeOthers"), onSelect: () => ws.closeOtherTabs(tab.id) },
        { separator: true },
        { label: t("tabs.rename"), icon: <Pencil />, onSelect: () => setRenaming(true) },
        ...(tab.sessionId
          ? [
              {
                label: t("connect.openInNewWindow"),
                icon: <SquareArrowOutUpRight />,
                onSelect: () => popoutSession(tab.sessionId!, tab.title),
              },
            ]
          : []),
        ...(tab.kind === "terminal"
          ? [
              { label: t("tabs.duplicate"), icon: <Copy />, onSelect: () => ws.duplicateTab(tab.id) },
              {
                label: t("tabs.splitRight"),
                icon: <Columns2 />,
                shortcut: keysFor("splitRight"),
                onSelect: () => tab.activePaneId && ws.splitPane(tab.id, tab.activePaneId, "horizontal"),
              },
              {
                label: t("tabs.splitDown"),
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
        title={displayTitle}
        className={cn(
          "group relative flex cursor-default items-center gap-1.5 pr-1 text-fg-2 hover:bg-hover hover:text-fg [&>svg]:size-3.5",
          orientation === "vertical"
            ? "h-7 w-full rounded-md pl-2.5"
            : "h-full max-w-[220px] min-w-[120px] shrink-0 border-r border-border pl-3",
          active && (orientation === "vertical" ? "bg-selected text-fg hover:bg-selected" : "bg-bg text-fg hover:bg-bg"),
          dragOver && "bg-selected",
        )}
      >
        {active && (
          <span
            className={cn(
              "absolute bg-accent",
              orientation === "top" && "inset-x-0 top-0 h-[2px]",
              orientation === "bottom" && "inset-x-0 bottom-0 h-[2px]",
              orientation === "vertical" && "inset-y-1 left-0 w-[2px] rounded-full",
            )}
          />
        )}
        {env && (
          <span
            className={cn(
              "absolute",
              orientation === "top" && "inset-x-0 bottom-0 h-[2px]",
              orientation === "bottom" && "inset-x-0 top-0 h-[2px]",
              orientation === "vertical" && "inset-y-1 right-0 w-[2px] rounded-full",
            )}
            style={{ background: env.color }}
          />
        )}
        {iconStyle !== "classic" && tab.protocol ? (
          <SessionBadge
            protocol={tab.protocol as Protocol}
            environment={tab.environment as Environment | undefined}
            size={18}
            showEnv
          />
        ) : tab.kind === "terminal" ? (
          <SquareTerminal />
        ) : (
          VIEW_ICONS[tab.kind]
        )}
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
          <span className="min-w-0 flex-1 truncate">{displayTitle}</span>
        )}
        {status && <span aria-label={t("tabs.status", { status })} className={cn("size-1.5 shrink-0 rounded-full", STATUS_COLOR[status])} />}
        <button
          aria-label={t("tabs.closeTab", { title: displayTitle })}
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

export function TabBar({ position = "top", slim = false }: { position?: "top" | "bottom"; slim?: boolean }) {
  const t = useT();
  const { tabs, activeTabId } = useWorkspace();
  const scroller = useRef<HTMLDivElement>(null);

  return (
    <div
      className={cn(
        "flex shrink-0 items-stretch border-border bg-sidebar",
        slim ? "h-[28px]" : "h-[34px]",
        position === "top" ? "border-b" : "border-t",
      )}
    >
      <div
        ref={scroller}
        role="tablist"
        aria-label={t("tabs.open")}
        onWheel={(e) => scroller.current && (scroller.current.scrollLeft += e.deltaY)}
        className="flex min-w-0 items-stretch overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((t) => (
          <TabItem key={t.id} tab={t} active={t.id === activeTabId} orientation={position} />
        ))}
      </div>
      <NewTabButtons />
      <div data-tauri-drag-region className="flex-1" />
    </div>
  );
}

/** "+" (new local terminal) and the shell chooser. */
export function NewTabButtons() {
  const t = useT();
  const openEditor = useUi((s) => s.openEditor);
  const openBrowser = useWorkspace((s) => s.openBrowser);
  const shells = useShells();
  return (
      <div className="flex items-center px-1">
        <Tooltip content={t("tabs.newTerminal")} shortcut={keysFor("newTerminal")}>
          <button
            aria-label={t("tabs.newTerminal")}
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
            { label: t("tabs.newSshSession"), icon: <Server />, shortcut: keysFor("newSsh"), onSelect: () => openEditor({ mode: "new" }) },
            { label: t("tabs.newBrowser"), icon: <Globe />, onSelect: () => openBrowser() },
          ]}
        >
          <button aria-label={t("tabs.chooseShell")} className="rounded p-1 text-fg-2 hover:bg-hover hover:text-fg">
            <ChevronDown className="size-3.5" />
          </button>
        </DropdownMenu>
      </div>
  );
}

/** Open tabs as a vertical list (Vertical tabs layout). */
export function VerticalTabs() {
  const t = useT();
  const { tabs, activeTabId } = useWorkspace();
  return (
    <div className="px-2 pt-2">
      <div className="mb-1 flex items-center px-1 text-[0.75rem] font-medium tracking-wide text-muted uppercase">
        <span className="flex-1">{t("tabs.open")}</span>
        <NewTabButtons />
      </div>
      <div role="tablist" aria-label={t("tabs.open")} aria-orientation="vertical" className="max-h-[40vh] space-y-px overflow-y-auto">
        {tabs.map((tab) => (
          <TabItem key={tab.id} tab={tab} active={tab.id === activeTabId} orientation="vertical" />
        ))}
        {tabs.length === 0 && <p className="px-2 py-1 text-[0.82rem] text-muted">{t("tabs.noOpen")}</p>}
      </div>
    </div>
  );
}
