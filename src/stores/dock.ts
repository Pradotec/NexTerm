// Dockable panels: Sessions, Files and Details can be placed in the left, right or bottom
// dock, side by side or grouped as tabs. The arrangement is independent of the tab content
// and persisted with the workspace layout.
import { create } from "zustand";
import type { LayoutDef } from "@/lib/layouts";
import type { MessageKey } from "@/lib/i18n";

export type PanelId = "sessions" | "files" | "details";
export type DockSide = "left" | "right" | "bottom";
export const DOCK_SIDES: DockSide[] = ["left", "right", "bottom"];
export const PANEL_IDS: PanelId[] = ["sessions", "files", "details"];
/** i18n keys for each panel's title, resolved with `t()` at render time. */
export const PANEL_TITLE_KEYS: Record<PanelId, MessageKey> = {
  sessions: "dock.sessions",
  files: "dock.files",
  details: "dock.details",
};

export interface DockGroup {
  id: string;
  panels: PanelId[];
  active: PanelId;
}

export interface DockLayout {
  left: DockGroup[];
  right: DockGroup[];
  bottom: DockGroup[];
  /** Panels closed by the user; they keep their place and come back there. */
  hidden: PanelId[];
}

export type DropTarget = { side: DockSide; index: number } | { groupId: string };

const group = (...panels: PanelId[]): DockGroup => ({ id: `g-${panels.join("-")}`, panels, active: panels[0] });

/** The arrangement each layout starts with. */
export function defaultDocks(layout: LayoutDef): DockLayout {
  if (layout.id === "classic")
    return { left: [group("sessions", "files")], right: [group("details")], bottom: [], hidden: ["details"] };
  if (layout.sidebar === "right")
    return { left: [group("details")], right: [group("files"), group("sessions")], bottom: [], hidden: ["details"] };
  return { left: [group("sessions"), group("files")], right: [group("details")], bottom: [], hidden: ["details"] };
}

export function findPanel(d: DockLayout, p: PanelId): { side: DockSide; group: DockGroup; index: number } | null {
  for (const side of DOCK_SIDES) {
    const index = d[side].findIndex((g) => g.panels.includes(p));
    if (index >= 0) return { side, group: d[side][index], index };
  }
  return null;
}

function without(d: DockLayout, p: PanelId): DockLayout {
  const strip = (gs: DockGroup[]) =>
    gs
      .map((g) => {
        if (!g.panels.includes(p)) return g;
        const panels = g.panels.filter((x) => x !== p);
        return { ...g, panels, active: g.active === p ? panels[0] : g.active };
      })
      .filter((g) => g.panels.length > 0);
  return {
    left: strip(d.left),
    right: strip(d.right),
    bottom: strip(d.bottom),
    hidden: d.hidden.filter((x) => x !== p),
  };
}

let seq = 0;
const newGroupId = () => `g-${Date.now().toString(36)}-${++seq}`;

/** Moves a panel to a new group on a side, or into an existing group as a tab. Unhides it. */
export function movePanel(d: DockLayout, p: PanelId, target: DropTarget): DockLayout {
  if ("groupId" in target) {
    const at = DOCK_SIDES.find((s) => d[s].some((g) => g.id === target.groupId));
    if (!at) return d;
    const src = findPanel(d, p);
    if (src?.group.id === target.groupId) return { ...d, hidden: d.hidden.filter((x) => x !== p) };
    const next = without(d, p);
    const side = DOCK_SIDES.find((s) => next[s].some((g) => g.id === target.groupId));
    if (!side) return d;
    next[side] = next[side].map((g) => (g.id === target.groupId ? { ...g, panels: [...g.panels, p], active: p } : g));
    return next;
  }
  const src = findPanel(d, p);
  const next = without(d, p);
  let index = target.index;
  // Removing a single-panel group earlier on the same side shifts the insertion point.
  if (src && src.side === target.side && src.group.panels.length === 1 && src.index < index) index -= 1;
  const list = [...next[target.side]];
  list.splice(Math.max(0, Math.min(index, list.length)), 0, { id: newGroupId(), panels: [p], active: p });
  next[target.side] = list;
  return next;
}

export function setHidden(d: DockLayout, p: PanelId, hidden: boolean): DockLayout {
  const has = d.hidden.includes(p);
  if (hidden === has) return d;
  return { ...d, hidden: hidden ? [...d.hidden, p] : d.hidden.filter((x) => x !== p) };
}

export function setActive(d: DockLayout, groupId: string, p: PanelId): DockLayout {
  const map = (gs: DockGroup[]) => gs.map((g) => (g.id === groupId && g.panels.includes(p) ? { ...g, active: p } : g));
  return { ...d, left: map(d.left), right: map(d.right), bottom: map(d.bottom) };
}

/** Accepts a stored arrangement only if it is well-formed and places every panel exactly once. */
export function validateDocks(raw: unknown): DockLayout | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const seen = new Set<PanelId>();
  const out: DockLayout = { left: [], right: [], bottom: [], hidden: [] };
  for (const side of DOCK_SIDES) {
    const gs = r[side];
    if (!Array.isArray(gs)) return null;
    for (const g of gs) {
      if (!g || typeof g.id !== "string" || !Array.isArray(g.panels) || g.panels.length === 0) return null;
      for (const p of g.panels) {
        if (!PANEL_IDS.includes(p) || seen.has(p)) return null;
        seen.add(p);
      }
      out[side].push({ id: g.id, panels: [...g.panels], active: g.panels.includes(g.active) ? g.active : g.panels[0] });
    }
  }
  if (seen.size !== PANEL_IDS.length) return null;
  if (Array.isArray(r.hidden))
    out.hidden = r.hidden.filter((p): p is PanelId => PANEL_IDS.includes(p as PanelId) && p !== "sessions");
  return out;
}

interface DockState {
  docks: DockLayout;
  /** True once the user moved something: a layout change no longer resets it silently. */
  custom: boolean;
  dragging: PanelId | null;
  move: (p: PanelId, target: DropTarget) => void;
  hide: (p: PanelId) => void;
  show: (p: PanelId) => void;
  toggle: (p: PanelId) => void;
  activate: (groupId: string, p: PanelId) => void;
  reset: (layout: LayoutDef) => void;
  hydrate: (docks: DockLayout, custom: boolean) => void;
  setDragging: (p: PanelId | null) => void;
}

export const useDock = create<DockState>((set) => ({
  docks: { left: [group("sessions"), group("files")], right: [group("details")], bottom: [], hidden: ["details"] },
  custom: false,
  dragging: null,
  move: (p, target) => set((s) => ({ docks: movePanel(s.docks, p, target), custom: true })),
  hide: (p) => set((s) => ({ docks: setHidden(s.docks, p, true) })),
  show: (p) => set((s) => ({ docks: setHidden(s.docks, p, false) })),
  toggle: (p) => set((s) => ({ docks: setHidden(s.docks, p, !s.docks.hidden.includes(p)) })),
  activate: (groupId, p) => set((s) => ({ docks: setActive(s.docks, groupId, p) })),
  reset: (layout) => set((s) => ({ docks: { ...defaultDocks(layout), hidden: s.docks.hidden }, custom: false })),
  hydrate: (docks, custom) => set({ docks, custom }),
  setDragging: (dragging) => set({ dragging }),
}));
