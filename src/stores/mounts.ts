import { create } from "zustand";
import { api } from "@/lib/ipc";
import type { MountStatus } from "@/types";

interface MountStore {
  statuses: Record<string, MountStatus>;
  subscribed: boolean;
  subscribe: () => Promise<void>;
}

/** Live status of active drive mounts, fed by one backend channel for the app. */
export const useMountStatus = create<MountStore>((set, get) => ({
  statuses: {},
  subscribed: false,
  async subscribe() {
    if (get().subscribed) return;
    set({ subscribed: true });
    try {
      const initial = await api.mountsSubscribe((s) => set((st) => ({ statuses: { ...st.statuses, [s.id]: s } })));
      set((st) => ({ statuses: { ...Object.fromEntries(initial.map((s) => [s.id, s])), ...st.statuses } }));
    } catch {
      set({ subscribed: false });
    }
  },
}));
