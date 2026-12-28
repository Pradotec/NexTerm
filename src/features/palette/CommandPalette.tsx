import { Command } from "cmdk";
import { useDock } from "@/stores/dock";
import { Dialog as D } from "radix-ui";
import {
  Folder,
  Globe,
  HardDrive,
  History,
  LayoutDashboard,
  Network,
  Plus,
  RotateCcw,
  Settings,
  ShieldCheck,
  SquareTerminal,
  Radio,
  PanelLeft,
  Maximize,
  FolderTree,
  LayoutTemplate,
  ScrollText,
  ClipboardList,
  Send,
  Zap,
  Columns2,
  Rows2,
  Grid2x2,
  Square,
  FileDown,
  ClipboardCopy,
  SquareArrowOutUpRight,
} from "lucide-react";
import { findPaneSession } from "@/features/terminal/session";
import { copyScrollback, saveScrollback } from "@/features/terminal/scrollbackActions";
import type { LayoutPreset } from "@/stores/workspace";
import { useUi } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";
import { useTerminals } from "@/stores/terminals";
import { useFolders, useSessions, useShells } from "@/hooks/useData";
import { folderPath, sessionAddress } from "@/lib/sessions";
import { ProtocolIcon } from "@/features/sessions/SessionIcon";
import { connectSession, openLocalShell, popoutSession } from "@/features/sessions/connect";
import { openSnippetSend } from "@/features/snippets/quickSend";
import { openQuickConnect } from "@/features/quickconnect/QuickConnect";
import { Kbd } from "@/components/ui/misc";
import { shortcutLabel } from "@/lib/utils";
import { windowControls } from "@/lib/window";
import { keysFor } from "@/lib/shortcuts";
import { LAYOUTS, layoutById } from "@/lib/layouts";
import { useSettings } from "@/stores/settings";
import { useT, type MessageKey } from "@/lib/i18n";

const itemClass =
  "flex h-9 cursor-default items-center gap-2.5 rounded-md px-2.5 text-fg-2 data-[selected=true]:bg-selected data-[selected=true]:text-fg [&>svg]:size-4";

export function CommandPalette() {
  const t = useT();
  const { paletteOpen, setPaletteOpen, openEditor, toggleSidebar, setSessionFilter } = useUi();
  const ws = useWorkspace();
  const sessions = useSessions();
  const folders = useFolders();
  const shells = useShells();
  const toggleSync = useTerminals((s) => s.toggleSyncInput);
  const run = (fn: () => void) => {
    setPaletteOpen(false);
    setTimeout(fn, 0);
  };
  // The focused pane session of the active terminal tab (for scrollback actions).
  const activePane = () => {
    const s = useWorkspace.getState();
    const tab = s.tabs.find((t) => t.id === s.activeTabId);
    if (tab?.kind !== "terminal" || !tab.activePaneId) return null;
    return { session: findPaneSession(tab.activePaneId), title: tab.title };
  };

  return (
    <D.Root open={paletteOpen} onOpenChange={setPaletteOpen}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <D.Content className="fixed top-[12vh] left-1/2 z-50 w-[620px] max-w-[94vw] -translate-x-1/2 overflow-hidden rounded-lg border border-border bg-sidebar shadow-2xl">
          <D.Title className="sr-only">{t("palette.globalSearch")}</D.Title>
          <D.Description className="sr-only">{t("palette.searchDescription")}</D.Description>
          <Command
            label={t("palette.globalSearch")}
            filter={(value, search, keywords) => {
              const hay = `${value} ${(keywords ?? []).join(" ")}`.toLowerCase();
              return search
                .toLowerCase()
                .split(/\s+/)
                .filter(Boolean)
                .every((t) => hay.includes(t))
                ? 1
                : 0;
            }}
          >
            <Command.Input
              autoFocus
              placeholder={t("palette.inputPlaceholder")}
              className="h-12 w-full border-b border-border bg-transparent px-4 text-[1rem] text-fg outline-none placeholder:text-muted"
            />
            <Command.List className="max-h-[420px] overflow-y-auto p-2">
              <Command.Empty className="px-3 py-6 text-center text-muted">{t("palette.noResults")}</Command.Empty>
              <Command.Group heading={t("palette.groupSessions")} className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[0.75rem] [&_[cmdk-group-heading]]:text-muted [&_[cmdk-group-heading]]:uppercase">
                {(sessions.data ?? []).map((s) => (
                  <Command.Item
                    key={s.id}
                    value={`session ${s.name} ${s.id}`}
                    keywords={[s.host, s.username ?? "", s.environment, s.protocol, ...s.tags, folderPath(folders.data ?? [], s.folderId)]}
                    onSelect={() => run(() => connectSession(s))}
                    className={itemClass}
                  >
                    <ProtocolIcon protocol={s.protocol} />
                    <span className="text-fg">{s.name}</span>
                    <span className="truncate font-mono text-[0.8rem] text-muted">{sessionAddress(s)}</span>
                    <span className="ml-auto text-[0.75rem] text-muted">{folderPath(folders.data ?? [], s.folderId)}</span>
                  </Command.Item>
                ))}
              </Command.Group>
              <Command.Group heading={t("palette.groupFolders")} className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[0.75rem] [&_[cmdk-group-heading]]:text-muted [&_[cmdk-group-heading]]:uppercase">
                {(folders.data ?? []).map((f) => (
                  <Command.Item
                    key={f.id}
                    value={`folder ${folderPath(folders.data ?? [], f.id)} ${f.id}`}
                    onSelect={() =>
                      run(() => {
                        setSessionFilter(f.name);
                        window.dispatchEvent(new Event("nexterm:focus-session-search"));
                      })
                    }
                    className={itemClass}
                  >
                    <Folder />
                    {folderPath(folders.data ?? [], f.id)}
                  </Command.Item>
                ))}
              </Command.Group>
              <Command.Group heading={t("palette.groupActions")} className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[0.75rem] [&_[cmdk-group-heading]]:text-muted [&_[cmdk-group-heading]]:uppercase">
                <Action icon={<Zap />} label={t("palette.quickConnect")} shortcut={keysFor("quickConnect")} onSelect={() => run(openQuickConnect)} />
                <Action icon={<Plus />} label={t("palette.newSsh")} shortcut={keysFor("newSsh")} onSelect={() => run(() => openEditor({ mode: "new" }))} />
                <Action icon={<Plus />} label={t("palette.newLocalSaved")} onSelect={() => run(() => openEditor({ mode: "new", protocol: "local" }))} />
                {(shells.data ?? []).map((sh) => (
                  <Action key={sh.id} icon={<SquareTerminal />} label={t("palette.openTerminal", { name: sh.name })} shortcut={sh.isDefault ? "Ctrl+T" : undefined} onSelect={() => run(() => openLocalShell(sh.id, sh.name))} />
                ))}
                <Action icon={<Globe />} label={t("palette.newBrowser")} onSelect={() => run(() => ws.openBrowser())} />
                <Action icon={<RotateCcw />} label={t("palette.reopenTab")} shortcut={keysFor("reopenTab")} onSelect={() => run(ws.reopenClosedTab)} />
                <Action
                  icon={<SquareArrowOutUpRight />}
                  label={t("connect.openInNewWindow")}
                  onSelect={() =>
                    run(() => {
                      const s = useWorkspace.getState();
                      const active = s.tabs.find((tab) => tab.id === s.activeTabId);
                      if (active?.sessionId) popoutSession(active.sessionId, active.title);
                    })
                  }
                />
                <Action icon={<Send />} label={t("snippets.sendTitle")} onSelect={() => run(() => openSnippetSend())} />
                <Action icon={<Radio />} label={t("palette.toggleSync")} shortcut={keysFor("syncInput")} onSelect={() => run(toggleSync)} />
                {(["columns", "rows", "grid", "single"] as LayoutPreset[]).map((p) => (
                  <Action
                    key={p}
                    icon={p === "columns" ? <Columns2 /> : p === "rows" ? <Rows2 /> : p === "grid" ? <Grid2x2 /> : <Square />}
                    label={t(`preset.${p}` as MessageKey)}
                    onSelect={() =>
                      run(() => {
                        const s = useWorkspace.getState();
                        const active = s.tabs.find((tab) => tab.id === s.activeTabId);
                        if (active?.kind === "terminal") s.applyLayoutPreset(active.id, p);
                      })
                    }
                  />
                ))}
                <Action
                  icon={<FileDown />}
                  label={t("term.saveScrollback")}
                  onSelect={() =>
                    run(() => {
                      const p = activePane();
                      if (p?.session) saveScrollback(p.session, p.title);
                    })
                  }
                />
                <Action
                  icon={<ClipboardCopy />}
                  label={t("term.copyAll")}
                  onSelect={() =>
                    run(() => {
                      const p = activePane();
                      if (p?.session) copyScrollback(p.session);
                    })
                  }
                />
                <Action
                  icon={<FolderTree />}
                  label={t("palette.toggleSftp")}
                  shortcut={keysFor("sftpPanel")}
                  onSelect={() => run(() => useDock.getState().toggle("files"))}
                />
                <Action icon={<PanelLeft />} label={t("palette.toggleSidebar")} shortcut={keysFor("toggleSidebar")} onSelect={() => run(toggleSidebar)} />
                <Action
                  icon={<LayoutTemplate />}
                  label={t("palette.resetPanels")}
                  onSelect={() => run(() => useDock.getState().reset(layoutById(useSettings.getState().values["appearance.layout"])))}
                />
                {LAYOUTS.map((l) => (
                  <Action
                    key={l.id}
                    icon={<LayoutTemplate />}
                    label={t("palette.layout", { name: l.name })}
                    onSelect={() =>
                      run(() => {
                        useDock.getState().reset(l);
                        void useSettings.getState().update({ "appearance.layout": l.id });
                      })
                    }
                  />
                ))}
                <Action icon={<Maximize />} label={t("palette.toggleFullscreen")} shortcut={keysFor("fullscreen")} onSelect={() => run(() => windowControls.toggleFullscreen())} />
                <Action icon={<LayoutDashboard />} label={t("palette.goDashboard")} onSelect={() => run(() => ws.openView("dashboard"))} />
                <Action icon={<HardDrive />} label={t("palette.goMounts")} onSelect={() => run(() => ws.openView("mounts"))} />
                <Action icon={<Network />} label={t("palette.goNetwork")} onSelect={() => run(() => ws.openView("network-tools"))} />
                <Action icon={<ScrollText />} label={t("palette.goSnippets")} onSelect={() => run(() => ws.openView("snippets"))} />
                <Action icon={<History />} label={t("palette.goHistory")} onSelect={() => run(() => ws.openView("history"))} />
                <Action icon={<ClipboardList />} label={t("palette.goAudit")} onSelect={() => run(() => ws.openView("audit"))} />
                <Action icon={<ShieldCheck />} label={t("palette.goVault")} onSelect={() => run(() => ws.openView("vault"))} />
                <Action icon={<Settings />} label={t("palette.openSettings")} shortcut={keysFor("settings")} onSelect={() => run(() => ws.openView("settings"))} />
              </Command.Group>
            </Command.List>
          </Command>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

function Action({ icon, label, shortcut, onSelect }: { icon: React.ReactNode; label: string; shortcut?: string; onSelect: () => void }) {
  return (
    <Command.Item value={`action ${label}`} onSelect={onSelect} className={itemClass}>
      {icon}
      <span className="flex-1 text-fg">{label}</span>
      {shortcut && <Kbd>{shortcutLabel(shortcut)}</Kbd>}
    </Command.Item>
  );
}
