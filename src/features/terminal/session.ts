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
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { readClipboard, writeClipboard } from "@/lib/clipboard";
import { findShortcut } from "@/lib/shortcuts";
import { t } from "@/lib/i18n";
import { parseOsc7, useTerminalCwd } from "./cwd";
import { highlightChunk, initialHighlightState, type HighlightState } from "./highlight";
import { useSettings, type Settings } from "@/stores/settings";
import { useTerminals } from "@/stores/terminals";
import { leaves, useWorkspace, type TerminalSpec } from "@/stores/workspace";
import type { TerminalEvent } from "@/types";
import { terminalTheme } from "./theme";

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
    this.term.onSelectionChange(() => {
      if (useSettings.getState().values["terminal.copyOnSelect"] && this.term.hasSelection())
        writeClipboard(this.term.getSelection());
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
    if (useTerminals.getState().syncInput) {
      // Synchronized input: mirror keystrokes to every other connected pane of this tab.
      const tab = useWorkspace.getState().tabs.find((t) => t.id === this.tabId);
      if (tab?.root) {
        for (const l of leaves(tab.root)) {
          const other = sessions.get(l.id);
          if (other && other !== this && other.terminalId) api.terminalWrite(other.terminalId, data).catch(() => {});
        }
      }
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
