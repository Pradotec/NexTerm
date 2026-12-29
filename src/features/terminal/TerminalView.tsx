import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Check, ClipboardCopy, ClipboardPaste, Columns2, Copy, Eraser, FileDown, Grid2x2, Layers, Loader2, Radio, RotateCw, Rows2, Search, Send, Square, TextSelect, X } from "lucide-react";
import { toast } from "sonner";
import { useTerminals } from "@/stores/terminals";
import { useSettings } from "@/stores/settings";
import { useWorkspace, type TerminalSpec } from "@/stores/workspace";
import { shouldPasteOnContextMenu } from "./mouseCopyPaste";
import { BROADCAST_GROUPS, groupColor } from "./broadcast";
import { qk } from "@/hooks/useData";
import { ContextMenu } from "@/components/ui/menu";
import { Button } from "@/components/ui/button";
import { getPaneSession, tabPaneSessions, type PaneSession } from "./session";
import { crossedPaneBoundary, nextMatchingPane, type MatchPosition, type SearchDirection } from "./crossPaneSearch";
import { copyScrollback, saveScrollback } from "./scrollbackActions";
import { openSnippetSend } from "@/features/snippets/quickSend";
import { HostKeyDialog, SecretPrompt } from "./prompts";
import { useSessionAccent, useSessionEnvironment, useSessionName } from "./sessionColor";
import { announce, terminalStatusAnnouncement } from "@/components/ui/live";
import { keysFor } from "@/lib/shortcuts";
import { useT, type MessageKey } from "@/lib/i18n";

// All-panes search highlights matches so the active one is visible in whichever
// pane we jump to (decorations also make background matches discoverable).
const SEARCH_DECORATIONS = {
  decorations: {
    matchBackground: "#664d00",
    activeMatchBackground: "#b58900",
    matchOverviewRuler: "#b58900",
    activeMatchColorOverviewRuler: "#f6c343",
  },
} as const;

/** The active-match position of a pane, or null when it has no selection. */
function selectionPos(session: PaneSession): MatchPosition | null {
  const r = session.term.getSelectionPosition();
  return r ? { row: r.start.y, col: r.start.x } : null;
}

/**
 * Visual host for a pane session. The xterm instance and its connection live
 * in `session.ts`; this component only attaches it to the DOM, so re-rendering
 * or splitting never reconnects.
 */
export function TerminalView({
  tabId,
  paneId,
  spec,
  visible,
  focused,
}: {
  tabId: string;
  paneId: string;
  spec: TerminalSpec;
  visible: boolean;
  focused: boolean;
}) {
  const t = useT();
  const host = useRef<HTMLDivElement>(null);
  const session = getPaneSession(paneId, tabId, spec);
  const runtime = useTerminals((s) => s.panes[paneId]);
  // Select only the (stable) pane actions: subscribing to the whole workspace
  // store would re-render every mounted terminal on any tab change.
  const focusPane = useWorkspace((s) => s.focusPane);
  const splitPane = useWorkspace((s) => s.splitPane);
  const applyLayoutPreset = useWorkspace((s) => s.applyLayoutPreset);
  const closePane = useWorkspace((s) => s.closePane);
  const paneGroup = useTerminals((s) => s.paneGroups[paneId]);
  // Read live so toggling the setting applies without reconnecting the pane.
  const rightClickPaste = useSettings((s) => s.values["terminal.rightClickPaste"]);
  const setPaneGroup = useTerminals((s) => s.setPaneGroup);
  const qc = useQueryClient();
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  // "All panes" cross-pane search: Enter / next / prev cycle matches across every
  // pane of this tab. `paneInfo` drives the "Pane i/n" indicator.
  const [allPanes, setAllPanes] = useState(false);
  const [paneInfo, setPaneInfo] = useState<{ i: number; n: number } | null>(null);

  useEffect(() => {
    session.setHandlers({
      onSearchRequest: () => setSearchOpen(true),
      onChanged: () => {
        qc.invalidateQueries({ queryKey: qk.recent });
        qc.invalidateQueries({ queryKey: qk.sessions });
        qc.invalidateQueries({ queryKey: qk.stats });
        qc.invalidateQueries({ queryKey: ["history"] });
      },
    });
    session.attach(host.current!);
  }, [session, qc]);

  // Keep dimensions right on container resize, tab switches and DPI changes.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let frame = 0;
    const refit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => session.refit());
    };
    const ro = new ResizeObserver(refit);
    ro.observe(el);
    const mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    mq.addEventListener?.("change", refit);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      mq.removeEventListener?.("change", refit);
    };
  }, [session]);

  useEffect(() => {
    if (!visible) return;
    const f = requestAnimationFrame(() => {
      session.refit();
      if (focused) session.term.focus();
    });
    return () => cancelAnimationFrame(f);
  }, [visible, focused, session]);

  const status = runtime?.status ?? "idle";
  const prompt = runtime?.prompt ?? null;
  // A connection-status cue inside the pane (distinct from the environment accent
  // strip, which signals identity): amber while connecting, green briefly on
  // connect, red and persistent on error / disconnect.
  const [connectedPillVisible, setConnectedPillVisible] = useState(false);
  useEffect(() => {
    if (status !== "connected") {
      setConnectedPillVisible(false);
      return;
    }
    setConnectedPillVisible(true);
    const id = setTimeout(() => setConnectedPillVisible(false), 2000);
    return () => clearTimeout(id);
  }, [status]);
  const errored = status === "error" || status === "disconnected";
  const pill =
    status === "connecting"
      ? { label: t("term.statusConnecting"), cls: "border-warning/40 bg-warning/15 text-warning", spin: true }
      : status === "connected" && connectedPillVisible
        ? { label: t("term.statusConnected"), cls: "border-success/40 bg-success/15 text-success", spin: false }
        : errored
          ? {
              label: status === "error" ? t("term.statusError") : t("term.statusDisconnected"),
              cls: "border-error/40 bg-error/15 text-error",
              spin: false,
            }
          : null;
  const bannerMsg = runtime?.message ?? (status === "error" ? t("term.statusError") : t("term.statusDisconnected"));
  // A thin accent strip across the top of a connected remote terminal, coloured
  // by the session's environment (or its custom colour) — so production stands
  // out from staging and dev at a glance. Local shells have no accent.
  const sessionId = "sessionId" in spec ? (spec.sessionId ?? null) : null;
  const accent = useSessionAccent(sessionId);
  const environment = useSessionEnvironment(sessionId);
  const sessionName = useSessionName(sessionId);
  // Announce connection-status *transitions* for the focused terminal to screen
  // readers. Only the focused pane announces (so background panes and split
  // panes stay quiet), and only on an actual change (ref-tracked), never on
  // re-render — the pill itself is visual-only.
  const prevStatus = useRef(status);
  useEffect(() => {
    const changed = prevStatus.current !== status;
    prevStatus.current = status;
    if (!changed || !focused) return;
    const a = terminalStatusAnnouncement(t, status, sessionName ?? t("a11y.terminal"));
    if (a) announce(a.message, { assertive: a.assertive });
  }, [status, focused, sessionName, t]);
  const showAccent = status === "connected" && spec.kind !== "local" && !!accent;
  // Non-colour redundancy: name the environment so the strip is not colour-only.
  const envLabel = environment ? t(`env.${environment}` as MessageKey) : null;
  const findInPane = (s: PaneSession, dir: SearchDirection, opts?: object) =>
    dir === 1 ? s.search.findNext(query, opts) : s.search.findPrevious(query, opts);

  const focusCrossPane = (order: PaneSession[], idx: number) => {
    const target = order[idx];
    useWorkspace.getState().focusPane(tabId, target.paneId);
    target.term.focus();
    setPaneInfo({ i: idx + 1, n: order.length });
  };

  // Cross-pane step: advance within the current pane until its matches wrap, then
  // hand off to the next pane (in leaves() order) that holds a match, skipping
  // panes with none. Falls back to a toast when no pane matches at all.
  const runSearchAllPanes = (dir: SearchDirection) => {
    const order = tabPaneSessions(tabId);
    if (order.length === 0) return;
    const activeId = useWorkspace.getState().tabs.find((t) => t.id === tabId)?.activePaneId;
    let curIdx = order.findIndex((s) => s.paneId === activeId);
    if (curIdx < 0) curIdx = 0;
    const cur = order[curIdx];
    const before = selectionPos(cur);
    const found = findInPane(cur, dir, SEARCH_DECORATIONS);
    if (found && !crossedPaneBoundary(before, selectionPos(cur), dir)) {
      focusCrossPane(order, curIdx);
      return;
    }
    // Probe the remaining panes (wrapping, current last): the first with a match
    // keeps its fresh selection — cleared beforehand so we land on its first
    // (forward) / last (backward) match.
    const nextIdx = nextMatchingPane(order.length, curIdx, dir, (i) => {
      order[i].term.clearSelection();
      return findInPane(order[i], dir, SEARCH_DECORATIONS);
    });
    if (nextIdx < 0) {
      setPaneInfo(null);
      toast.info(t("term.noMatchesAcrossPanes"));
      return;
    }
    focusCrossPane(order, nextIdx);
  };

  const runSearch = (dir: SearchDirection) => {
    if (!query) return;
    if (allPanes) runSearchAllPanes(dir);
    else findInPane(session, dir);
  };
  const closeSearch = () => {
    setSearchOpen(false);
    setPaneInfo(null);
    if (allPanes) for (const s of tabPaneSessions(tabId)) s.search.clearDecorations();
    else session.search.clearDecorations();
    session.term.focus();
  };

  return (
    <ContextMenu
      entries={[
        { label: t("term.copy"), icon: <Copy />, shortcut: "Ctrl+Shift+C", onSelect: () => session.copySelection() },
        { label: t("term.paste"), icon: <ClipboardPaste />, shortcut: "Ctrl+Shift+V", onSelect: () => session.paste() },
        { label: t("term.selectAll"), icon: <TextSelect />, onSelect: () => session.term.selectAll() },
        { label: t("term.find"), icon: <Search />, shortcut: "Ctrl+Shift+F", onSelect: () => setSearchOpen(true) },
        { label: t("term.clear"), icon: <Eraser />, onSelect: () => session.term.clear() },
        { separator: true },
        {
          label: t("term.saveScrollback"),
          icon: <FileDown />,
          onSelect: () => saveScrollback(session, useWorkspace.getState().tabs.find((tb) => tb.id === tabId)?.title),
        },
        { label: t("term.copyAll"), icon: <ClipboardCopy />, onSelect: () => copyScrollback(session) },
        { separator: true },
        {
          label: t("snippets.sendTitle"),
          icon: <Send />,
          onSelect: () => {
            focusPane(tabId, paneId);
            openSnippetSend();
          },
        },
        { separator: true },
        { label: t("term.splitRight"), icon: <Columns2 />, shortcut: keysFor("splitRight"), onSelect: () => splitPane(tabId, paneId, "horizontal") },
        { label: t("term.splitDown"), icon: <Rows2 />, shortcut: keysFor("splitDown"), onSelect: () => splitPane(tabId, paneId, "vertical") },
        {
          label: t("preset.menu"),
          icon: <Grid2x2 />,
          items: [
            { label: t("preset.columns"), icon: <Columns2 />, onSelect: () => applyLayoutPreset(tabId, "columns") },
            { label: t("preset.rows"), icon: <Rows2 />, onSelect: () => applyLayoutPreset(tabId, "rows") },
            { label: t("preset.grid"), icon: <Grid2x2 />, onSelect: () => applyLayoutPreset(tabId, "grid") },
            { separator: true },
            { label: t("preset.single"), icon: <Square />, onSelect: () => applyLayoutPreset(tabId, "single") },
          ],
        },
        {
          label: t("broadcast.menu"),
          icon: <Radio />,
          items: [
            {
              label: t("broadcast.all"),
              icon: paneGroup ? undefined : <Check />,
              onSelect: () => {
                focusPane(tabId, paneId);
                setPaneGroup(paneId, null);
              },
            },
            { separator: true },
            ...BROADCAST_GROUPS.map((g) => ({
              label: t("broadcast.group", { group: g }),
              icon:
                paneGroup === g ? <Check /> : <span className="size-2.5 rounded-full" style={{ background: groupColor(g) }} aria-hidden />,
              onSelect: () => {
                focusPane(tabId, paneId);
                setPaneGroup(paneId, g);
                // Assigning a group is only visible with the master switch on.
                if (!useTerminals.getState().syncInput) useTerminals.getState().toggleSyncInput();
              },
            })),
          ],
        },
        { label: t("term.reconnect"), icon: <RotateCw />, disabled: status === "connected" || status === "connecting", onSelect: () => session.connect() },
        { separator: true },
        { label: t("term.closePane"), icon: <X />, danger: true, onSelect: () => closePane(tabId, paneId) },
      ]}
    >
      <div
        className="relative flex h-full w-full flex-col bg-bg"
        onMouseDown={() => focusPane(tabId, paneId)}
        // Right-click pastes (PuTTY/MobaXterm style). Capture phase + stopPropagation
        // so the event never reaches radix's context-menu trigger on this same node;
        // Shift+right-click falls through and opens the menu as usual.
        onContextMenuCapture={(e) => {
          if (!shouldPasteOnContextMenu(rightClickPaste, e.shiftKey)) return;
          e.preventDefault();
          e.stopPropagation();
          session.paste();
        }}
        data-testid="terminal-pane"
      >
        {showAccent && (
          <div
            className="h-[3px] w-full shrink-0"
            style={{ backgroundColor: accent! }}
            role="img"
            aria-label={envLabel ? t("term.envStrip", { env: envLabel }) : undefined}
            title={envLabel ? t("term.envStrip", { env: envLabel }) : undefined}
            data-testid="terminal-accent"
          />
        )}
        <div ref={host} className="min-h-0 w-full flex-1" />

        {status === "connecting" && (
          <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center pt-6">
            <div className="flex items-center gap-2 rounded-md border border-border bg-panel px-3 py-1.5 text-fg-2 shadow-lg">
              <Loader2 className="size-4 animate-spin text-accent" />
              {runtime?.message ?? t("term.connecting")}
            </div>
          </div>
        )}

        {errored && (
          <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center pt-6">
            <div
              className="pointer-events-auto flex max-w-[90%] items-center gap-2 rounded-md border border-error/50 bg-panel px-3 py-1.5 text-error shadow-lg"
              role="alert"
            >
              <span className="truncate">{bannerMsg}</span>
              <Button size="sm" variant="ghost" className="text-error hover:text-error" onClick={() => session.connect()}>
                <RotateCw />
                {t("term.reconnect")}
              </Button>
            </div>
          </div>
        )}

        {pill && (
          <div
            role="status"
            aria-label={t("term.connectionStatus")}
            className={`pointer-events-none absolute right-3 bottom-2 z-10 flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[0.72rem] font-medium shadow-sm ${pill.cls}`}
          >
            {pill.spin ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <span className="size-2 rounded-full bg-current" aria-hidden />
            )}
            {pill.label}
          </div>
        )}

        {searchOpen && (
          <div className="absolute top-2 right-4 z-10 flex items-center gap-1 rounded-md border border-border bg-panel p-1 shadow-lg">
            <input
              autoFocus
              value={query}
              aria-label={t("term.findInTerminal")}
              placeholder={t("term.findPlaceholder")}
              onChange={(e) => {
                setQuery(e.target.value);
                setPaneInfo(null);
                if (e.target.value) session.search.findNext(e.target.value, { incremental: true });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") runSearch(e.shiftKey ? -1 : 1);
                if (e.key === "Escape") closeSearch();
              }}
              className="h-6 w-44 rounded border border-border bg-secondary px-2 text-fg outline-none focus:border-accent"
            />
            {allPanes && paneInfo && (
              <span className="px-1 text-[0.72rem] whitespace-nowrap text-muted" aria-live="polite" data-testid="search-pane-indicator">
                {t("term.searchPaneIndicator", { i: paneInfo.i, n: paneInfo.n })}
              </span>
            )}
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t("term.searchAllPanes")}
              title={t("term.searchAllPanes")}
              aria-pressed={allPanes}
              className={allPanes ? "bg-selected text-accent" : undefined}
              onClick={() => {
                const next = !allPanes;
                setAllPanes(next);
                setPaneInfo(null);
                // Leaving all-panes mode clears highlights left on the other panes.
                if (!next) for (const s of tabPaneSessions(tabId)) if (s !== session) s.search.clearDecorations();
                session.term.focus();
              }}
            >
              <Layers />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label={t("term.prevMatch")} onClick={() => runSearch(-1)}>
              <ArrowUp />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label={t("term.nextMatch")} onClick={() => runSearch(1)}>
              <ArrowDown />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label={t("term.closeSearch")} onClick={closeSearch}>
              <X />
            </Button>
          </div>
        )}

        <SecretPrompt
          open={prompt?.type === "secret"}
          kind={prompt?.type === "secret" ? prompt.kind : "password"}
          title={prompt?.type === "secret" && prompt.kind === "passphrase" ? t("term.keyPassphrase") : t("term.authentication")}
          message={prompt?.type === "secret" ? prompt.message : ""}
          onCancel={() => session.cancelPrompt()}
          onSubmit={(secret) => session.submitSecret(prompt?.type === "secret" ? prompt.kind : "password", secret)}
        />
        <HostKeyDialog
          prompt={prompt?.type === "hostkey" ? prompt.prompt : null}
          onCancel={() => session.cancelPrompt()}
          onTrust={() => session.trustHostKeyAndConnect()}
        />
      </div>
    </ContextMenu>
  );
}
