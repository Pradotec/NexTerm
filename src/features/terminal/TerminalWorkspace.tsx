import { Fragment } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { FolderTree, Radio } from "lucide-react";
import type { PaneNode, Tab } from "@/stores/workspace";
import { useTerminals } from "@/stores/terminals";
import { leaves } from "@/stores/workspace";
import { cn } from "@/lib/utils";
import { TerminalView } from "./TerminalView";
import { BROADCAST_GROUPS, groupColor } from "./broadcast";
import { useSshTarget } from "./sshTarget";
import { useSessionAccent } from "./sessionColor";
import { findPanel, useDock } from "@/stores/dock";
import { ServerStatusBar } from "./ServerStatusBar";
import { useSettings } from "@/stores/settings";
import { useT } from "@/lib/i18n";

/** The group letter for a pane, shown in a corner badge when grouping is active. */
function PaneGroupBadge({ paneId }: { paneId: string }) {
  const group = useTerminals((s) => s.paneGroups[paneId]);
  if (!group) return null;
  const color = groupColor(group);
  return (
    <span
      className="pointer-events-none absolute top-1 right-1 z-10 flex h-[18px] min-w-[18px] items-center justify-center rounded px-1 text-[0.7rem] font-semibold shadow-sm"
      style={{ color, background: `color-mix(in srgb, ${color} 18%, var(--color-panel))`, border: `1px solid ${color}` }}
      aria-hidden
    >
      {group}
    </span>
  );
}

function PaneTree({ node, tab, visible, grouping }: { node: PaneNode; tab: Tab; visible: boolean; grouping: boolean }) {
  if (node.type === "leaf") {
    const multi = tab.root?.type === "split";
    const focused = tab.activePaneId === node.id;
    return (
      <div
        className={cn(
          "relative h-full w-full",
          multi && "border border-transparent",
          multi && focused && "border-accent/50",
        )}
      >
        {grouping && <PaneGroupBadge paneId={node.id} />}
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
            <PaneTree node={child} tab={tab} visible={visible} grouping={grouping} />
          </Panel>
        </Fragment>
      ))}
    </PanelGroup>
  );
}

/** The synchronized-input bar: master status plus per-pane broadcast-group controls. */
function BroadcastBar({ tab, paneCount }: { tab: Tab; paneCount: number }) {
  const t = useT();
  const paneGroups = useTerminals((s) => s.paneGroups);
  const setPaneGroup = useTerminals((s) => s.setPaneGroup);
  const clearPaneGroups = useTerminals((s) => s.clearPaneGroups);
  const paneIds = tab.root ? leaves(tab.root).map((l) => l.id) : [];
  const anyGrouped = paneIds.some((id) => paneGroups[id]);
  const focused = tab.activePaneId && paneIds.includes(tab.activePaneId) ? tab.activePaneId : (paneIds[0] ?? null);
  const focusedGroup = focused ? paneGroups[focused] : undefined;

  const chip = (active: boolean) =>
    cn(
      "flex h-[18px] min-w-[20px] items-center justify-center rounded px-1.5 text-[0.72rem] font-semibold transition-colors",
      !active && "text-warning/70 hover:text-warning",
    );

  return (
    <div className="flex h-6 shrink-0 items-center gap-2 bg-warning/15 px-3 text-[0.8rem] font-medium text-warning">
      <Radio className="size-3.5 shrink-0" />
      <span className="shrink-0">
        {anyGrouped ? t("term.broadcastGrouped") : t("term.syncBanner", { count: paneCount })}
      </span>
      {focused && (
        <div className="ml-auto flex items-center gap-1" aria-label={t("broadcast.assignLabel")}>
          <span className="text-[0.72rem] text-warning/70">{t("broadcast.pane")}</span>
          <button
            type="button"
            onClick={() => setPaneGroup(focused, null)}
            className={chip(!focusedGroup)}
            style={!focusedGroup ? { color: "var(--color-warning)", background: "color-mix(in srgb, var(--color-warning) 22%, transparent)" } : undefined}
            title={t("broadcast.all")}
          >
            {t("broadcast.allShort")}
          </button>
          {BROADCAST_GROUPS.map((g) => {
            const active = focusedGroup === g;
            const color = groupColor(g);
            return (
              <button
                key={g}
                type="button"
                onClick={() => setPaneGroup(focused, g)}
                className={chip(active)}
                style={active ? { color, background: `color-mix(in srgb, ${color} 20%, transparent)`, border: `1px solid ${color}` } : { border: "1px solid transparent" }}
                title={t("broadcast.assignTo", { group: g })}
              >
                {g}
              </button>
            );
          })}
          {anyGrouped && (
            <button
              type="button"
              onClick={clearPaneGroups}
              className="ml-1 text-[0.72rem] text-warning/70 underline-offset-2 hover:underline"
              title={t("broadcast.clearAll")}
            >
              {t("broadcast.clearAll")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function TerminalWorkspace({ tab, visible }: { tab: Tab; visible: boolean }) {
  const t = useT();
  const syncInput = useTerminals((s) => s.syncInput);
  const grouping = useTerminals((s) => s.syncInput && Object.keys(s.paneGroups).length > 0);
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
  // The grouping badges are only meaningful once more than one pane exists.
  const showGroupBadges = grouping && paneCount > 1;
  return (
    <div className="flex h-full flex-col">
      {syncInput && paneCount > 1 && <BroadcastBar tab={tab} paneCount={paneCount} />}
      <div className="flex min-h-0 flex-1">
        {reopenLeft && reopen}
        <div className="min-w-0 flex-1">
          <PaneTree node={tab.root} tab={tab} visible={visible} grouping={showGroupBadges} />
        </div>
        {!reopenLeft && reopen}
      </div>
      {target && statusBar && visible && (
        <ServerStatusBar key={target.terminalId} terminalId={target.terminalId} accent={accent} />
      )}
    </div>
  );
}
