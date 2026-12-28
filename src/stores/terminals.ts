import { create } from "zustand";
import type { ConnectionStatus } from "@/types";

import type { HostKeyPrompt } from "@/types";

export type PanePrompt =
  | { type: "secret"; kind: "password" | "passphrase"; message: string }
  | { type: "hostkey"; prompt: HostKeyPrompt }
  | null;

export interface PaneRuntime {
  status: ConnectionStatus | "idle";
  message?: string | null;
  terminalId?: string | null;
  prompt?: PanePrompt;
}

interface TerminalsState {
  panes: Record<string, PaneRuntime>;
  /** Master switch for synchronized input (Ctrl+Shift+S). */
  syncInput: boolean;
  /**
   * Per-pane broadcast group membership (paneId -> groupId). A pane absent from
   * this map is ungrouped. When the map is empty and `syncInput` is on, every
   * pane broadcasts together (the implicit "All" group — original behaviour).
   */
  paneGroups: Record<string, string>;
  setPane: (paneId: string, patch: Partial<PaneRuntime>) => void;
  removePane: (paneId: string) => void;
  toggleSyncInput: () => void;
  /** Assigns a pane to a broadcast group, or clears it with `null`. */
  setPaneGroup: (paneId: string, groupId: string | null) => void;
  /** Removes every group assignment (back to the implicit "All" group). */
  clearPaneGroups: () => void;
}

export const useTerminals = create<TerminalsState>((set) => ({
  panes: {},
  syncInput: false,
  paneGroups: {},
  setPane: (paneId, patch) =>
    set((s) => ({ panes: { ...s.panes, [paneId]: { ...(s.panes[paneId] ?? { status: "idle" }), ...patch } } })),
  removePane: (paneId) =>
    set((s) => {
      const panes = { ...s.panes };
      delete panes[paneId];
      if (!(paneId in s.paneGroups)) return { panes };
      const paneGroups = { ...s.paneGroups };
      delete paneGroups[paneId];
      return { panes, paneGroups };
    }),
  toggleSyncInput: () => set((s) => ({ syncInput: !s.syncInput })),
  setPaneGroup: (paneId, groupId) =>
    set((s) => {
      const paneGroups = { ...s.paneGroups };
      if (groupId) paneGroups[paneId] = groupId;
      else delete paneGroups[paneId];
      return { paneGroups };
    }),
  clearPaneGroups: () => set({ paneGroups: {} }),
}));

/** Aggregated status for a set of panes (tab indicator). */
export function aggregateStatus(statuses: (PaneRuntime["status"] | undefined)[]): PaneRuntime["status"] {
  if (statuses.some((s) => s === "error")) return "error";
  if (statuses.some((s) => s === "connecting")) return "connecting";
  if (statuses.some((s) => s === "connected")) return "connected";
  if (statuses.some((s) => s === "disconnected")) return "disconnected";
  return "idle";
}
