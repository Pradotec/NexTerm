import { useEffect, useRef } from "react";
import { api } from "@/lib/ipc";
import { useUi } from "@/stores/ui";
import { useWorkspace, type Tab } from "@/stores/workspace";
import { useSettings } from "@/stores/settings";
import { useDock, validateDocks, type DockLayout } from "@/stores/dock";

const LAYOUT_KEY = "main";
/** Tabs holding live connections are never restored automatically. */
const CONNECTED_KINDS = ["terminal", "sftp", "editor", "remote-desktop", "monitor"];

interface StoredLayout {
  version: 1;
  ui: { sidebarCollapsed: boolean; sidebarWidth: number; rightPanelOpen: boolean; sidebarSection: "all" | "favorites" | "recent" };
  tabs: Tab[];
  activeTabId: string | null;
  /** Dock arrangement of the Sessions / Files / Details panels. */
  docks?: { layout: DockLayout; custom: boolean };
}

/** Before docks existed, the file explorer's side and visibility lived in localStorage. */
function migrateLegacy(l: StoredLayout) {
  const dock = useDock.getState();
  if (l.ui?.rightPanelOpen) dock.show("details");
  try {
    const v = JSON.parse(localStorage.getItem("nexterm.sftpPanel") ?? "null");
    if (v?.side === "right") dock.move("files", { side: "right", index: 0 });
    if (v?.open === false) dock.hide("files");
    localStorage.removeItem("nexterm.sftpPanel");
  } catch {
    /* ignore */
  }
}

/** Restores and persists the workspace layout (sidebar, panels, open tabs). */
export function useLayoutPersistence(ready: boolean) {
  const restored = useRef(false);

  useEffect(() => {
    if (!ready || restored.current) return;
    restored.current = true;
    api
      .getLayout(LAYOUT_KEY)
      .then((raw) => {
        const l = raw as StoredLayout | null;
        if (!l || l.version !== 1) return;
        useUi.getState().hydrate(l.ui);
        const docks = validateDocks(l.docks?.layout);
        if (docks) useDock.getState().hydrate(docks, !!l.docks?.custom);
        else migrateLegacy(l);
        if (useSettings.getState().values["workspace.restoreTabs"] && Array.isArray(l.tabs)) {
          // Only restore non-terminal views automatically; terminal tabs are restored too but
          // their connections are fresh (never auto-replayed commands).
          useWorkspace.getState().restore(l.tabs, l.activeTabId);
        }
      })
      .catch(() => {});
  }, [ready]);

  useEffect(() => {
    if (!ready) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const save = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const ui = useUi.getState();
        const ws = useWorkspace.getState();
        const layout: StoredLayout = {
          version: 1,
          ui: {
            sidebarCollapsed: ui.sidebarCollapsed,
            sidebarWidth: ui.sidebarWidth,
            rightPanelOpen: !useDock.getState().docks.hidden.includes("details"),
            sidebarSection: ui.sidebarSection,
          },
          // Terminal tabs are not restored: reconnecting automatically on startup is surprising
          // (and could hit production servers). Views are restored.
          tabs: ws.tabs.filter((t) => !CONNECTED_KINDS.includes(t.kind)),
          activeTabId: ws.activeTabId,
          docks: { layout: useDock.getState().docks, custom: useDock.getState().custom },
        };
        api.saveLayout(LAYOUT_KEY, layout).catch(() => {});
      }, 500);
    };
    const u1 = useUi.subscribe(save);
    const u2 = useWorkspace.subscribe(save);
    const u3 = useDock.subscribe((s, prev) => s.docks !== prev.docks && save());
    return () => {
      clearTimeout(timer);
      u1();
      u2();
      u3();
    };
  }, [ready]);
}
