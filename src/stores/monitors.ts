import { create } from "zustand";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { runWithSshPrompts } from "@/features/connect/auth";
import type { MonitorSample } from "@/types";

export const HISTORY = 120;

export interface MonitorState {
  sessionId: string;
  monitorId: string | null;
  status: "starting" | "running" | "stopped" | "error";
  error: string | null;
  intervalSecs: number;
  samples: MonitorSample[];
}

interface Store {
  monitors: Record<string, MonitorState>;
  start: (sessionId: string, name: string, intervalSecs: number) => Promise<void>;
  stop: (sessionId: string) => Promise<void>;
}

/**
 * Monitoring is off until the user starts it for a session; it keeps running
 * in the background (dashboard summaries) until stopped or the app closes.
 */
export const useMonitors = create<Store>((set, get) => {
  const patch = (sessionId: string, p: Partial<MonitorState>) =>
    set((s) => ({ monitors: { ...s.monitors, [sessionId]: { ...s.monitors[sessionId], ...p } } }));
  return {
    monitors: {},
    async start(sessionId, name, intervalSecs) {
      const cur = get().monitors[sessionId];
      if (cur && (cur.status === "running" || cur.status === "starting")) return;
      set((s) => ({ monitors: { ...s.monitors, [sessionId]: { sessionId, monitorId: null, status: "starting", error: null, intervalSecs, samples: cur?.samples ?? [] } } }));
      try {
        const id = await runWithSshPrompts(name, (secret) =>
          api.monitorStart(sessionId, intervalSecs, secret, (ev) => {
            if (ev.type === "sample") {
              const samples = [...(get().monitors[sessionId]?.samples ?? []), ev.sample].slice(-HISTORY);
              patch(sessionId, { samples, status: "running", error: null });
            } else if (ev.type === "error") patch(sessionId, { error: ev.message });
            else patch(sessionId, { status: get().monitors[sessionId]?.error ? "error" : "stopped", monitorId: null });
          }),
        );
        if (!id) return patch(sessionId, { status: "stopped" });
        patch(sessionId, { monitorId: id, status: "running" });
      } catch (e) {
        const message = (e as { message?: string }).message ?? String(e);
        patch(sessionId, { status: "error", error: message });
        toast.error(`Monitoring ${name} failed`, { description: message });
      }
    },
    async stop(sessionId) {
      const id = get().monitors[sessionId]?.monitorId;
      if (id) await api.monitorStop(id).catch(() => {});
      patch(sessionId, { status: "stopped", monitorId: null, error: null });
    },
  };
});
