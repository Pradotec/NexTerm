import { create } from "zustand";
import type { Protocol } from "@/types";
import { t } from "@/lib/i18n";

/** What a terminal pane is connected to. Serializable (used for restore). */
export type TerminalSpec =
  | { kind: "local"; shellId?: string | null; sessionId?: string | null }
  | { kind: "ssh"; sessionId: string }
  | { kind: "telnet"; sessionId: string }
  | { kind: "rlogin"; sessionId: string }
  | { kind: "serial"; sessionId: string };

export type PaneNode =
  | { type: "leaf"; id: string; spec: TerminalSpec }
  | { type: "split"; id: string; direction: "horizontal" | "vertical"; children: PaneNode[] };

export type ViewKind =
  | "dashboard"
  | "terminal"
  | "settings"
  | "history"
  | "audit"
  | "vault"
  | "ssh-keys"
  | "tunnels"
  | "mounts"
  | "macros"
  | "snippets"
  | "network-tools"
  | "multi-exec"
  | "sessions"
  | "sftp"
  | "editor"
  | "remote-desktop"
  | "monitor"
  | "browser";

/** Views opened at most once (no connection attached). */
export type SingletonKind = Exclude<
  ViewKind,
  "terminal" | "sftp" | "editor" | "remote-desktop" | "monitor" | "browser"
>;

/** A file opened in the editor: remote (sftpId) or local (sftpId null). */
export interface EditorTarget {
  sftpId: string | null;
  path: string;
  name: string;
}

export interface Tab {
  id: string;
  kind: ViewKind;
  title: string;
  /** Terminal tabs only. */
  root?: PaneNode;
  activePaneId?: string;
  sessionId?: string | null;
  environment?: string | null;
  /** Protocol of the bound session, for the coloured tab icon. */
  protocol?: Protocol | null;
  color?: string | null;
  /** Editor tabs only. */
  file?: EditorTarget;
  /** Unsaved changes (editor). */
  dirty?: boolean;
  /** Browser tabs only: the currently displayed address. */
  url?: string;
}

export const SINGLETON_TITLES: Partial<Record<ViewKind, string>> = {
  dashboard: "Dashboard",
  settings: "Settings",
  history: "History",
  audit: "Audit Log",
  vault: "Credential Vault",
  "ssh-keys": "SSH Keys",
  tunnels: "Tunnels",
  mounts: "Mounted Drives",
  macros: "Macros",
  snippets: "Snippets",
  "network-tools": "Network Tools",
  sessions: "Sessions",
  "multi-exec": "Multi-Execution",
};

let counter = 0;
export const newId = (prefix = "id") => `${prefix}-${Date.now().toString(36)}-${(counter++).toString(36)}`;

export function leaves(node: PaneNode): Extract<PaneNode, { type: "leaf" }>[] {
  return node.type === "leaf" ? [node] : node.children.flatMap(leaves);
}

/** Splits `paneId` in `direction`, adding a new pane with `spec`. */
export function splitNode(
  node: PaneNode,
  paneId: string,
  direction: "horizontal" | "vertical",
  spec: TerminalSpec,
  newPaneId: string,
): PaneNode {
  if (node.type === "leaf") {
    if (node.id !== paneId) return node;
    return {
      type: "split",
      id: newId("split"),
      direction,
      children: [node, { type: "leaf", id: newPaneId, spec }],
    };
  }
  // Same direction: insert sibling instead of nesting.
  const idx = node.children.findIndex((c) => c.type === "leaf" && c.id === paneId);
  if (idx >= 0 && node.direction === direction) {
    const children = [...node.children];
    children.splice(idx + 1, 0, { type: "leaf", id: newPaneId, spec });
    return { ...node, children };
  }
  return { ...node, children: node.children.map((c) => splitNode(c, paneId, direction, spec, newPaneId)) };
}

/** Removes a pane; collapses splits left with a single child. Returns null if empty. */
export function removeNode(node: PaneNode, paneId: string): PaneNode | null {
  if (node.type === "leaf") return node.id === paneId ? null : node;
  const children = node.children.map((c) => removeNode(c, paneId)).filter((c): c is PaneNode => c !== null);
  if (children.length === 0) return null;
  if (children.length === 1) return children[0];
  return { ...node, children };
}

/** Quick split-layout presets applied to a whole tab. */
export type LayoutPreset = "single" | "columns" | "rows" | "grid";

/** How many panes a preset arranges. */
export function presetCellCount(preset: LayoutPreset): number {
  switch (preset) {
    case "single":
      return 1;
    case "columns":
    case "rows":
      return 2;
    case "grid":
      return 4;
  }
}

/**
 * Arranges exactly `presetCellCount(preset)` existing cells into the preset's
 * tree shape. Cells keep their ids and specs, so re-arranging never unmounts a
 * terminal — only the surrounding split structure changes. `columns` lays panes
 * out side by side (horizontal), `rows` stacks them (vertical), `grid` is a 2×2.
 */
export function buildPresetTree(cells: PaneNode[], preset: LayoutPreset): PaneNode {
  const split = (direction: "horizontal" | "vertical", children: PaneNode[]): PaneNode => ({
    type: "split",
    id: newId("split"),
    direction,
    children,
  });
  switch (preset) {
    case "single":
      return cells[0];
    case "columns":
      return split("horizontal", cells.slice(0, 2));
    case "rows":
      return split("vertical", cells.slice(0, 2));
    case "grid":
      return split("horizontal", [split("vertical", cells.slice(0, 2)), split("vertical", cells.slice(2, 4))]);
  }
}

interface WorkspaceState {
  tabs: Tab[];
  activeTabId: string | null;
  closedTabs: Tab[];
  openView: (kind: SingletonKind) => void;
  /** Opens a session-bound view (SFTP, remote desktop, monitor). */
  openSessionView: (kind: "sftp" | "remote-desktop" | "monitor", title: string, meta: Partial<Tab>) => string;
  openEditor: (file: EditorTarget) => string;
  /** Opens a new in-app browser tab (never a singleton). */
  openBrowser: (url?: string) => string;
  /** Persists the current browser address so switching tabs keeps it. */
  setTabUrl: (id: string, url: string) => void;
  setTabDirty: (id: string, dirty: boolean) => void;
  openTerminal: (spec: TerminalSpec, title: string, meta?: Partial<Tab>) => string;
  closeTab: (id: string) => void;
  closeOtherTabs: (id: string) => void;
  reopenClosedTab: () => void;
  duplicateTab: (id: string) => void;
  activateTab: (id: string) => void;
  cycleTab: (delta: number) => void;
  moveTab: (fromId: string, toId: string) => void;
  renameTab: (id: string, title: string) => void;
  splitPane: (tabId: string, paneId: string, direction: "horizontal" | "vertical") => void;
  /** Rebuilds a terminal tab's pane tree into a split-layout preset. Additive:
   *  reuses existing panes (kept mounted) and opens new local panes to fill;
   *  only confirms before dropping panes when the preset needs fewer than exist. */
  applyLayoutPreset: (tabId: string, preset: LayoutPreset) => void;
  closePane: (tabId: string, paneId: string) => void;
  focusPane: (tabId: string, paneId: string) => void;
  restore: (tabs: Tab[], activeTabId: string | null) => void;
}

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  tabs: [{ id: "dashboard", kind: "dashboard", title: "Dashboard" }],
  activeTabId: "dashboard",
  closedTabs: [],

  openView(kind) {
    const existing = get().tabs.find((t) => t.kind === kind);
    if (existing) {
      set({ activeTabId: existing.id });
      return;
    }
    const tab: Tab = { id: kind, kind, title: SINGLETON_TITLES[kind] ?? kind };
    set((s) => ({ tabs: [...s.tabs, tab], activeTabId: tab.id }));
  },

  openSessionView(kind, title, meta) {
    const tab: Tab = { id: newId(kind), kind, title, ...meta };
    set((s) => ({ tabs: [...s.tabs, tab], activeTabId: tab.id }));
    return tab.id;
  },

  openEditor(file) {
    const existing = get().tabs.find(
      (t) => t.kind === "editor" && t.file?.path === file.path && t.file?.sftpId === file.sftpId,
    );
    if (existing) {
      set({ activeTabId: existing.id });
      return existing.id;
    }
    const tab: Tab = { id: newId("editor"), kind: "editor", title: file.name, file };
    set((s) => ({ tabs: [...s.tabs, tab], activeTabId: tab.id }));
    return tab.id;
  },

  openBrowser(url) {
    const tab: Tab = { id: newId("browser"), kind: "browser", title: "Browser", url: url ?? "" };
    set((s) => ({ tabs: [...s.tabs, tab], activeTabId: tab.id }));
    return tab.id;
  },

  setTabUrl(id, url) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id && t.url !== url ? { ...t, url } : t)) }));
  },

  setTabDirty(id, dirty) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id && t.dirty !== dirty ? { ...t, dirty } : t)) }));
  },

  openTerminal(spec, title, meta) {
    const paneId = newId("pane");
    const tab: Tab = {
      id: newId("tab"),
      kind: "terminal",
      title,
      root: { type: "leaf", id: paneId, spec },
      activePaneId: paneId,
      ...meta,
    };
    set((s) => ({ tabs: [...s.tabs, tab], activeTabId: tab.id }));
    return tab.id;
  },

  closeTab(id) {
    set((s) => {
      const idx = s.tabs.findIndex((t) => t.id === id);
      if (idx < 0) return s;
      const tab = s.tabs[idx];
      if (tab.dirty && typeof window !== "undefined" && !window.confirm(`"${tab.title}" has unsaved changes. Close anyway?`)) {
        return s;
      }
      const tabs = s.tabs.filter((t) => t.id !== id);
      let activeTabId = s.activeTabId;
      if (activeTabId === id) activeTabId = tabs[Math.min(idx, tabs.length - 1)]?.id ?? null;
      const closedTabs = tab.kind === "terminal" ? [...s.closedTabs, tab].slice(-20) : s.closedTabs;
      return { tabs, activeTabId, closedTabs };
    });
  },

  closeOtherTabs(id) {
    const others = get().tabs.filter((t) => t.id !== id);
    others.forEach((t) => get().closeTab(t.id));
    set({ activeTabId: id });
  },

  reopenClosedTab() {
    const closed = get().closedTabs;
    const last = closed[closed.length - 1];
    if (!last) return;
    // New pane ids force fresh connections — sessions are never silently resumed.
    const remap = (n: PaneNode): PaneNode =>
      n.type === "leaf" ? { ...n, id: newId("pane") } : { ...n, id: newId("split"), children: n.children.map(remap) };
    const root = last.root ? remap(last.root) : undefined;
    const tab: Tab = { ...last, id: newId("tab"), root, activePaneId: root ? leaves(root)[0].id : undefined };
    set((s) => ({ tabs: [...s.tabs, tab], activeTabId: tab.id, closedTabs: s.closedTabs.slice(0, -1) }));
  },

  duplicateTab(id) {
    const tab = get().tabs.find((t) => t.id === id);
    if (!tab || tab.kind !== "terminal" || !tab.root) return;
    const pane = leaves(tab.root).find((l) => l.id === tab.activePaneId) ?? leaves(tab.root)[0];
    get().openTerminal(pane.spec, tab.title, {
      sessionId: tab.sessionId,
      environment: tab.environment,
      protocol: tab.protocol,
      color: tab.color,
    });
  },

  activateTab(id) {
    if (get().tabs.some((t) => t.id === id)) set({ activeTabId: id });
  },

  cycleTab(delta) {
    const { tabs, activeTabId } = get();
    if (tabs.length === 0) return;
    const idx = tabs.findIndex((t) => t.id === activeTabId);
    const next = (idx + delta + tabs.length) % tabs.length;
    set({ activeTabId: tabs[next].id });
  },

  moveTab(fromId, toId) {
    set((s) => {
      const tabs = [...s.tabs];
      const from = tabs.findIndex((t) => t.id === fromId);
      const to = tabs.findIndex((t) => t.id === toId);
      if (from < 0 || to < 0 || from === to) return s;
      const [moved] = tabs.splice(from, 1);
      tabs.splice(to, 0, moved);
      return { tabs };
    });
  },

  renameTab(id, title) {
    const t = title.trim();
    if (!t) return;
    set((s) => ({ tabs: s.tabs.map((x) => (x.id === id ? { ...x, title: t } : x)) }));
  },

  splitPane(tabId, paneId, direction) {
    set((s) => ({
      tabs: s.tabs.map((t) => {
        if (t.id !== tabId || !t.root) return t;
        const source = leaves(t.root).find((l) => l.id === paneId);
        if (!source) return t;
        const newPaneId = newId("pane");
        return { ...t, root: splitNode(t.root, paneId, direction, source.spec, newPaneId), activePaneId: newPaneId };
      }),
    }));
  },

  applyLayoutPreset(tabId, preset) {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab || tab.kind !== "terminal" || !tab.root) return;
    const existing = leaves(tab.root);
    const n = presetCellCount(preset);
    let cells: PaneNode[];
    if (existing.length > n) {
      // Reducing would close panes — confirm first, then keep the active pane.
      const drop = existing.length - n;
      if (typeof window !== "undefined" && !window.confirm(t("preset.confirmReduce", { count: drop }))) return;
      const active = existing.find((l) => l.id === tab.activePaneId);
      const ordered = active ? [active, ...existing.filter((l) => l.id !== active.id)] : existing;
      cells = ordered.slice(0, n);
    } else {
      // Additive: reuse every existing pane and fill the rest with new local panes.
      const fresh = Array.from(
        { length: n - existing.length },
        () => ({ type: "leaf", id: newId("pane"), spec: { kind: "local" } }) satisfies PaneNode,
      );
      cells = [...existing, ...fresh];
    }
    const root = buildPresetTree(cells, preset);
    const liveIds = new Set(leaves(root).map((l) => l.id));
    const activePaneId = tab.activePaneId && liveIds.has(tab.activePaneId) ? tab.activePaneId : leaves(root)[0].id;
    set((s) => ({ tabs: s.tabs.map((x) => (x.id === tabId ? { ...x, root, activePaneId } : x)) }));
  },

  closePane(tabId, paneId) {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab?.root) return;
    const root = removeNode(tab.root, paneId);
    if (!root) {
      get().closeTab(tabId);
      return;
    }
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tabId
          ? { ...t, root, activePaneId: t.activePaneId === paneId ? leaves(root)[0].id : t.activePaneId }
          : t,
      ),
    }));
  },

  focusPane(tabId, paneId) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, activePaneId: paneId } : t)) }));
  },

  restore(tabs, activeTabId) {
    if (tabs.length === 0) return;
    set({ tabs, activeTabId: tabs.some((t) => t.id === activeTabId) ? activeTabId : tabs[0].id });
  },
}));
