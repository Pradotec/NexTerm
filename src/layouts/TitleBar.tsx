import { useEffect, useState } from "react";
import { useDock } from "@/stores/dock";
import { Copy, Minus, PanelLeft, PanelRight, Search, Square, X } from "lucide-react";
import logo from "@/assets/logo.svg";
import { windowControls } from "@/lib/window";
import { useUi } from "@/stores/ui";
import { Kbd, Tooltip } from "@/components/ui/misc";
import { cn, isMac, shortcutLabel } from "@/lib/utils";
import { keysFor } from "@/lib/shortcuts";

/** Custom title bar: drag region, global search entry and native window controls. */
export function TitleBar() {
  const [maximized, setMaximized] = useState(false);
  const { toggleSidebar, sidebarCollapsed, setPaletteOpen } = useUi();
  const rightPanelOpen = useDock((s) => !s.docks.hidden.includes("details"));
  const toggleRightPanel = () => useDock.getState().toggle("details");

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    const refresh = () => windowControls.isMaximized().then(setMaximized);
    refresh();
    windowControls.onResized(refresh).then((u) => (unlisten = u));
    return () => unlisten?.();
  }, []);

  return (
    <header
      data-tauri-drag-region
      onDoubleClick={(e) => e.target === e.currentTarget && windowControls.toggleMaximize()}
      className="flex h-9 shrink-0 items-center gap-1 border-b border-border bg-sidebar pl-2.5"
    >
      <img src={logo} alt="" className="pointer-events-none size-[18px]" draggable={false} />
      <span data-tauri-drag-region className="mr-2 ml-1 text-[0.92rem] font-semibold tracking-tight text-fg">
        NexTerm
      </span>
      <Tooltip content={sidebarCollapsed ? "Show sidebar" : "Hide sidebar"} shortcut={keysFor("toggleSidebar")}>
        <button
          onClick={toggleSidebar}
          aria-label="Toggle sidebar"
          className={cn("rounded p-1 text-fg-2 hover:bg-hover hover:text-fg", !sidebarCollapsed && "text-fg")}
        >
          <PanelLeft className="size-4" />
        </button>
      </Tooltip>

      <div data-tauri-drag-region className="flex flex-1 justify-center">
        <button
          onClick={() => setPaletteOpen(true)}
          className="flex h-6 w-[min(440px,50vw)] items-center gap-2 rounded-md border border-border bg-secondary px-2 text-[0.85rem] text-muted hover:border-fg-2/40 hover:text-fg-2"
        >
          <Search className="size-3.5" />
          <span className="flex-1 text-left">Search sessions, commands…</span>
          <Kbd>{shortcutLabel("Ctrl+K")}</Kbd>
        </button>
      </div>

      <Tooltip content={rightPanelOpen ? "Hide details panel" : "Show details panel"} shortcut={keysFor("toggleRightPanel")}>
        <button
          onClick={toggleRightPanel}
          aria-label="Toggle details panel"
          className={cn("mr-1 rounded p-1 text-fg-2 hover:bg-hover hover:text-fg", rightPanelOpen && "text-fg")}
        >
          <PanelRight className="size-4" />
        </button>
      </Tooltip>

      {!isMac && (
        <div className="flex h-full">
          <button
            aria-label="Minimize"
            onClick={() => windowControls.minimize()}
            className="flex w-11 items-center justify-center text-fg-2 hover:bg-hover hover:text-fg"
          >
            <Minus className="size-4" />
          </button>
          <button
            aria-label={maximized ? "Restore" : "Maximize"}
            onClick={() => windowControls.toggleMaximize()}
            className="flex w-11 items-center justify-center text-fg-2 hover:bg-hover hover:text-fg"
          >
            {maximized ? <Copy className="size-3.5 -scale-x-100" /> : <Square className="size-3.5" />}
          </button>
          <button
            aria-label="Close"
            onClick={() => windowControls.close()}
            className="flex w-11 items-center justify-center text-fg-2 hover:bg-[#c42b1c] hover:text-white"
          >
            <X className="size-4" />
          </button>
        </div>
      )}
    </header>
  );
}
