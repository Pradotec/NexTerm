import { useEffect } from "react";
import { useDock } from "@/stores/dock";
import { findShortcut } from "@/lib/shortcuts";
import { useUi } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";
import { useTerminals } from "@/stores/terminals";
import { useSettings } from "@/stores/settings";
import { openLocalShell } from "@/features/sessions/connect";
import { openQuickConnect } from "@/features/quickconnect/QuickConnect";
import { windowControls } from "@/lib/window";
import { toast } from "sonner";

export function useGlobalShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inTerminal = !!target?.closest(".xterm, [data-remote-input]");
      const id = findShortcut(e, inTerminal);
      if (!id) return;
      const ui = useUi.getState();
      const ws = useWorkspace.getState();
      const active = ws.tabs.find((t) => t.id === ws.activeTabId);
      e.preventDefault();
      e.stopPropagation();
      switch (id) {
        case "palette":
        case "commandPalette":
          ui.setPaletteOpen(!ui.paletteOpen);
          break;
        case "newTerminal":
          openLocalShell(useSettings.getState().values["terminal.defaultShell"] || null);
          break;
        case "closeTab":
        case "closeTabTerminal":
          if (active) ws.closeTab(active.id);
          break;
        case "reopenTab":
          ws.reopenClosedTab();
          break;
        case "nextTab":
          ws.cycleTab(1);
          break;
        case "prevTab":
          ws.cycleTab(-1);
          break;
        case "newSsh":
          ui.openEditor({ mode: "new" });
          break;
        case "quickConnect":
          openQuickConnect();
          break;
        case "searchSessions":
          window.dispatchEvent(new Event("nexterm:focus-session-search"));
          break;
        case "syncInput": {
          useTerminals.getState().toggleSyncInput();
          const on = useTerminals.getState().syncInput;
          toast(on ? "Synchronized input ON" : "Synchronized input off", {
            description: on ? "Keystrokes go to every pane of the active tab." : undefined,
          });
          break;
        }
        case "fullscreen":
          windowControls.toggleFullscreen();
          break;
        case "toggleSidebar":
          ui.toggleSidebar();
          break;
        case "toggleRightPanel":
          useDock.getState().toggle("details");
          break;
        case "splitRight":
        case "splitDown":
          if (active?.kind === "terminal" && active.activePaneId)
            ws.splitPane(active.id, active.activePaneId, id === "splitRight" ? "horizontal" : "vertical");
          break;
        case "sftpPanel": {
          useDock.getState().toggle("files");
          break;
        }
        case "settings":
          ws.openView("settings");
          break;
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}
