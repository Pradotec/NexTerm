import { create } from "zustand";

export type SidebarSection = "all" | "favorites" | "recent";

interface UiState {
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  rightPanelOpen: boolean;
  sidebarSection: SidebarSection;
  sessionFilter: string;
  selectedSessionIds: string[];
  paletteOpen: boolean;
  /** Focus layout: the full sidebar shown over the workspace. */
  sidebarPeek: boolean;
  setSidebarPeek: (v: boolean) => void;
  /** Session editor dialog: null = closed, "new" = create, id = edit. */
  editor: { mode: "new"; folderId?: string | null; protocol?: string } | { mode: "edit"; id: string } | null;
  setSidebarCollapsed: (v: boolean) => void;
  toggleSidebar: () => void;
  setSidebarWidth: (w: number) => void;
  toggleRightPanel: () => void;
  setSidebarSection: (s: SidebarSection) => void;
  setSessionFilter: (f: string) => void;
  setSelection: (ids: string[]) => void;
  toggleSelection: (id: string) => void;
  setPaletteOpen: (v: boolean) => void;
  openEditor: (e: UiState["editor"]) => void;
  hydrate: (v: Partial<Pick<UiState, "sidebarCollapsed" | "sidebarWidth" | "rightPanelOpen" | "sidebarSection">>) => void;
}

export const useUi = create<UiState>((set) => ({
  sidebarCollapsed: false,
  sidebarWidth: 280,
  rightPanelOpen: false,
  sidebarSection: "all",
  sessionFilter: "",
  selectedSessionIds: [],
  paletteOpen: false,
  sidebarPeek: false,
  setSidebarPeek: (sidebarPeek) => set({ sidebarPeek }),
  editor: null,
  setSidebarCollapsed: (v) => set({ sidebarCollapsed: v }),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setSidebarWidth: (w) => set({ sidebarWidth: Math.round(Math.min(520, Math.max(200, w))) }),
  toggleRightPanel: () => set((s) => ({ rightPanelOpen: !s.rightPanelOpen })),
  setSidebarSection: (sidebarSection) => set({ sidebarSection }),
  setSessionFilter: (sessionFilter) => set({ sessionFilter }),
  setSelection: (selectedSessionIds) => set({ selectedSessionIds }),
  toggleSelection: (id) =>
    set((s) => ({
      selectedSessionIds: s.selectedSessionIds.includes(id)
        ? s.selectedSessionIds.filter((x) => x !== id)
        : [...s.selectedSessionIds, id],
    })),
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  openEditor: (editor) => set({ editor }),
  hydrate: (v) => set(v),
}));
