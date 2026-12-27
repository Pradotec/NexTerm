import { Fragment } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { FolderTree, Radio } from "lucide-react";
import type { PaneNode, Tab } from "@/stores/workspace";
import { useTerminals } from "@/stores/terminals";
import { leaves } from "@/stores/workspace";
import { cn } from "@/lib/utils";
import { TerminalView } from "./TerminalView";
import { useSshTarget } from "./sshTarget";
import { useSessionAccent } from "./sessionColor";
import { findPanel, useDock } from "@/stores/dock";
import { ServerStatusBar } from "./ServerStatusBar";
import { useSettings } from "@/stores/settings";
import { useT } from "@/lib/i18n";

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
  const t = useT();
  const syncInput = useTerminals((s) => s.syncInput);
  const target = useSshTarget(tab);
  const accent = useSessionAccent(target?.sessionId ?? null);
  const statusBar = useSettings((s) => s.values["terminal.serverStatusBar"]);
  const filesHidden = useDock((s) => s.docks.hidden.includes("files"));
  const filesSide = useDock((s) => findPanel(s.docks, "files")?.side ?? "left");
  const show = useDock((s) => s.show);
  if (!tab.root) return null;
  const reopenLeft = filesSide === "left";
  const reopen = target && filesHidden && (
    <button
      type="button"
      aria-label={t("term.showFileExplorer")}
      title={t("term.showFileExplorerTitle")}
      onClick={() => show("files")}
      className={cn(
        "flex w-6 shrink-0 flex-col items-center gap-2 border-border bg-sidebar pt-2 text-fg-2 hover:bg-hover hover:text-accent",
        reopenLeft ? "border-r" : "border-l",
      )}
    >
      <FolderTree className="size-3.5" />
      <span className="text-[0.72rem] [writing-mode:vertical-rl]">{t("term.files")}</span>
    </button>
  );
  const paneCount = leaves(tab.root).length;
  return (
    <div className="flex h-full flex-col">
      {syncInput && paneCount > 1 && (
        <div className="flex h-6 shrink-0 items-center gap-2 bg-warning/15 px-3 text-[0.8rem] font-medium text-warning">
          <Radio className="size-3.5" />
          {t("term.syncBanner", { count: paneCount })}
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {reopenLeft && reopen}
        <div className="min-w-0 flex-1">
          <PaneTree node={tab.root} tab={tab} visible={visible} />
        </div>
        {!reopenLeft && reopen}
      </div>
      {target && statusBar && visible && (
        <ServerStatusBar key={target.terminalId} terminalId={target.terminalId} accent={accent} />
      )}
    </div>
  );
}
