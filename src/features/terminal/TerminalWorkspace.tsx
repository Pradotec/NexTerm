import { Fragment } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { FolderTree, Radio } from "lucide-react";
import type { PaneNode, Tab } from "@/stores/workspace";
import { useTerminals } from "@/stores/terminals";
import { leaves } from "@/stores/workspace";
import { cn } from "@/lib/utils";
import { TerminalView } from "./TerminalView";
import { SftpSidePanel } from "./SftpSidePanel";
import { ServerStatusBar } from "./ServerStatusBar";
import { useSettings } from "@/stores/settings";

/** The SSH terminal whose files are shown: the focused pane, else the first connected SSH pane. */
function useSshTarget(tab: Tab): { terminalId: string; title: string } | null {
  const panes = useTerminals((s) => s.panes);
  if (!tab.root) return null;
  const ssh = leaves(tab.root).filter((l) => l.spec.kind === "ssh");
  const ready = (id: string) => panes[id]?.status === "connected" && !!panes[id]?.terminalId;
  const pick = ssh.find((l) => l.id === tab.activePaneId && ready(l.id)) ?? ssh.find((l) => ready(l.id));
  return pick ? { terminalId: panes[pick.id]!.terminalId!, title: tab.title } : null;
}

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
  const sftpPanel = useTerminals((s) => s.sftpPanel);
  const setSftpPanel = useTerminals((s) => s.setSftpPanel);
  const target = useSshTarget(tab);
  const statusBar = useSettings((s) => s.values["terminal.serverStatusBar"]);
  if (!tab.root) return null;
  const showFiles = !!target && sftpPanel.open;
  const filesPanel = target && (
    <Panel id="ssh-files" order={sftpPanel.side === "left" ? 1 : 3} minSize={15} defaultSize={30}>
      <SftpSidePanel key={target.terminalId} terminalId={target.terminalId} title={target.title} />
    </Panel>
  );
  const handle = (
    <PanelResizeHandle className="w-px bg-border transition-colors hover:bg-accent data-[resize-handle-state=drag]:bg-accent" />
  );
  const reopen = (
    <button
      type="button"
      aria-label="Show file explorer"
      title="Show file explorer (Ctrl+Shift+O)"
      onClick={() => setSftpPanel({ open: true })}
      className={cn(
        "flex w-6 shrink-0 flex-col items-center gap-2 border-border bg-sidebar pt-2 text-fg-2 hover:bg-hover hover:text-accent",
        sftpPanel.side === "left" ? "border-r" : "border-l",
      )}
    >
      <FolderTree className="size-3.5" />
      <span className="text-[0.72rem] [writing-mode:vertical-rl]">Files</span>
    </button>
  );
  const paneCount = leaves(tab.root).length;
  return (
    <div className="flex h-full flex-col">
      {syncInput && paneCount > 1 && (
        <div className="flex h-6 shrink-0 items-center gap-2 bg-warning/15 px-3 text-[0.8rem] font-medium text-warning">
          <Radio className="size-3.5" />
          Synchronized input is ON — keystrokes are sent to all {paneCount} panes of this tab (Ctrl+Shift+S to turn off)
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {target && !sftpPanel.open && sftpPanel.side === "left" && reopen}
        <PanelGroup direction="horizontal" autoSaveId={`nexterm-ssh-files-${sftpPanel.side}`} className="min-w-0 flex-1">
          {showFiles && sftpPanel.side === "left" && filesPanel}
          {showFiles && sftpPanel.side === "left" && handle}
          <Panel id="terminals" order={2} minSize={30}>
            <PaneTree node={tab.root} tab={tab} visible={visible} />
          </Panel>
          {showFiles && sftpPanel.side === "right" && handle}
          {showFiles && sftpPanel.side === "right" && filesPanel}
        </PanelGroup>
        {target && !sftpPanel.open && sftpPanel.side === "right" && reopen}
      </div>
      {target && statusBar && visible && <ServerStatusBar key={target.terminalId} terminalId={target.terminalId} />}
    </div>
  );
}
