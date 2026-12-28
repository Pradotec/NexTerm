import { lazy, Suspense, useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import { Loader2 } from "lucide-react";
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
// The terminal workspace is the hot path: it stays eagerly imported and mounted
// so switching to/from a terminal tab never shows a loading fallback.
import { TerminalWorkspace } from "@/features/terminal/TerminalWorkspace";
// EditorView is a thin wrapper that already lazy-loads Monaco (CodeEditor) itself.
import { EditorView } from "@/features/editor/EditorView";
import { SessionEditor } from "@/features/sessions/SessionEditor";
import { CommandPalette } from "@/features/palette/CommandPalette";
import { QuickConnectHost } from "@/features/quickconnect/QuickConnect";
import { MacroShortcutHost } from "@/features/macros/MacroShortcuts";
import { SnippetQuickSendHost } from "@/features/snippets/quickSend";
import { PromptHost } from "@/components/ui/prompt";
import { SshPromptHost } from "@/features/connect/auth";
import { EmptyState } from "@/components/ui/misc";
import { LiveRegion } from "@/components/ui/live";
import { Button } from "@/components/ui/button";
import { openLocalShell } from "@/features/sessions/connect";
import { SquareTerminal } from "lucide-react";
import { CrashNotice, ViewErrorBoundary } from "@/features/maintenance/Maintenance";
import { OnboardingHost, WhatsNewHost } from "@/features/onboarding/Onboarding";
import { prefersDarkScheme, resolveDesign } from "@/lib/themes";
import { Ribbon } from "@/layouts/Ribbon";
import { DockArea } from "@/layouts/dock/DockArea";
import { FilesHost } from "@/layouts/dock/FilesDock";
import { useDock } from "@/stores/dock";
import { layoutById } from "@/lib/layouts";
import { useI18n, useT } from "@/lib/i18n";

// Route-split the non-terminal views: each becomes its own JS chunk, loaded only
// when a tab of that kind is first opened. This keeps the main bundle small
// (the terminal hot path and its dependencies load up-front, everything else on
// demand). Each is a single shared lazy const so a view is only ever split once.
const Home = lazy(() => import("@/features/home/Home").then((m) => ({ default: m.Home })));
const SettingsView = lazy(() => import("@/features/settings/SettingsView").then((m) => ({ default: m.SettingsView })));
const HistoryView = lazy(() => import("@/features/history/HistoryView").then((m) => ({ default: m.HistoryView })));
const AuditView = lazy(() => import("@/features/audit/AuditView").then((m) => ({ default: m.AuditView })));
const VaultView = lazy(() => import("@/features/vault/VaultView").then((m) => ({ default: m.VaultView })));
const SftpView = lazy(() => import("@/features/sftp/SftpView").then((m) => ({ default: m.SftpView })));
const SshKeysView = lazy(() => import("@/features/ssh-keys/SshKeysView").then((m) => ({ default: m.SshKeysView })));
const TunnelsView = lazy(() => import("@/features/tunnels/TunnelsView").then((m) => ({ default: m.TunnelsView })));
const MountsView = lazy(() => import("@/features/mounts/MountsView").then((m) => ({ default: m.MountsView })));
const MultiExecView = lazy(() =>
  import("@/features/multi-exec/MultiExecView").then((m) => ({ default: m.MultiExecView })),
);
const MacrosView = lazy(() => import("@/features/macros/MacrosView").then((m) => ({ default: m.MacrosView })));
const SnippetsView = lazy(() => import("@/features/snippets/SnippetsView").then((m) => ({ default: m.SnippetsView })));
const RemoteDesktopView = lazy(() =>
  import("@/features/remote-desktop/RemoteDesktopView").then((m) => ({ default: m.RemoteDesktopView })),
);
const MonitorView = lazy(() => import("@/features/monitoring/MonitorView").then((m) => ({ default: m.MonitorView })));
const NetworkToolsView = lazy(() =>
  import("@/features/network/NetworkToolsView").then((m) => ({ default: m.NetworkToolsView })),
);
const BrowserView = lazy(() => import("@/features/browser/BrowserView").then((m) => ({ default: m.BrowserView })));

import type { Tab } from "@/stores/workspace";

/** Lightweight centered spinner shown while a lazy view's chunk loads. */
function ViewFallback() {
  return (
    <div className="flex h-full items-center justify-center" role="status" aria-label="Loading">
      <Loader2 className="size-5 animate-spin text-accent" />
    </div>
  );
}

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
    case "audit":
      return <AuditView />;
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

/**
 * One tab panel. Subscribes to *its own* tab (by id) and to whether it is the
 * active tab, so a change to one tab's content (e.g. a browser URL or editor
 * dirty flag) re-renders only that panel — never the whole shell or sibling
 * panels. All tabs stay mounted (visibility toggled) so terminals persist across
 * tab switches; lazy views inside a hidden tab load without affecting others.
 */
function TabPanel({ tabId }: { tabId: string }) {
  const tab = useWorkspace((s) => s.tabs.find((t) => t.id === tabId));
  const visible = useWorkspace((s) => s.activeTabId === tabId);
  if (!tab) return null;
  return (
    <div
      role="tabpanel"
      aria-hidden={!visible}
      className="absolute inset-0"
      style={{ visibility: visible ? "visible" : "hidden", zIndex: visible ? 1 : 0 }}
    >
      <ViewErrorBoundary name={tab.kind}>
        <Suspense fallback={<ViewFallback />}>
          <TabContent tab={tab} visible={visible} />
        </Suspense>
      </ViewErrorBoundary>
    </div>
  );
}

export default function App() {
  // Subscribe only to the list of tab *ids* (shallow-compared): the shell
  // re-renders when tabs are opened/closed/reordered, not when a single tab's
  // content changes. Per-tab content and the active tab live in <TabPanel>.
  const tabIds = useWorkspace(useShallow((s) => s.tabs.map((t) => t.id)));
  const layoutId = useSettings((s) => s.values["appearance.layout"]);
  const layout = layoutById(layoutId);
  const loaded = useSettings((s) => s.loaded);
  const language = useSettings((s) => s.values["appearance.language"]);
  const theme = useSettings((s) => s.values["appearance.theme"]);
  const followSystem = useSettings((s) => s.values["appearance.followSystem"]);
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

  // Reapply appearance whenever any setting changes, driven by a store
  // subscription rather than a render-time `values` subscription — so appearance
  // stays in sync without re-rendering the whole shell on every settings change.
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => applyAppearance(useSettings.getState().values, mq.matches);
    apply();
    mq.addEventListener("change", apply);
    const unsub = useSettings.subscribe(apply);
    return () => {
      mq.removeEventListener("change", apply);
      unsub();
    };
  }, []);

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
              {tabIds.length === 0 && (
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
              {tabIds.map((id) => (
                <TabPanel key={id} tabId={id} />
              ))}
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
      <OnboardingHost />
      <WhatsNewHost />
      <LiveRegion />
      <Toaster
        theme={resolveDesign(theme, followSystem, prefersDarkScheme()).mode}
        position="bottom-right"
        toastOptions={{ style: { background: "var(--nx-panel)", border: "1px solid var(--nx-border)", color: "var(--nx-text)" } }}
      />
    </TooltipProvider>
  );
}
