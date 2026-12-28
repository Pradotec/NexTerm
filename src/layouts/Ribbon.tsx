import {
  Columns2,
  FolderTree,
  Grid2x2,
  History,
  KeyRound,
  LayoutDashboard,
  Network,
  PanelRight,
  Radio,
  Rows2,
  Rows3,
  Server,
  Settings,
  ShieldCheck,
  Square,
  SquareTerminal,
  Waypoints,
  Workflow,
} from "lucide-react";
import { useDock } from "@/stores/dock";
import { useUi } from "@/stores/ui";
import { useWorkspace, type SingletonKind } from "@/stores/workspace";
import { useTerminals } from "@/stores/terminals";
import { DropdownMenu } from "@/components/ui/menu";
import { openLocalShell } from "@/features/sessions/connect";
import { keysFor, type ShortcutId } from "@/lib/shortcuts";
import { cn, shortcutLabel } from "@/lib/utils";
import { useT } from "@/lib/i18n";

function RibbonButton({
  label,
  icon,
  onClick,
  active,
  disabled,
  shortcut,
}: {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  shortcut?: ShortcutId;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      title={shortcut ? `${label} (${shortcutLabel(keysFor(shortcut))})` : label}
      className={cn(
        "flex h-[50px] min-w-[58px] flex-col items-center justify-center gap-1 rounded px-1.5 text-[0.72rem] text-fg-2 hover:bg-hover hover:text-fg disabled:opacity-40 disabled:hover:bg-transparent [&_svg]:size-[20px]",
        active && "bg-selected text-fg [&_svg]:text-accent",
      )}
    >
      {icon}
      <span className="leading-none">{label}</span>
    </button>
  );
}

const Sep = () => <div className="mx-1 h-9 w-px bg-border" />;

/** Classic layout: a MobaXterm-like ribbon of large labelled buttons. */
export function Ribbon() {
  const t = useT();
  const openEditor = useUi((s) => s.openEditor);
  const rightPanelOpen = useDock((s) => !s.docks.hidden.includes("details"));
  const filesOpen = useDock((s) => !s.docks.hidden.includes("files"));
  const toggleDock = useDock((s) => s.toggle);
  const ws = useWorkspace();
  const sync = useTerminals((s) => s.syncInput);
  const toggleSync = useTerminals((s) => s.toggleSyncInput);
  const active = ws.tabs.find((t) => t.id === ws.activeTabId);
  const activeKind = active?.kind;
  const view = (kind: SingletonKind) => () => ws.openView(kind);
  const isTerminal = active?.kind === "terminal" && !!active.activePaneId;

  return (
    <div role="toolbar" aria-label={t("ribbon.name")} className="flex h-[58px] shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border bg-sidebar px-2 [scrollbar-width:none]">
      <RibbonButton label={t("ribbon.session")} icon={<Server />} shortcut="newSsh" onClick={() => openEditor({ mode: "new" })} />
      <RibbonButton label={t("ribbon.terminal")} icon={<SquareTerminal />} shortcut="newTerminal" onClick={() => openLocalShell()} />
      <RibbonButton
        label={t("ribbon.split")}
        icon={<Columns2 />}
        shortcut="splitRight"
        disabled={!isTerminal}
        onClick={() => active?.activePaneId && ws.splitPane(active.id, active.activePaneId, "horizontal")}
      />
      <DropdownMenu
        entries={[
          { label: t("preset.columns"), icon: <Columns2 />, onSelect: () => active && ws.applyLayoutPreset(active.id, "columns") },
          { label: t("preset.rows"), icon: <Rows2 />, onSelect: () => active && ws.applyLayoutPreset(active.id, "rows") },
          { label: t("preset.grid"), icon: <Grid2x2 />, onSelect: () => active && ws.applyLayoutPreset(active.id, "grid") },
          { separator: true },
          { label: t("preset.single"), icon: <Square />, onSelect: () => active && ws.applyLayoutPreset(active.id, "single") },
        ]}
      >
        <button
          type="button"
          disabled={!isTerminal}
          title={t("preset.menu")}
          className="flex h-[50px] min-w-[58px] flex-col items-center justify-center gap-1 rounded px-1.5 text-[0.72rem] text-fg-2 hover:bg-hover hover:text-fg disabled:opacity-40 disabled:hover:bg-transparent [&_svg]:size-[20px]"
        >
          <Grid2x2 />
          <span className="leading-none">{t("ribbon.layout")}</span>
        </button>
      </DropdownMenu>
      <RibbonButton label={t("ribbon.files")} icon={<FolderTree />} shortcut="sftpPanel" active={filesOpen} onClick={() => toggleDock("files")} />
      <RibbonButton label={t("ribbon.syncInput")} icon={<Radio />} shortcut="syncInput" active={sync} onClick={toggleSync} />
      <Sep />
      <RibbonButton label={t("ribbon.multiExec")} icon={<Rows3 />} active={activeKind === "multi-exec"} onClick={view("multi-exec")} />
      <RibbonButton label={t("ribbon.tunneling")} icon={<Waypoints />} active={activeKind === "tunnels"} onClick={view("tunnels")} />
      <RibbonButton label={t("ribbon.macros")} icon={<Workflow />} active={activeKind === "macros"} onClick={view("macros")} />
      <RibbonButton label={t("ribbon.network")} icon={<Network />} active={activeKind === "network-tools"} onClick={view("network-tools")} />
      <RibbonButton label={t("ribbon.keys")} icon={<KeyRound />} active={activeKind === "ssh-keys"} onClick={view("ssh-keys")} />
      <RibbonButton label={t("ribbon.vault")} icon={<ShieldCheck />} active={activeKind === "vault"} onClick={view("vault")} />
      <Sep />
      <RibbonButton label={t("ribbon.dashboard")} icon={<LayoutDashboard />} active={activeKind === "dashboard"} onClick={view("dashboard")} />
      <RibbonButton label={t("ribbon.history")} icon={<History />} active={activeKind === "history"} onClick={view("history")} />
      <div className="flex-1" />
      <RibbonButton label={t("ribbon.details")} icon={<PanelRight />} shortcut="toggleRightPanel" active={rightPanelOpen} onClick={() => toggleDock("details")} />
      <RibbonButton label={t("ribbon.settings")} icon={<Settings />} shortcut="settings" active={activeKind === "settings"} onClick={view("settings")} />
    </div>
  );
}
