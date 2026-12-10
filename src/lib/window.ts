// Native window controls (custom title bar). No-ops outside the desktop runtime.
import { isTauri } from "./transport";

async function win() {
  if (!isTauri()) return null;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow();
}

export const windowControls = {
  minimize: async () => (await win())?.minimize(),
  toggleMaximize: async () => (await win())?.toggleMaximize(),
  close: async () => (await win())?.close(),
  isMaximized: async () => (await (await win())?.isMaximized()) ?? false,
  async toggleFullscreen() {
    const w = await win();
    if (!w) {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen?.();
      return;
    }
    await w.setFullscreen(!(await w.isFullscreen()));
  },
  async onResized(cb: () => void): Promise<() => void> {
    const w = await win();
    if (!w) return () => {};
    return w.onResized(cb);
  },
};
