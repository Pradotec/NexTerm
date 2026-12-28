import { useEffect } from "react";
import { VaultUnlockHost } from "@/features/vault/VaultUnlock";
import { Toaster } from "sonner";
import { TitleBar } from "@/layouts/TitleBar";
import { TabBar } from "@/layouts/TabBar";
import { StatusBar } from "@/layouts/StatusBar";
import { TooltipProvider } from "@/components/ui/misc";
import { useWorkspace } from "@/stores/workspace";
import { applyAppearance, useSettings } from "@/stores/settings";
import { useGlobalShortcuts } from "@/hooks/useGlobalShortcuts";
import { useLayoutPersistence } from "@/hooks/useLayoutPersistence";
import { Home } from "@/features/home/Home";
import { TerminalWorkspace } from "@/features/terminal/TerminalWorkspace";
import { SettingsView } from "@/features/settings/SettingsView";
import { HistoryView } from "@/features/history/HistoryView";
import { VaultView } from "@/features/vault/VaultView";
import { SessionEditor } from "@/features/sessions/SessionEditor";
import { CommandPalette } from "@/features/palette/CommandPalette";
import { QuickConnectHost } from "@/features/quickconnect/QuickConnect";
import { SftpView } from "@/features/sftp/SftpView";
import { EditorView } from "@/features/editor/EditorView";
import { SshKeysView } from "@/features/ssh-keys/SshKeysView";
import { TunnelsView } from "@/features/tunnels/TunnelsView";
import { MountsView } from "@/features/mounts/MountsView";
import { MultiExecView } from "@/features/multi-exec/MultiExecView";
import { MacrosView } from "@/features/macros/MacrosView";
import { MacroShortcutHost } from "@/features/macros/MacroShortcuts";
import { SnippetsView } from "@/features/snippets/SnippetsView";
import { SnippetQuickSendHost } from "@/features/snippets/quickSend";
import { RemoteDesktopView } from "@/features/remote-desktop/RemoteDesktopView";
import { MonitorView } from "@/features/monitoring/MonitorView";
import { NetworkToolsView } from "@/features/network/NetworkToolsView";
import { BrowserView } from "@/features/browser/BrowserView";
import { PromptHost } from "@/components/ui/prompt";
import { SshPromptHost } from "@/features/connect/auth";
import { EmptyState } from "@/components/ui/misc";
import { Button } from "@/components/ui/button";
import { openLocalShell } from "@/features/sessions/connect";
import { SquareTerminal } from "lucide-react";
import type { Tab } from "@/stores/workspace";
import { CrashNotice, ViewErrorBoundary } from "@/features/maintenance/Maintenance";
import { prefersDarkScheme, resolveDesign } from "@/lib/themes";
import { Ribbon } from "@/layouts/Ribbon";
import { DockArea } from "@/layouts/dock/DockArea";
import { FilesHost } from "@/layouts/dock/FilesDock";
import { useDock } from "@/stores/dock";
import { layoutById } from "@/lib/layouts";
import { useI18n, useT } from "@/lib/i18n";

function TabContent({ tab, visible }: { tab: Tab; visible: boolean }) {
  switch (tab.kind) {
    case "dashboard":
      return <Home />;
    case "terminal":
      return <TerminalWorkspace tab={tab} visible={visible} />;
    case "settings":
      return <SettingsView />;
    case "history":
      return <HistoryView />;
    case "vault":
      return <VaultView />;
    case "sftp":
      return <SftpView tab={tab} />;
    case "editor":
      return <EditorView tab={tab} visible={visible} />;
    case "ssh-keys":
      return <SshKeysView />;
    case "tunnels":
      return <TunnelsView />;
    case "mounts":
      return <MountsView />;
    case "multi-exec":
      return <MultiExecView />;
    case "macros":
      return <MacrosView />;
    case "snippets":
      return <SnippetsView />;
    case "remote-desktop":
      return <RemoteDesktopView tab={tab} />;
    case "monitor":
      return <MonitorView tab={tab} />;
    case "network-tools":
      return <NetworkToolsView />;
    case "browser":
      return <BrowserView tab={tab} />;
    default:
      return null;
  }
}

export default function App() {
  const { tabs, activeTabId } = useWorkspace();
  const settings = useSettings((s) => s.values);
  const layout = layoutById(settings["appearance.layout"]);
  const loaded = useSettings((s) => s.loaded);
  const language = settings["appearance.language"];
  const t = useT();

  useEffect(() => {
    useI18n.getState().setLanguage(language);
  }, [language]);

  useEffect(() => {
    if (!useDock.getState().custom) useDock.getState().reset(layout);
  }, [layout]);

  useGlobalShortcuts();
  useLayoutPersistence(loaded);

  useEffect(() => {
    useSettings.getState().load().catch(() => useSettings.setState({ loaded: true }));
  }, []);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => applyAppearance(settings, mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [settings]);

  // Block the webview's default context menu & reload shortcuts: this is a desktop app.
  useEffect(() => {
    const onContext = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (!t.closest("input, textarea, [data-selectable]")) e.preventDefault();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F5" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r" && !e.shiftKey)) {
        if (!(e.target as HTMLElement)?.closest(".xterm")) e.preventDefault();
      }
    };
    window.addEventListener("contextmenu", onContext);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("contextmenu", onContext);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <TooltipProvider>
      <div className="flex h-full flex-col">
        <TitleBar />
        {layout.ribbon && <Ribbon />}
        <DockArea layout={layout}>
          <main className="flex h-full min-w-0 flex-col">
            {layout.tabs === "top" && <TabBar slim={layout.id === "focus"} />}
            <div className="relative min-h-0 flex-1">
              {tabs.length === 0 && (
                <EmptyState
                  icon={<SquareTerminal />}
                  title={t("app.noOpenTabs")}
                  action={
                    <Button onClick={() => openLocalShell()}>
                      <SquareTerminal /> {t("app.openTerminal")}
                    </Button>
                  }
                >
                  {t("app.emptyHint")}
                </EmptyState>
              )}
              {tabs.map((t) => {
                const visible = t.id === activeTabId;
                return (
                  <div
                    key={t.id}
                    role="tabpanel"
                    aria-hidden={!visible}
                    className="absolute inset-0"
                    style={{ visibility: visible ? "visible" : "hidden", zIndex: visible ? 1 : 0 }}
                  >
                    <ViewErrorBoundary name={t.kind}>
                      <TabContent tab={t} visible={visible} />
                    </ViewErrorBoundary>
                  </div>
                );
              })}
            </div>
            {layout.tabs === "bottom" && <TabBar position="bottom" />}
          </main>
        </DockArea>
        <FilesHost />
        {layout.statusBar && <StatusBar />}
      </div>
      <SessionEditor />
      <CommandPalette />
      <QuickConnectHost />
      <PromptHost />
      <SshPromptHost />
      <MacroShortcutHost />
      <SnippetQuickSendHost />
      <CrashNotice />
      <VaultUnlockHost />
      <Toaster
        theme={resolveDesign(settings["appearance.theme"], settings["appearance.followSystem"], prefersDarkScheme()).mode}
        position="bottom-right"
        toastOptions={{ style: { background: "var(--nx-panel)", border: "1px solid var(--nx-border)", color: "var(--nx-text)" } }}
      />
    </TooltipProvider>
  );
}
