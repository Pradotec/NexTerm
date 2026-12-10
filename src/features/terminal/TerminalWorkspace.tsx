import { Fragment } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { Radio } from "lucide-react";
import type { PaneNode, Tab } from "@/stores/workspace";
import { useTerminals } from "@/stores/terminals";
import { leaves } from "@/stores/workspace";
import { cn } from "@/lib/utils";
import { TerminalView } from "./TerminalView";

function PaneTree({ node, tab, visible }: { node: PaneNode; tab: Tab; visible: boolean }) {
  if (node.type === "leaf") {
    const multi = tab.root?.type === "split";
    const focused = tab.activePaneId === node.id;
    return (
      <div className={cn("h-full w-full", multi && "border border-transparent", multi && focused && "border-accent/50")}>
        <TerminalView tabId={tab.id} paneId={node.id} spec={node.spec} visible={visible} focused={focused} />
      </div>
    );
  }
  return (
    // Keyed by child ids so adding/removing a pane re-distributes space evenly.
    <PanelGroup key={node.children.map((c) => c.id).join("|")} direction={node.direction}>
      {node.children.map((child, i) => (
        <Fragment key={child.id}>
          {i > 0 && (
            <PanelResizeHandle
              className={cn(
                "bg-border transition-colors hover:bg-accent data-[resize-handle-state=drag]:bg-accent",
                node.direction === "horizontal" ? "w-px" : "h-px",
              )}
            />
          )}
          <Panel id={child.id} order={i} minSize={10} defaultSize={100 / node.children.length}>
            <PaneTree node={child} tab={tab} visible={visible} />
          </Panel>
        </Fragment>
      ))}
    </PanelGroup>
  );
}

export function TerminalWorkspace({ tab, visible }: { tab: Tab; visible: boolean }) {
  const syncInput = useTerminals((s) => s.syncInput);
  if (!tab.root) return null;
  const paneCount = leaves(tab.root).length;
  return (
    <div className="flex h-full flex-col">
      {syncInput && paneCount > 1 && (
        <div className="flex h-6 shrink-0 items-center gap-2 bg-warning/15 px-3 text-[0.8rem] font-medium text-warning">
          <Radio className="size-3.5" />
          Synchronized input is ON — keystrokes are sent to all {paneCount} panes of this tab (Ctrl+Shift+S to turn off)
        </div>
      )}
      <div className="min-h-0 flex-1">
        <PaneTree node={tab.root} tab={tab} visible={visible} />
      </div>
    </div>
  );
}
