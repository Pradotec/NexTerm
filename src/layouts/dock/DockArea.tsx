import { Fragment, useEffect, useState } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { EyeOff, GripVertical, MoreHorizontal, PanelBottom, PanelLeft, PanelRight } from "lucide-react";
import {
  PANEL_TITLE_KEYS,
  findPanel,
  useDock,
  type DockGroup,
  type DockSide,
  type DropTarget,
  type PanelId,
} from "@/stores/dock";
import { useT, type TFunction } from "@/lib/i18n";
import { useUi } from "@/stores/ui";
import type { LayoutDef } from "@/lib/layouts";
import { cn } from "@/lib/utils";
import { DropdownMenu } from "@/components/ui/menu";
import { Sidebar } from "@/layouts/Sidebar";
import { RightPanel } from "@/layouts/RightPanel";
import { useActiveSshTarget } from "@/features/terminal/sshTarget";
import { FilesSlot } from "./FilesDock";

const DEFAULT_SIZE: Record<PanelId, number> = { sessions: 18, files: 24, details: 20 };

function parseDrop(v: string | null | undefined): DropTarget | null {
  if (!v) return null;
  const [kind, a, b] = v.split(":");
  if (kind === "group" && a) return { groupId: a };
  if (kind === "side" && (a === "left" || a === "right" || a === "bottom")) return { side: a, index: Number(b) || 0 };
  return null;
}

/** Pointer-driven drag of a panel onto a drop zone (HTML drag & drop is reserved for files). */
function startPanelDrag(p: PanelId, e: React.PointerEvent) {
  if (e.button !== 0 || (e.target as HTMLElement).closest("button[data-no-drag]")) return;
  const { setDragging, move } = useDock.getState();
  const x0 = e.clientX;
  const y0 = e.clientY;
  let started = false;
  const onMove = (ev: PointerEvent) => {
    if (!started && Math.hypot(ev.clientX - x0, ev.clientY - y0) > 6) {
      started = true;
      setDragging(p);
    }
    if (started)
      window.dispatchEvent(new CustomEvent("nexterm:dock-drag", { detail: { x: ev.clientX, y: ev.clientY } }));
  };
  const end = (ev: PointerEvent | KeyboardEvent) => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("keydown", onKey);
    if (!started) return;
    setDragging(null);
    if (ev instanceof PointerEvent) {
      const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest("[data-dock-drop]");
      const target = parseDrop(el?.getAttribute("data-dock-drop"));
      if (target) move(p, target);
    }
  };
  const onKey = (ev: KeyboardEvent) => ev.key === "Escape" && end(ev);
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", end);
  window.addEventListener("keydown", onKey);
}

function DropZone({ target, label, className }: { target: string; label: string; className: string }) {
  const [over, setOver] = useState(false);
  return (
    <div
      data-dock-drop={target}
      onPointerEnter={() => setOver(true)}
      onPointerLeave={() => setOver(false)}
      className={cn(
        "absolute z-50 flex items-center justify-center rounded-md border-2 border-dashed border-accent/70 text-[0.8rem] font-medium text-accent transition-colors",
        over ? "border-accent bg-accent/35" : "bg-accent/15",
        className,
      )}
    >
      <span className="rounded bg-bg px-2 py-0.5 shadow">{label}</span>
    </div>
  );
}

function panelMenu(p: PanelId, side: DockSide, counts: Record<DockSide, number>, t: TFunction) {
  const { move, hide } = useDock.getState();
  const to = (s: DockSide) =>
    move(p, { side: s, index: s === "left" ? counts.left : s === "right" ? 0 : counts.bottom });
  return [
    { label: t("dock.moveLeft"), icon: <PanelLeft />, onSelect: () => to("left"), disabled: side === "left" },
    { label: t("dock.moveRight"), icon: <PanelRight />, onSelect: () => to("right"), disabled: side === "right" },
    { label: t("dock.moveBottom"), icon: <PanelBottom />, onSelect: () => to("bottom"), disabled: side === "bottom" },
    { separator: true as const },
    {
      label: p === "sessions" ? t("dock.collapseIcons") : t("dock.hide"),
      icon: <EyeOff />,
      onSelect: () => (p === "sessions" ? useUi.getState().setSidebarCollapsed(true) : hide(p)),
    },
  ];
}

function GroupView({
  g,
  side,
  layout,
  counts,
}: {
  g: DockGroup;
  side: DockSide;
  layout: LayoutDef;
  counts: Record<DockSide, number>;
}) {
  const t = useT();
  const dragging = useDock((s) => s.dragging);
  const activate = useDock((s) => s.activate);
  const sole = g.panels.length === 1;
  const canMerge = dragging && !(sole && g.panels[0] === dragging) && !g.panels.includes(dragging);
  return (
    <section
      aria-label={t("dock.panel", { title: t(PANEL_TITLE_KEYS[g.active]) })}
      className="relative flex h-full min-w-0 flex-col bg-sidebar"
    >
      <header className="flex h-7 shrink-0 items-center gap-0.5 border-b border-border bg-sidebar pr-1 pl-0.5">
        <div role="tablist" aria-label={t("dock.sideDock", { side })} className="flex min-w-0 flex-1 items-center gap-0.5">
          {g.panels.map((p) => (
            <button
              key={p}
              role="tab"
              aria-selected={p === g.active}
              title={t("dock.dragToMove")}
              onPointerDown={(e) => startPanelDrag(p, e)}
              onClick={() => activate(g.id, p)}
              className={cn(
                "flex h-6 cursor-grab items-center gap-1 rounded px-1.5 text-[0.72rem] font-semibold tracking-wider uppercase select-none active:cursor-grabbing",
                p === g.active ? "text-fg" : "text-muted hover:text-fg-2",
                !sole && p === g.active && "bg-selected",
              )}
            >
              <GripVertical className="size-3 text-muted" />
              {t(PANEL_TITLE_KEYS[p])}
            </button>
          ))}
        </div>
        <DropdownMenu align="end" entries={panelMenu(g.active, side, counts, t)}>
          <button
            data-no-drag
            aria-label={t("dock.panelOptions", { title: t(PANEL_TITLE_KEYS[g.active]) })}
            className="rounded p-0.5 text-muted hover:bg-hover hover:text-fg"
          >
            <MoreHorizontal className="size-3.5" />
          </button>
        </DropdownMenu>
      </header>
      <div className="min-h-0 flex-1">
        {g.active === "sessions" && (
          <Sidebar layout={layout} mode="docked" side={side === "right" ? "right" : "left"} />
        )}
        {g.active === "files" && <FilesSlot />}
        {g.active === "details" && <RightPanel />}
      </div>
      {canMerge && (
        <DropZone
          target={`group:${g.id}`}
          label={t("dock.groupWith", { panels: g.panels.map((p) => t(PANEL_TITLE_KEYS[p])).join(", ") })}
          className="top-1/4 right-20 bottom-1/4 left-20"
        />
      )}
    </section>
  );
}

const handleH = "w-px bg-border transition-colors hover:bg-accent data-[resize-handle-state=drag]:bg-accent";
const handleV = "h-px bg-border transition-colors hover:bg-accent data-[resize-handle-state=drag]:bg-accent";

/** Docks around the main area: panels side by side, grouped as tabs, or at the bottom. */
export function DockArea({ layout, children }: { layout: LayoutDef; children: React.ReactNode }) {
  const t = useT();
  const docks = useDock((s) => s.docks);
  const dragging = useDock((s) => s.dragging);
  const collapsed = useUi((s) => s.sidebarCollapsed);
  const files = !!useActiveSshTarget();
  const rail = collapsed || layout.sidebarMode === "rail";
  const [ghost, setGhost] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!dragging) return setGhost(null);
    const on = (e: Event) => setGhost((e as CustomEvent<{ x: number; y: number }>).detail);
    window.addEventListener("nexterm:dock-drag", on);
    return () => window.removeEventListener("nexterm:dock-drag", on);
  }, [dragging]);

  // Ctrl+Shift+F while Sessions is a background tab of its group: bring it forward, then focus.
  useEffect(() => {
    const on = () => {
      const at = findPanel(useDock.getState().docks, "sessions");
      if (at && at.group.active !== "sessions") {
        useDock.getState().activate(at.group.id, "sessions");
        setTimeout(() => window.dispatchEvent(new Event("nexterm:focus-session-search")), 0);
      }
    };
    window.addEventListener("nexterm:focus-session-search", on);
    return () => window.removeEventListener("nexterm:focus-session-search", on);
  }, []);

  const available = (p: PanelId) =>
    !docks.hidden.includes(p) && (p === "sessions" ? !rail : p === "files" ? files : true);
  const visible = (side: DockSide) =>
    docks[side].flatMap((g) => {
      const panels = g.panels.filter(available);
      return panels.length ? [{ ...g, panels, active: panels.includes(g.active) ? g.active : panels[0] }] : [];
    });
  const L = visible("left");
  const R = visible("right");
  const B = visible("bottom");
  const counts = { left: docks.left.length, right: docks.right.length, bottom: docks.bottom.length };
  const key = (gs: DockGroup[]) => gs.map((g) => `${g.id}=${g.panels.join("+")}`).join(",");
  const sessionsSide = findPanel(docks, "sessions")?.side === "right" ? "right" : "left";
  const size = (g: DockGroup) => DEFAULT_SIZE[g.active];

  const railNav = rail && <Sidebar layout={layout} mode="rail" side={sessionsSide} />;
  const row = (
    <PanelGroup direction="horizontal" autoSaveId={`nexterm-dock-h:${key(L)}|${key(R)}`}>
      {L.map((g, i) => (
        <Fragment key={g.id}>
          <Panel id={g.id} order={i} minSize={8} defaultSize={size(g)}>
            <GroupView g={g} side="left" layout={layout} counts={counts} />
          </Panel>
          <PanelResizeHandle className={handleH} />
        </Fragment>
      ))}
      <Panel id="main" order={100} minSize={25}>
        <div className="relative h-full">
          {children}
          {dragging && L.length > 0 && (
            <DropZone
              target={`side:left:${counts.left}`}
              label="Beside, left"
              className="top-1/4 bottom-1/4 left-3 w-28"
            />
          )}
          {dragging && R.length > 0 && (
            <DropZone target="side:right:0" label="Beside, right" className="top-1/4 right-3 bottom-1/4 w-28" />
          )}
        </div>
      </Panel>
      {R.map((g, i) => (
        <Fragment key={g.id}>
          <PanelResizeHandle className={handleH} />
          <Panel id={g.id} order={200 + i} minSize={8} defaultSize={size(g)}>
            <GroupView g={g} side="right" layout={layout} counts={counts} />
          </Panel>
        </Fragment>
      ))}
    </PanelGroup>
  );

  return (
    <div className="relative flex min-h-0 flex-1">
      {sessionsSide === "left" && railNav}
      <div className="min-w-0 flex-1">
        <PanelGroup direction="vertical" autoSaveId={`nexterm-dock-v:${B.length > 0}`}>
          <Panel id="dock-row" order={1} minSize={30}>
            {row}
          </Panel>
          {B.length > 0 && (
            <>
              <PanelResizeHandle className={handleV} />
              <Panel id="dock-bottom" order={2} minSize={10} defaultSize={30}>
                <PanelGroup direction="horizontal" autoSaveId={`nexterm-dock-b:${key(B)}`}>
                  {B.map((g, i) => (
                    <Fragment key={g.id}>
                      {i > 0 && <PanelResizeHandle className={handleH} />}
                      <Panel id={g.id} order={i} minSize={10}>
                        <GroupView g={g} side="bottom" layout={layout} counts={counts} />
                      </Panel>
                    </Fragment>
                  ))}
                </PanelGroup>
              </Panel>
            </>
          )}
        </PanelGroup>
      </div>
      {sessionsSide === "right" && railNav}
      {dragging && (
        <>
          <div className="pointer-events-none fixed inset-0 z-[45] bg-bg/55" aria-hidden />
          <DropZone
            target="side:left:0"
            label={t("dock.dockLeft")}
            className="top-2 bottom-20 left-2 w-16 [&>span]:[writing-mode:vertical-rl]"
          />
          <DropZone
            target={`side:right:${counts.right}`}
            label={t("dock.dockRight")}
            className="top-2 right-2 bottom-20 w-16 [&>span]:[writing-mode:vertical-rl]"
          />
          <DropZone
            target={`side:bottom:${counts.bottom}`}
            label={t("dock.dockBottom")}
            className="right-2 bottom-2 left-2 h-16"
          />
          {ghost && (
            <div
              className="pointer-events-none fixed z-[60] rounded-md border border-accent bg-panel px-2 py-1 text-[0.8rem] font-medium text-fg shadow-lg"
              style={{ left: ghost.x + 12, top: ghost.y + 12 }}
            >
              {t(PANEL_TITLE_KEYS[dragging])}
            </div>
          )}
        </>
      )}
    </div>
  );
}
