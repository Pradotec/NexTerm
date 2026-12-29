// Terminal pane sessions live OUTSIDE the React tree: an xterm instance and its
// backend connection belong to a pane id, not to a component. Re-rendering,
// splitting or moving a pane re-attaches the same xterm element instead of
// reconnecting. A session is disposed only when its pane disappears from the
// workspace (pane closed or tab closed).

import { Terminal, type ITerminalOptions } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { readClipboard, writeClipboard } from "@/lib/clipboard";
import { findShortcut } from "@/lib/shortcuts";
import { isMac } from "@/lib/utils";
import { copyOnSelection, shouldCtrlVPaste } from "./mouseCopyPaste";
import { t } from "@/lib/i18n";
import { queryClient } from "@/lib/queryClient";
import { qk } from "@/hooks/useData";
import { parseOsc7, useTerminalCwd } from "./cwd";
import { highlightChunk, initialHighlightState, type HighlightState } from "./highlight";
import {
  compileTriggers,
  extractLines,
  initialTriggerLineState,
  matchLine,
  type CompiledTrigger,
  type TriggerLineState,
} from "./triggers";
import { useSettings, type Settings } from "@/stores/settings";
import { useTerminals } from "@/stores/terminals";
import { leaves, useWorkspace, type TerminalSpec } from "@/stores/workspace";
import type { OutputTrigger, Session, TerminalEvent } from "@/types";
import { terminalTheme } from "./theme";
import { resolveBroadcastTargets } from "./broadcast";

// Output-trigger tuning: cap toast spam, re-resolve the merged trigger list at
// most this often, and bound how many lines/second we ever match (ReDoS guard).
const TRIGGER_TOAST_DEBOUNCE_MS = 4000;
const TRIGGER_REFRESH_MS = 1500;
const TRIGGER_MAX_LINES_PER_SEC = 400;

const DIM = "\x1b[38;2;101;113;129m";
const RED = "\x1b[38;2;228;92;104m";
const RESET = "\x1b[0m";

export function xtermOptions(s: Settings): ITerminalOptions {
  return {
    fontFamily: s["terminal.fontFamily"],
    fontSize: s["terminal.fontSize"],
    lineHeight: s["terminal.lineHeight"],
    cursorStyle: s["terminal.cursorStyle"],
    cursorBlink: s["terminal.cursorBlink"],
    scrollback: s["terminal.scrollback"],
    allowProposedApi: true,
    macOptionIsMeta: true,
    theme: terminalTheme(),
    windowsPty: navigator.userAgent.includes("Windows") ? { backend: "conpty" } : undefined,
  };
}

type Listener = () => void;

export class PaneSession {
  readonly term: Terminal;
  readonly fit = new FitAddon();
  readonly search = new SearchAddon();
  terminalId: string | null = null;
  private repaintTimer: ReturnType<typeof setTimeout> | undefined;
  private opened = false;
  private disposed = false;
  private secret: { password?: string; passphrase?: string } | null = null;
  private onSearchRequest: Listener | null = null;
  private onChanged: Listener | null = null;
  // Carry-over state for opt-in output keyword highlighting (see highlight.ts).
  private hlState: HighlightState = initialHighlightState();
  // Output triggers (see triggers.ts): per-line regex alerts. The merged
  // (global + per-session) list is resolved lazily and compiled once per change.
  private trigState: TriggerLineState = initialTriggerLineState();
  private compiledTriggers: CompiledTrigger[] = [];
  private triggersKey = "\0uninitialised";
  private triggersResolvedAt = 0;
  private lastToastAt = new Map<string, number>();
  private warnedInvalid = new Set<string>();
  private lineWindowStart = 0;
  private lineWindowCount = 0;

  constructor(
    readonly paneId: string,
    readonly tabId: string,
    readonly spec: TerminalSpec,
  ) {
    const settings = useSettings.getState().values;
    this.term = new Terminal(xtermOptions(settings));
    this.term.loadAddon(this.fit);
    this.term.loadAddon(this.search);
    this.term.loadAddon(new Unicode11Addon());
    this.term.unicode.activeVersion = "11";
    this.term.loadAddon(
      new WebLinksAddon((ev, uri) => {
        // Links open only on Ctrl/Cmd+click and only for http(s).
        if ((ev.ctrlKey || ev.metaKey) && /^https?:\/\//i.test(uri)) window.open(uri, "_blank", "noopener");
      }),
    );
    this.term.attachCustomKeyEventHandler((ev) => this.onKey(ev));
    this.term.onData((d) => this.onData(d));
    this.term.onResize(({ cols, rows }) => {
      if (this.terminalId) api.terminalResize(this.terminalId, cols, rows).catch(() => {});
    });
    // OSC 7: the shell reports its working directory (followed by the SSH file explorer).
    this.term.parser.registerOscHandler(7, (data) => {
      const path = parseOsc7(data);
      if (path && this.terminalId) useTerminalCwd.getState().report(this.terminalId, path);
      return true;
    });
    this.term.onBell(() => {
      if (useSettings.getState().values["terminal.bell"] && this.term.element)
        this.term.element.animate([{ opacity: 0.6 }, { opacity: 1 }], 150);
    });
    // Copy-on-select (PuTTY/MobaXterm): a non-empty selection is copied to the
    // clipboard when it settles. The setting is read live so toggling applies at
    // once; the selection itself is left untouched.
    this.term.onSelectionChange(() => {
      copyOnSelection(this.term, useSettings.getState().values["terminal.copyOnSelect"], writeClipboard);
    });
  }

  /** Attaches the terminal to a DOM container (first call opens it, later calls move it). */
  attach(container: HTMLElement) {
    if (this.disposed) return;
    if (!this.opened) {
      this.term.open(container);
      this.opened = true;
      this.enableWebgl();
      this.connect();
    } else if (this.term.element && this.term.element.parentElement !== container) {
      container.appendChild(this.term.element);
    }
    this.refit();
  }

  setHandlers(h: { onSearchRequest?: Listener; onChanged?: Listener }) {
    this.onSearchRequest = h.onSearchRequest ?? null;
    this.onChanged = h.onChanged ?? null;
  }

  refit() {
    const el = this.term.element;
    if (el && el.offsetParent !== null && el.clientWidth > 0) {
      try {
        this.fit.fit();
        // A layout change (e.g. the SSH file explorer opening beside the
        // terminal) can leave the WebGL canvas blank until the next output:
        // repaint once the layout has settled.
        clearTimeout(this.repaintTimer);
        this.repaintTimer = setTimeout(() => this.term.refresh(0, this.term.rows - 1), 80);
      } catch {
        /* not yet laid out */
      }
    }
  }

  applySettings(s: Settings) {
    const o = xtermOptions(s);
    this.term.options.fontFamily = o.fontFamily;
    this.term.options.fontSize = o.fontSize;
    this.term.options.lineHeight = o.lineHeight;
    this.term.options.cursorStyle = o.cursorStyle;
    this.term.options.cursorBlink = o.cursorBlink;
    this.term.options.scrollback = o.scrollback;
    this.term.options.theme = terminalTheme();
    this.refit();
  }

  private enableWebgl() {
    if (!useSettings.getState().values["terminal.webgl"]) return;
    import("@xterm/addon-webgl")
      .then(({ WebglAddon }) => {
        if (this.disposed) return;
        try {
          const webgl = new WebglAddon();
          webgl.onContextLoss(() => webgl.dispose()); // falls back to the DOM renderer
          this.term.loadAddon(webgl);
        } catch {
          /* WebGL unavailable: the standard renderer stays active. */
        }
      })
      .catch(() => {});
  }

  /** Writes incoming backend output, optionally recolouring log keywords. The
   *  setting is read live so toggling applies to new output; when it is off the
   *  data is written unchanged. */
  private writeData(data: string) {
    const enabled = useSettings.getState().values["terminal.highlightOutput"];
    const { output, state } = highlightChunk(data, this.hlState, enabled);
    this.hlState = state;
    this.term.write(output);
    this.evaluateTriggers(data);
  }

  /** Resolves the merged (global + per-session) trigger list for this pane. */
  private resolveTriggers(): OutputTrigger[] {
    const global = useSettings.getState().values["terminal.triggers"] ?? [];
    const sid = "sessionId" in this.spec ? this.spec.sessionId : null;
    let perSession: OutputTrigger[] = [];
    if (sid) {
      const sessions = queryClient.getQueryData<Session[]>(qk.sessions);
      perSession = sessions?.find((s) => s.id === sid)?.options.triggers ?? [];
    }
    return [...global, ...perSession];
  }

  /** Re-resolves and recompiles triggers when the list changed (time-throttled).
   *  An enabled trigger that fails to compile (invalid / too long / catastrophic)
   *  is disabled and reported once via a toast. */
  private refreshTriggers(now: number) {
    if (now - this.triggersResolvedAt < TRIGGER_REFRESH_MS) return;
    this.triggersResolvedAt = now;
    const raw = this.resolveTriggers();
    const key = JSON.stringify(raw);
    if (key === this.triggersKey) return;
    this.triggersKey = key;
    this.compiledTriggers = compileTriggers(raw);
    for (const c of this.compiledTriggers) {
      if (!c.error || c.error === "empty") continue;
      const wk = `${c.trigger.name}\0${c.trigger.pattern}\0${c.error}`;
      if (this.warnedInvalid.has(wk)) continue;
      this.warnedInvalid.add(wk);
      toast.error(t("trigger.toast.disabled", { name: c.trigger.name || c.trigger.pattern }));
    }
  }

  /** Feeds a raw output chunk through the trigger line buffer and fires matches. */
  private evaluateTriggers(data: string) {
    const now = Date.now();
    this.refreshTriggers(now);
    const { lines, state } = extractLines(data, this.trigState);
    this.trigState = state;
    if (lines.length === 0 || !this.compiledTriggers.some((c) => c.regex)) return;
    if (now - this.lineWindowStart >= 1000) {
      this.lineWindowStart = now;
      this.lineWindowCount = 0;
    }
    for (const line of lines) {
      if (this.lineWindowCount >= TRIGGER_MAX_LINES_PER_SEC) break; // lines/sec cap
      this.lineWindowCount++;
      for (const c of matchLine(this.compiledTriggers, line)) this.fireTrigger(c, now);
    }
  }

  private fireTrigger(c: CompiledTrigger, now: number) {
    const act = c.trigger.action;
    if (act === "toast" || act === "both") {
      const key = `${c.trigger.name}\0${c.trigger.pattern}`;
      if (now - (this.lastToastAt.get(key) ?? 0) >= TRIGGER_TOAST_DEBOUNCE_MS) {
        this.lastToastAt.set(key, now);
        const label = useWorkspace.getState().tabs.find((tb) => tb.id === this.tabId)?.title ?? t("trigger.toast.session");
        toast.warning(t("trigger.toast.matched", { name: label, pattern: c.trigger.name || c.trigger.pattern }));
      }
    }
    if (act === "highlight" || act === "both") this.flashLine();
  }

  /** Flashes the terminal line at the cursor via an auto-disposing decoration. */
  private flashLine() {
    try {
      const marker = this.term.registerMarker(0);
      if (!marker) return;
      const dec = this.term.registerDecoration({ marker, width: this.term.cols });
      if (!dec) {
        marker.dispose();
        return;
      }
      dec.onRender((el) => el.classList.add("nx-trigger-flash"));
      setTimeout(() => marker.dispose(), 1500); // disposing the marker disposes the decoration
    } catch {
      /* terminal not ready / renderer unavailable */
    }
  }

  private setPane(patch: Parameters<ReturnType<typeof useTerminals.getState>["setPane"]>[1]) {
    if (!this.disposed) useTerminals.getState().setPane(this.paneId, patch);
  }

  private handleEvent = (e: TerminalEvent) => {
    if (this.disposed) return;
    switch (e.type) {
      case "data":
        this.writeData(e.data);
        break;
      case "status":
        this.setPane({ status: e.status, message: e.message });
        break;
      case "exit":
        if (this.terminalId) useTerminalCwd.getState().forget(this.terminalId);
        this.terminalId = null;
        this.setPane({ status: "disconnected", terminalId: null, message: null });
        this.term.write(
          `\r\n${DIM}[${e.code === null ? "connection closed" : `process exited with code ${e.code}`} — press Enter to reconnect]${RESET}\r\n`,
        );
        this.onChanged?.();
        break;
    }
  };

  async connect() {
    if (this.disposed || this.terminalId) return;
    const status = useTerminals.getState().panes[this.paneId]?.status;
    if (status === "connecting") return;
    this.hlState = initialHighlightState();
    this.trigState = initialTriggerLineState();
    this.triggersResolvedAt = 0; // re-resolve triggers on reconnect
    this.refit();
    this.setPane({ status: "connecting", message: null, prompt: null });
    const size = { cols: this.term.cols, rows: this.term.rows };
    try {
      const info =
        this.spec.kind === "local"
          ? await api.openLocalTerminal(
              { sessionId: this.spec.sessionId ?? null, shellId: this.spec.shellId ?? null, ...size },
              this.handleEvent,
            )
          : this.spec.kind === "telnet"
            ? await api.connectTelnet({ sessionId: this.spec.sessionId, ...size }, this.handleEvent)
            : this.spec.kind === "rlogin"
              ? await api.connectRlogin({ sessionId: this.spec.sessionId, ...size }, this.handleEvent)
              : this.spec.kind === "serial"
                ? await api.openSerial({ sessionId: this.spec.sessionId, ...size }, this.handleEvent)
                : await api.connectSsh({ sessionId: this.spec.sessionId, ...size }, this.secret, this.handleEvent);
      this.secret = null;
      if (this.disposed) {
        api.terminalClose(info.id).catch(() => {});
        return;
      }
      this.terminalId = info.id;
      // The backend may have been resized while connecting.
      if (this.term.cols !== size.cols || this.term.rows !== size.rows)
        api.terminalResize(info.id, this.term.cols, this.term.rows).catch(() => {});
      this.setPane({ status: "connected", terminalId: info.id });
      this.onChanged?.();
    } catch (err) {
      this.secret = null;
      const e = toAppError(err);
      if (e.kind === "auth_required") {
        this.setPane({ status: "idle", message: e.message, prompt: { type: "secret", kind: "password", message: e.message } });
      } else if (e.kind === "ssh" && /passphrase is required/.test(e.message)) {
        this.setPane({ status: "idle", message: e.message, prompt: { type: "secret", kind: "passphrase", message: e.message } });
      } else if (e.kind === "host_key_unknown" && e.hostKey) {
        this.setPane({ status: "idle", message: t("term.waitingHostKey"), prompt: { type: "hostkey", prompt: e.hostKey } });
      } else {
        this.setPane({ status: "error", message: e.message });
        this.term.write(`\r\n${RED}✖ ${e.message}${RESET}\r\n${DIM}${t("term.pressEnterRetry")}${RESET}\r\n`);
      }
      this.onChanged?.();
    }
  }

  /** Answers a password / passphrase prompt (used once, never stored). */
  submitSecret(kind: "password" | "passphrase", value: string) {
    this.secret = kind === "password" ? { password: value } : { passphrase: value };
    this.setPane({ prompt: null });
    this.connect();
  }

  async trustHostKeyAndConnect() {
    const p = useTerminals.getState().panes[this.paneId]?.prompt;
    if (p?.type !== "hostkey") return;
    await api.trustHostKey(p.prompt);
    this.setPane({ prompt: null });
    this.connect();
  }

  cancelPrompt() {
    const p = useTerminals.getState().panes[this.paneId]?.prompt;
    this.setPane({ prompt: null, status: "disconnected" });
    this.term.write(
      p?.type === "hostkey"
        ? `\r\n${RED}✖ Host key not trusted — connection aborted.${RESET}\r\n`
        : `\r\n${DIM}[authentication cancelled — press Enter to retry]${RESET}\r\n`,
    );
  }

  copySelection() {
    if (this.term.hasSelection()) writeClipboard(this.term.getSelection());
  }

  async paste() {
    const txt = await readClipboard();
    if (txt) this.term.paste(txt);
  }

  private onKey(ev: KeyboardEvent): boolean {
    if (ev.type !== "keydown") return true;
    const ctrl = ev.ctrlKey || ev.metaKey;
    const k = ev.key.toLowerCase();
    if (ctrl && ev.shiftKey && k === "c") {
      this.copySelection();
      return false;
    }
    if (ctrl && ev.shiftKey && k === "v") {
      this.paste();
      return false;
    }
    // Ctrl+V (Cmd+V on macOS) paste, opt-out via setting. Read live so toggling
    // applies without reconnecting. On macOS plain Ctrl+V is left untouched so
    // the shell still receives ^V; Ctrl+Shift+V above stays the explicit paste.
    if (shouldCtrlVPaste(ev, useSettings.getState().values["terminal.ctrlVPaste"], isMac)) {
      this.paste();
      return false;
    }
    if (ctrl && ev.shiftKey && k === "f") {
      this.onSearchRequest?.();
      return false;
    }
    // Global application shortcuts bubble to the window handler.
    return findShortcut(ev, true) === null;
  }

  private onData(data: string) {
    if (!this.terminalId) {
      if (data === "\r") this.connect();
      return;
    }
    api.terminalWrite(this.terminalId, data).catch(() => {});
    const term = useTerminals.getState();
    if (!term.syncInput) return;
    // Synchronized input: mirror keystrokes to the panes in this pane's broadcast
    // group (or, with no groups assigned, every connected pane of the tab).
    const tab = useWorkspace.getState().tabs.find((t) => t.id === this.tabId);
    if (!tab?.root) return;
    const tabLeaves = leaves(tab.root);
    const groups: Record<string, string> = {};
    const eligibleIds: string[] = [];
    for (const l of tabLeaves) {
      const g = term.paneGroups[l.id];
      if (g) groups[l.id] = g;
      const s = sessions.get(l.id);
      if (s?.terminalId) eligibleIds.push(l.id);
    }
    const targets = resolveBroadcastTargets({ sourceId: this.paneId, groups, eligibleIds, syncInput: true });
    for (const id of targets) {
      if (id === this.paneId) continue;
      const other = sessions.get(id);
      if (other && other !== this && other.terminalId) api.terminalWrite(other.terminalId, data).catch(() => {});
    }
  }

  dispose() {
    if (this.disposed) return;
    clearTimeout(this.repaintTimer);
    this.disposed = true;
    if (this.terminalId) {
      useTerminalCwd.getState().forget(this.terminalId);
      api.terminalClose(this.terminalId).catch(() => {});
    }
    this.terminalId = null;
    useTerminals.getState().removePane(this.paneId);
    this.term.dispose();
  }
}

const sessions = new Map<string, PaneSession>();

export function getPaneSession(paneId: string, tabId: string, spec: TerminalSpec): PaneSession {
  let s = sessions.get(paneId);
  if (!s) {
    s = new PaneSession(paneId, tabId, spec);
    sessions.set(paneId, s);
  }
  return s;
}

export function findPaneSession(paneId: string): PaneSession | undefined {
  return sessions.get(paneId);
}

/** Live pane sessions of a tab in deterministic `leaves()` order (used by
 *  cross-pane search). Panes without a live session yet are skipped. */
export function tabPaneSessions(tabId: string): PaneSession[] {
  const tab = useWorkspace.getState().tabs.find((t) => t.id === tabId);
  if (!tab?.root) return [];
  return leaves(tab.root)
    .map((l) => sessions.get(l.id))
    .filter((s): s is PaneSession => s !== undefined);
}

/** Disposes sessions whose pane no longer exists in the workspace. */
function reconcile() {
  const live = new Set<string>();
  for (const t of useWorkspace.getState().tabs) if (t.root) for (const l of leaves(t.root)) live.add(l.id);
  for (const [id, s] of sessions) {
    if (!live.has(id)) {
      s.dispose();
      sessions.delete(id);
    }
  }
}

useWorkspace.subscribe(() => queueMicrotask(reconcile));
useSettings.subscribe((st, prev) => {
  if (st.values !== prev.values) for (const s of sessions.values()) s.applySettings(st.values);
});
