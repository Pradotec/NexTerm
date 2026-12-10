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

export type SftpSide = "left" | "right";

const SFTP_PANEL_KEY = "nexterm.sftpPanel";
function loadSftpPanel(): { open: boolean; side: SftpSide } {
  try {
    const v = JSON.parse(localStorage.getItem(SFTP_PANEL_KEY) ?? "null");
    if (v && typeof v.open === "boolean" && (v.side === "left" || v.side === "right")) return v;
  } catch {
    /* ignore */
  }
  return { open: true, side: "left" };
}
function saveSftpPanel(v: { open: boolean; side: SftpSide }) {
  try {
    localStorage.setItem(SFTP_PANEL_KEY, JSON.stringify(v));
  } catch {
    /* ignore */
  }
}

interface TerminalsState {
  panes: Record<string, PaneRuntime>;
  /** Panes receiving synchronized input (Ctrl+Shift+S). */
  syncInput: boolean;
  setPane: (paneId: string, patch: Partial<PaneRuntime>) => void;
  removePane: (paneId: string) => void;
  toggleSyncInput: () => void;
  /** File explorer shown beside connected SSH terminals. */
  sftpPanel: { open: boolean; side: SftpSide };
  setSftpPanel: (patch: Partial<{ open: boolean; side: SftpSide }>) => void;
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
  sftpPanel: loadSftpPanel(),
  setSftpPanel: (patch) =>
    set((s) => {
      const sftpPanel = { ...s.sftpPanel, ...patch };
      saveSftpPanel(sftpPanel);
      return { sftpPanel };
    }),
}));

/** Aggregated status for a set of panes (tab indicator). */
export function aggregateStatus(statuses: (PaneRuntime["status"] | undefined)[]): PaneRuntime["status"] {
  if (statuses.some((s) => s === "error")) return "error";
  if (statuses.some((s) => s === "connecting")) return "connecting";
  if (statuses.some((s) => s === "connected")) return "connected";
  if (statuses.some((s) => s === "disconnected")) return "disconnected";
  return "idle";
}
