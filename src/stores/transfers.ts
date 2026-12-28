import { create } from "zustand";
import { api } from "@/lib/ipc";
import { notify } from "@/lib/dialogs";
import { announce, transferAnnouncement } from "@/components/ui/live";
import { t as tr } from "@/lib/i18n";
import type { TransferInfo } from "@/types";

interface TransfersState {
  items: Record<string, TransferInfo>;
  order: string[];
  subscribed: boolean;
  subscribe: () => Promise<void>;
  upsert: (t: TransferInfo) => void;
  clearFinished: () => Promise<void>;
}

/** Listeners notified when a transfer finishes (panes refresh their listing). */
const finishListeners = new Set<(t: TransferInfo) => void>();
export function onTransferFinished(fn: (t: TransferInfo) => void) {
  finishListeners.add(fn);
  return () => finishListeners.delete(fn);
}

const FINAL = new Set(["completed", "failed", "cancelled"]);

export const useTransfers = create<TransfersState>((set, get) => ({
  items: {},
  order: [],
  subscribed: false,
  async subscribe() {
    if (get().subscribed) return;
    set({ subscribed: true });
    const initial = await api.transfersSubscribe((t) => get().upsert(t));
    initial.forEach((t) => get().upsert(t));
  },
  upsert(t) {
    const prev = get().items[t.id];
    set((s) => ({
      items: { ...s.items, [t.id]: t },
      order: s.order.includes(t.id) ? s.order : [...s.order, t.id],
    }));
    if (FINAL.has(t.status) && (!prev || !FINAL.has(prev.status))) {
      finishListeners.forEach((fn) => fn(t));
      if (t.status === "failed") notify("Transfer failed", `${t.name}: ${t.error ?? "unknown error"}`);
      // Announce completion/failure to screen readers (once, on the transition —
      // never on progress ticks). `transferAnnouncement` returns null for
      // cancellations, which stay silent.
      const a = transferAnnouncement(tr, t);
      if (a) announce(a.message, { assertive: a.assertive });
    }
  },
  async clearFinished() {
    await api.transfersClearFinished();
    set((s) => {
      const items = { ...s.items };
      for (const id of s.order) if (FINAL.has(items[id]?.status)) delete items[id];
      return { items, order: s.order.filter((id) => items[id]) };
    });
  },
}));

export function activeTransferCount(items: Record<string, TransferInfo>) {
  return Object.values(items).filter((t) => t.status === "running" || t.status === "queued" || t.status === "paused").length;
}
