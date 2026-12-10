import { create } from "zustand";
import { api } from "@/lib/ipc";
import type { TunnelStatus } from "@/types";

interface TunnelStore {
  statuses: Record<string, TunnelStatus>;
  subscribed: boolean;
  subscribe: () => Promise<void>;
}

/** Live tunnel status, fed by one backend channel for the whole app. */
export const useTunnelStatus = create<TunnelStore>((set, get) => ({
  statuses: {},
  subscribed: false,
  async subscribe() {
    if (get().subscribed) return;
    set({ subscribed: true });
    try {
      const initial = await api.tunnelsSubscribe((s) => set((st) => ({ statuses: { ...st.statuses, [s.id]: s } })));
      set((st) => ({ statuses: { ...Object.fromEntries(initial.map((s) => [s.id, s])), ...st.statuses } }));
    } catch {
      set({ subscribed: false });
    }
  },
}));
