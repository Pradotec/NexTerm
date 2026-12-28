import { useEffect, useState } from "react";
import { ExternalLink, Loader2, Minus, Square, X } from "lucide-react";
import { Toaster } from "sonner";
import logo from "@/assets/logo.svg";
import { TabPanel } from "@/App";
import { TooltipProvider, EmptyState } from "@/components/ui/misc";
import { LiveRegion } from "@/components/ui/live";
import { PromptHost } from "@/components/ui/prompt";
import { SshPromptHost } from "@/features/connect/auth";
import { VaultUnlockHost } from "@/features/vault/VaultUnlock";
import { useWorkspace } from "@/stores/workspace";
import { useSettings } from "@/stores/settings";
import { useAppSetup } from "@/hooks/useAppSetup";
import { connectSession } from "@/features/sessions/connect";
import { windowControls } from "@/lib/window";
import { api } from "@/lib/ipc";
import { isMac } from "@/lib/utils";
import { prefersDarkScheme, resolveDesign } from "@/lib/themes";
import { useT } from "@/lib/i18n";

type Status = "loading" | "ready" | "notfound";

/**
 * A pop-out window: renders a SINGLE session as the window's sole content, with
 * minimal chrome (no sidebar, no tab bar). Reached via `?popout=<sessionId>`.
 *
 * The session is opened as a FRESH instance in THIS window (a terminal makes a
 * new connection; SFTP / remote-desktop / monitor open fresh) — it is never a
 * move of the live session from the main window. See `src/lib/popout.ts`.
 */
export function PopoutApp({ sessionId }: { sessionId: string }) {
  const language = useSettings((s) => s.values["appearance.language"]);
  const theme = useSettings((s) => s.values["appearance.theme"]);
  const followSystem = useSettings((s) => s.values["appearance.followSystem"]);
  const t = useT();
  useAppSetup(language);

  const [status, setStatus] = useState<Status>("loading");
  const [title, setTitle] = useState("NexTerm");
  const activeTabId = useWorkspace((s) => s.activeTabId);

  useEffect(() => {
    let cancelled = false;
    // This window starts with a clean, empty workspace: the popped-out session is
    // its only content, so there is no dashboard or other tab.
    useWorkspace.setState({ tabs: [], activeTabId: null, closedTabs: [] });
    (async () => {
      // Settings drive appearance and the production-connect confirm; load them
      // before connecting. Failure here is non-fatal (defaults apply).
      await useSettings
        .getState()
        .load()
        .catch(() => {});
      let session;
      try {
        session = await api.getSession(sessionId);
      } catch {
        if (!cancelled) setStatus("notfound");
        return;
      }
      if (cancelled) return;
      setTitle(session.name);
      if (typeof document !== "undefined") document.title = `${session.name} — NexTerm`;
      // Reuse the normal connect path, so every protocol opens exactly as it does
      // in the main window (terminal, SFTP, remote desktop, monitor…).
      connectSession(session);
      if (!cancelled) setStatus("ready");
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  return (
    <TooltipProvider>
      <div className="flex h-full flex-col">
        <header
          data-tauri-drag-region
          onDoubleClick={(e) => e.target === e.currentTarget && windowControls.toggleMaximize()}
          className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-sidebar pl-2.5"
        >
          <img src={logo} alt="" className="pointer-events-none size-[18px]" draggable={false} />
          <ExternalLink className="pointer-events-none size-3.5 text-muted" />
          <span data-tauri-drag-region className="min-w-0 flex-1 truncate text-[0.9rem] font-medium text-fg">
            {title}
          </span>
          {!isMac && (
            <div className="flex h-full">
              <button
                aria-label={t("titlebar.minimize")}
                onClick={() => windowControls.minimize()}
                className="flex w-11 items-center justify-center text-fg-2 hover:bg-hover hover:text-fg"
              >
                <Minus className="size-4" />
              </button>
              <button
                aria-label={t("titlebar.maximize")}
                onClick={() => windowControls.toggleMaximize()}
                className="flex w-11 items-center justify-center text-fg-2 hover:bg-hover hover:text-fg"
              >
                <Square className="size-3.5" />
              </button>
              <button
                aria-label={t("titlebar.close")}
                onClick={() => windowControls.close()}
                className="flex w-11 items-center justify-center text-fg-2 hover:bg-[#c42b1c] hover:text-white"
              >
                <X className="size-4" />
              </button>
            </div>
          )}
        </header>
        <div className="relative min-h-0 flex-1">
          {status === "loading" && (
            <div className="flex h-full items-center justify-center" role="status" aria-label={t("common.loading")}>
              <Loader2 className="size-5 animate-spin text-accent" />
            </div>
          )}
          {status === "notfound" && (
            <EmptyState icon={<ExternalLink />} title={t("popout.notFoundTitle")}>
              {t("popout.notFoundHint")}
            </EmptyState>
          )}
          {status === "ready" &&
            (activeTabId ? (
              <TabPanel tabId={activeTabId} />
            ) : (
              <EmptyState icon={<ExternalLink />} title={t("popout.notFoundTitle")}>
                {t("popout.notFoundHint")}
              </EmptyState>
            ))}
        </div>
      </div>
      <PromptHost />
      <SshPromptHost />
      <VaultUnlockHost />
      <LiveRegion />
      <Toaster
        theme={resolveDesign(theme, followSystem, prefersDarkScheme()).mode}
        position="bottom-right"
        toastOptions={{
          style: { background: "var(--nx-panel)", border: "1px solid var(--nx-border)", color: "var(--nx-text)" },
        }}
      />
    </TooltipProvider>
  );
}
