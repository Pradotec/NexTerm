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
  /** Panes receiving synchronized input (Ctrl+Shift+S). */
  syncInput: boolean;
  setPane: (paneId: string, patch: Partial<PaneRuntime>) => void;
  removePane: (paneId: string) => void;
  toggleSyncInput: () => void;
}

export const useTerminals = create<TerminalsState>((set) => ({
  panes: {},
  syncInput: false,
  setPane: (paneId, patch) =>
    set((s) => ({ panes: { ...s.panes, [paneId]: { ...(s.panes[paneId] ?? { status: "idle" }), ...patch } } })),
  removePane: (paneId) =>
    set((s) => {
      const panes = { ...s.panes };
      delete panes[paneId];
      return { panes };
    }),
  toggleSyncInput: () => set((s) => ({ syncInput: !s.syncInput })),
}));

/** Aggregated status for a set of panes (tab indicator). */
export function aggregateStatus(statuses: (PaneRuntime["status"] | undefined)[]): PaneRuntime["status"] {
  if (statuses.some((s) => s === "error")) return "error";
  if (statuses.some((s) => s === "connecting")) return "connecting";
  if (statuses.some((s) => s === "connected")) return "connected";
  if (statuses.some((s) => s === "disconnected")) return "disconnected";
  return "idle";
}
