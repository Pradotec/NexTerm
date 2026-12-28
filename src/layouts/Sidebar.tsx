import { useEffect, useRef, useState } from "react";
import {
  FileCode2,
  Rows3,
  ScrollText,
  ClipboardList,
  ArrowDownAZ,
  Clock,
  Download,
  FolderPlus,
  HardDrive,
  History,
  KeyRound,
  LayoutDashboard,
  Network,
  Plus,
  Search,
  Settings as SettingsIcon,
  ShieldCheck,
  SquareTerminal,
  Star,
  Upload,
  Workflow,
  Waypoints,
  Server,
  X,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useShallow } from "zustand/react/shallow";
import { toast } from "sonner";
import { useUi, type SidebarSection } from "@/stores/ui";
import { useWorkspace, type SingletonKind } from "@/stores/workspace";
import { qk, useCreateFolder, useFolders, useInvalidateSessions, useSessions } from "@/hooks/useData";
import { api } from "@/lib/ipc";
import { cn } from "@/lib/utils";
import { Tooltip } from "@/components/ui/misc";
import { DropdownMenu } from "@/components/ui/menu";
import { SessionTree } from "@/features/sessions/SessionTree";
import { SshConfigImportDialog } from "@/features/sessions/SshConfigImport";
import { MobaXtermImportDialog } from "@/features/sessions/MobaXtermImport";
import { PuttyImportDialog } from "@/features/sessions/PuttyImport";
import { openLocalShell } from "@/features/sessions/connect";
import { pickOpenJson, pickSaveJson } from "@/lib/dialogs";
import { errorMessage } from "@/lib/errors";
import type { SortKey } from "@/lib/sessions";
import { keysFor } from "@/lib/shortcuts";
import { LAYOUTS, type LayoutDef } from "@/lib/layouts";
import { VerticalTabs } from "@/layouts/TabBar";
import { useT, type MessageKey } from "@/lib/i18n";

const NAV: { kind: SingletonKind; labelKey: MessageKey; icon: React.ReactNode }[] = [
  { kind: "dashboard", labelKey: "view.dashboard", icon: <LayoutDashboard /> },
  { kind: "ssh-keys", labelKey: "view.ssh-keys", icon: <KeyRound /> },
  { kind: "tunnels", labelKey: "view.tunnels", icon: <Waypoints /> },
  { kind: "mounts", labelKey: "view.mounts", icon: <HardDrive /> },
  { kind: "multi-exec", labelKey: "view.multi-exec", icon: <Rows3 /> },
  { kind: "macros", labelKey: "view.macros", icon: <Workflow /> },
  { kind: "snippets", labelKey: "view.snippets", icon: <ScrollText /> },
  { kind: "network-tools", labelKey: "view.network-tools", icon: <Network /> },
  { kind: "history", labelKey: "view.history", icon: <History /> },
  { kind: "audit", labelKey: "view.audit", icon: <ClipboardList /> },
  { kind: "vault", labelKey: "view.vault", icon: <ShieldCheck /> },
];

function RailButton({
  label,
  icon,
  active,
  onClick,
  shortcut,
}: {
  label: string;
  icon: React.ReactNode;
  active?: boolean;
  onClick: () => void;
  shortcut?: string;
}) {
  return (
    <Tooltip content={label} side="right" shortcut={shortcut}>
      <button
        aria-label={label}
        onClick={onClick}
        className={cn(
          "flex size-8 items-center justify-center rounded-md text-fg-2 hover:bg-hover hover:text-fg [&_svg]:size-[17px]",
          active && "bg-selected text-accent",
        )}
      >
        {icon}
      </button>
    </Tooltip>
  );
}

export function Sidebar({
  layout = LAYOUTS[0],
  mode = "docked",
  side = "left",
}: {
  layout?: LayoutDef;
  /** "docked": the full panel, sized by its dock. "rail": icons only (collapsed sidebar or Focus layout). */
  mode?: "docked" | "rail";
  side?: "left" | "right";
}) {
  const t = useT();
  // Narrow subscriptions: the sidebar only needs these ui fields and, from the
  // workspace, the active tab's *kind* (to highlight the current view) and a few
  // stable actions — not the whole tab list, so opening/closing/editing tabs
  // doesn't re-render the sidebar.
  const ui = useUi(
    useShallow((s) => ({
      setSidebarPeek: s.setSidebarPeek,
      setSidebarCollapsed: s.setSidebarCollapsed,
      sidebarCollapsed: s.sidebarCollapsed,
      sidebarPeek: s.sidebarPeek,
      sidebarWidth: s.sidebarWidth,
      sessionFilter: s.sessionFilter,
      setSessionFilter: s.setSessionFilter,
      openEditor: s.openEditor,
      setSidebarSection: s.setSidebarSection,
      sidebarSection: s.sidebarSection,
      selectedSessionIds: s.selectedSessionIds,
      setSelection: s.setSelection,
    })),
  );
  const openView = useWorkspace((s) => s.openView);
  const activeTabId = useWorkspace((s) => s.activeTabId);
  const activeKind = useWorkspace((s) => s.tabs.find((t) => t.id === s.activeTabId)?.kind);
  const sessions = useSessions();
  const folders = useFolders();
  const recent = useQuery({ queryKey: qk.recent, queryFn: () => api.recentSessions(30) });
  const createFolder = useCreateFolder();
  const invalidate = useInvalidateSessions();
  const [sort, setSort] = useState<SortKey>("manual");
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const focus = () => {
      if (layout.sidebarMode === "rail") ui.setSidebarPeek(true);
      else if (ui.sidebarCollapsed) ui.setSidebarCollapsed(false);
      setTimeout(() => searchRef.current?.focus(), 0);
    };
    window.addEventListener("nexterm:focus-session-search", focus);
    return () => window.removeEventListener("nexterm:focus-session-search", focus);
  }, [ui, layout.sidebarMode]);

  // The overlay closes once something is opened from it.
  const setPeek = ui.setSidebarPeek;
  useEffect(() => setPeek(false), [activeTabId, setPeek]);
  useEffect(() => {
    if (!ui.sidebarPeek) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setPeek(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ui.sidebarPeek, setPeek]);
  const [pane, setPane] = useState<"sessions" | "tools">("sessions");
  const right = side === "right";

  const exportAll = async () => {
    const path = await pickSaveJson("nexterm-sessions.json");
    if (!path) return;
    try {
      const n = await api.exportSessions(path);
      toast.success(t("sidebar.exportedSessions", { count: n }), { description: t("sidebar.exportNoSecrets") });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const [sshImportOpen, setSshImportOpen] = useState(false);
  const [mobaImportOpen, setMobaImportOpen] = useState(false);
  const [puttyImportOpen, setPuttyImportOpen] = useState(false);
  const exportSshConfig = async () => {
    const { pickSavePath } = await import("@/lib/dialogs");
    const path = await pickSavePath("config", "Export SSH sessions as an OpenSSH config");
    if (!path) return;
    try {
      const n = await api.sshConfigExport(path);
      toast.success(t("sidebar.exportedSshSessions", { count: n }), { description: t("sidebar.exportNoSshSecrets") });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const importFile = async () => {
    const path = await pickOpenJson();
    if (!path) return;
    try {
      const r = await api.importSessions(path);
      invalidate();
      toast.success(t("sidebar.importedSessions", { sessions: r.sessions, folders: r.folders }), {
        description: r.skipped.length ? t("sidebar.importedSkipped", { items: r.skipped.slice(0, 3).join("; ") }) : undefined,
      });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const railOnly = layout.sidebarMode === "rail";
  const sections: { id: SidebarSection; label: string; icon: React.ReactNode }[] = [
    { id: "all", label: t("sidebar.all"), icon: <Server className="size-3.5" /> },
    { id: "favorites", label: t("sidebar.favorites"), icon: <Star className="size-3.5" /> },
    { id: "recent", label: t("sidebar.recent"), icon: <Clock className="size-3.5" /> },
  ];

  if (mode === "rail") {
    return (
      <div className="relative flex shrink-0">
      <nav
        aria-label={t("sidebar.name")}
        className={cn("relative z-40 flex w-12 shrink-0 flex-col items-center gap-1 border-border bg-sidebar py-2", right ? "border-l" : "border-r")}
      >
        <RailButton
          label={t("sidebar.sessions")}
          icon={<Server />}
          active={railOnly && ui.sidebarPeek}
          onClick={() => (railOnly ? ui.setSidebarPeek(!ui.sidebarPeek) : ui.setSidebarCollapsed(false))}
        />
        <RailButton label={t("sidebar.newTerminal")} icon={<SquareTerminal />} shortcut={keysFor("newTerminal")} onClick={() => openLocalShell()} />
        <div className="my-1 h-px w-6 bg-border" />
        {NAV.map((n) => (
          <RailButton key={n.kind} label={t(n.labelKey)} icon={n.icon} active={activeKind === n.kind} onClick={() => openView(n.kind)} />
        ))}
        <div className="flex-1" />
        <RailButton label={t("view.settings")} icon={<SettingsIcon />} active={activeKind === "settings"} onClick={() => openView("settings")} />
      </nav>
      {railOnly && ui.sidebarPeek && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => ui.setSidebarPeek(false)} aria-hidden />
          <div
            role="dialog"
            aria-label={t("sidebar.sessionsPanel")}
            className={cn(
              "absolute top-0 bottom-0 z-40 flex flex-col border-border bg-sidebar shadow-2xl",
              right ? "right-12 border-l" : "left-12 border-r",
            )}
            style={{ width: ui.sidebarWidth }}
          >
            {body(false)}
          </div>
        </>
      )}
      <SshConfigImportDialog open={sshImportOpen} onOpenChange={setSshImportOpen} />
      <MobaXtermImportDialog open={mobaImportOpen} onOpenChange={setMobaImportOpen} />
      <PuttyImportDialog open={puttyImportOpen} onOpenChange={setPuttyImportOpen} />
      </div>
    );
  }


  return (
    <nav aria-label={t("sidebar.name")} className={cn("flex h-full w-full bg-sidebar", right && "flex-row-reverse")}>
      {layout.sideTabs && (
        <div
          role="tablist"
          aria-label={t("sidebar.panes")}
          aria-orientation="vertical"
          className={cn("flex w-7 shrink-0 flex-col gap-1 border-border bg-bg py-2", right ? "border-l" : "border-r")}
        >
          {(["sessions", "tools"] as const).map((p) => (
            <button
              key={p}
              role="tab"
              aria-selected={pane === p}
              onClick={() => setPane(p)}
              className={cn(
                "flex items-center justify-center gap-1.5 py-2.5 text-[0.75rem] font-medium text-fg-2 [writing-mode:vertical-rl] hover:text-fg",
                !right && "rotate-180",
                pane === p && "bg-selected text-fg",
              )}
            >
              {p === "sessions" ? t("sidebar.sessions") : t("sidebar.tools")}
            </button>
          ))}
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">{body(true)}</div>
      <SshConfigImportDialog open={sshImportOpen} onOpenChange={setSshImportOpen} />
      <MobaXtermImportDialog open={mobaImportOpen} onOpenChange={setMobaImportOpen} />
      <PuttyImportDialog open={puttyImportOpen} onOpenChange={setPuttyImportOpen} />
    </nav>
  );

  function body(docked: boolean) {
    const tools = layout.sideTabs && docked && pane === "tools";
    if (tools)
      return (
        <div className="space-y-0.5 overflow-y-auto px-2 py-2">
          {NAV.map((n) => (
            <NavItem key={n.kind} kind={n.kind} label={t(n.labelKey)} icon={n.icon} active={activeKind === n.kind} onClick={() => openView(n.kind)} />
          ))}
          <NavItem kind="settings" label={t("view.settings")} icon={<SettingsIcon />} active={activeKind === "settings"} onClick={() => openView("settings")} />
        </div>
      );
    return (
      <>
      {layout.tabs === "sidebar" && <VerticalTabs />}
      <div className="space-y-0.5 px-2 pt-2">
        {NAV.slice(0, 1).map((n) => (
          <NavItem key={n.kind} kind={n.kind} label={t(n.labelKey)} icon={n.icon} active={activeKind === n.kind} onClick={() => openView(n.kind)} />
        ))}
      </div>

      <div className="mt-2 flex items-center gap-1 px-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted" />
          <input
            ref={searchRef}
            value={ui.sessionFilter}
            onChange={(e) => ui.setSessionFilter(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && ui.setSessionFilter("")}
            placeholder={t("sidebar.filterPlaceholder")}
            aria-label={t("sidebar.filterSessions")}
            spellCheck={false}
            className="h-7 w-full rounded-md border border-border bg-secondary pr-6 pl-7 text-[0.85rem] text-fg placeholder:text-muted focus:border-accent focus:outline-none"
          />
          {ui.sessionFilter && (
            <button
              aria-label={t("sidebar.clearFilter")}
              onClick={() => ui.setSessionFilter("")}
              className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted hover:text-fg"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
        <Tooltip content={t("sidebar.newSession")} shortcut={keysFor("newSsh")}>
          <button
            aria-label={t("sidebar.newSession")}
            onClick={() => ui.openEditor({ mode: "new" })}
            className="flex size-7 items-center justify-center rounded-md bg-accent text-white hover:brightness-110"
          >
            <Plus className="size-4" />
          </button>
        </Tooltip>
      </div>

      <div className="mt-2 flex items-center gap-0.5 px-2">
        {sections.map((s) => (
          <button
            key={s.id}
            onClick={() => ui.setSidebarSection(s.id)}
            className={cn(
              "flex h-6 items-center gap-1 rounded px-2 text-[0.82rem] text-fg-2 hover:bg-hover hover:text-fg",
              ui.sidebarSection === s.id && "bg-selected text-fg",
            )}
          >
            {s.icon}
            {s.label}
          </button>
        ))}
        <div className="flex-1" />
        <Tooltip content={t("sidebar.newFolder")}>
          <button
            aria-label={t("sidebar.newFolder")}
            onClick={() => createFolder.mutate({ name: t("sidebar.newFolderName"), parentId: null })}
            className="rounded p-1 text-fg-2 hover:bg-hover hover:text-fg"
          >
            <FolderPlus className="size-3.5" />
          </button>
        </Tooltip>
        <DropdownMenu
          align="end"
          entries={[
            { label: t("sidebar.sortManual"), onSelect: () => setSort("manual"), icon: sort === "manual" ? <span>✓</span> : <span /> },
            { label: t("sidebar.sortName"), onSelect: () => setSort("name"), icon: sort === "name" ? <span>✓</span> : <span /> },
            { label: t("sidebar.sortHost"), onSelect: () => setSort("host"), icon: sort === "host" ? <span>✓</span> : <span /> },
            { label: t("sidebar.sortRecent"), onSelect: () => setSort("recent"), icon: sort === "recent" ? <span>✓</span> : <span /> },
            { separator: true },
            { label: t("sidebar.importSessions"), icon: <Download />, onSelect: importFile },
            { label: t("sidebar.exportSessions"), icon: <Upload />, onSelect: exportAll },
            { separator: true },
            { label: t("sidebar.importSshConfig"), icon: <FileCode2 />, onSelect: () => setSshImportOpen(true) },
            { label: t("sidebar.importMoba"), icon: <FileCode2 />, onSelect: () => setMobaImportOpen(true) },
            { label: t("sidebar.importPutty"), icon: <FileCode2 />, onSelect: () => setPuttyImportOpen(true) },
            { label: t("sidebar.exportSshConfig"), icon: <FileCode2 />, onSelect: exportSshConfig },
          ]}
        >
          <button aria-label={t("sidebar.sortImportExport")} className="rounded p-1 text-fg-2 hover:bg-hover hover:text-fg">
            <ArrowDownAZ className="size-3.5" />
          </button>
        </DropdownMenu>
      </div>

      <div className="mt-1 min-h-0 flex-1 overflow-y-auto px-1.5 pt-1">
        {sessions.isLoading || folders.isLoading ? (
          <p className="px-3 py-4 text-muted">{t("sidebar.loading")}</p>
        ) : sessions.isError ? (
          <p className="px-3 py-4 text-error">{errorMessage(sessions.error)}</p>
        ) : (
          <SessionTree
            sessions={sessions.data ?? []}
            folders={folders.data ?? []}
            mode={ui.sidebarSection}
            sort={sort}
            recentIds={(recent.data ?? []).map((s) => s.id)}
          />
        )}
      </div>

      {ui.selectedSessionIds.length > 1 && (
        <div className="border-t border-border px-3 py-1.5 text-[0.8rem] text-fg-2">
          {t("sidebar.selectedCount", { count: ui.selectedSessionIds.length })} ·{" "}
          <button className="text-accent hover:underline" onClick={() => ui.setSelection([])}>
            {t("sidebar.clearSelection")}
          </button>
        </div>
      )}

      {!layout.sideTabs && docked && (
        <div className="space-y-0.5 border-t border-border px-2 py-2">
          {NAV.slice(1).map((n) => (
            <NavItem key={n.kind} kind={n.kind} label={t(n.labelKey)} icon={n.icon} active={activeKind === n.kind} onClick={() => openView(n.kind)} />
          ))}
          <NavItem kind="settings" label={t("view.settings")} icon={<SettingsIcon />} active={activeKind === "settings"} onClick={() => openView("settings")} />
        </div>
      )}
      </>
    );
  }
}

function NavItem({
  label,
  icon,
  active,
  onClick,
}: {
  kind: string;
  label: string;
  icon: React.ReactNode;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-fg-2 hover:bg-hover hover:text-fg [&_svg]:size-4",
        active && "bg-selected text-fg [&_svg]:text-accent",
      )}
    >
      {icon}
      <span className="flex-1 truncate">{label}</span>
    </button>
  );
}
