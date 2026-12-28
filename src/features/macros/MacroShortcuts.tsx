import { useEffect, useState } from "react";
import { Play } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { useMacros } from "@/hooks/useData";
import { matches } from "@/lib/shortcuts";
import { leaves, useWorkspace } from "@/stores/workspace";
import { useTerminals } from "@/stores/terminals";
import { resolveBroadcastTargets } from "@/features/terminal/broadcast";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { hasConditions, previewLines } from "@/features/multi-exec/targets";
import { t as tt, useT } from "@/lib/i18n";
import type { Macro } from "@/types";

interface Pending {
  macro: Macro;
  terminalIds: string[];
  label: string;
  dangerous: string | null;
}

/** Terminals a macro shortcut targets: the focused pane's broadcast group when
 *  synchronized input is on (all panes with no groups assigned), otherwise the
 *  focused pane only. */
function activeTargets(): { ids: string[]; label: string } {
  const ws = useWorkspace.getState();
  const tab = ws.tabs.find((t) => t.id === ws.activeTabId);
  if (tab?.kind !== "terminal" || !tab.root) return { ids: [], label: "" };
  const t = useTerminals.getState();
  const all = leaves(tab.root);
  const sourceId = tab.activePaneId ?? all[0].id;
  const groups: Record<string, string> = {};
  for (const l of all) {
    const g = t.paneGroups[l.id];
    if (g) groups[l.id] = g;
  }
  const panes = resolveBroadcastTargets({ sourceId, groups, eligibleIds: all.map((l) => l.id), syncInput: t.syncInput });
  const ids = panes.map((p) => t.panes[p]).filter((p) => p?.status === "connected" && p.terminalId).map((p) => p!.terminalId!);
  return { ids, label: panes.length > 1 ? tt("macroRun.allPanes", { title: tab.title }) : tab.title };
}

/**
 * Macro keyboard shortcuts. A shortcut never runs anything directly: it opens
 * a preview of the commands and the target terminal, and Enter confirms.
 */
export function MacroShortcutHost() {
  const tr = useT();
  const macros = useMacros();
  const [pending, setPending] = useState<Pending | null>(null);

  useEffect(() => {
    const list = (macros.data ?? []).filter((m) => m.shortcut);
    if (!list.length) return;
    const onKey = async (e: KeyboardEvent) => {
      const m = list.find((x) => matches(e, x.shortcut!));
      if (!m) return;
      e.preventDefault();
      e.stopPropagation();
      if (hasConditions(m.steps)) {
        toast.warning(tt("macroRun.notRun", { name: m.name }), { description: tt("exec.conditionalMessage") });
        return;
      }
      const { ids, label } = activeTargets();
      if (!ids.length) {
        toast.warning(tt("macroRun.notRun", { name: m.name }), { description: tt("macroRun.focusFirst") });
        return;
      }
      const dangerous = await api.checkDangerous(m.steps.filter((s) => s.kind === "command").map((s) => s.value)).catch(() => null);
      setPending({ macro: m, terminalIds: ids, label, dangerous });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [macros.data]);

  const run = async () => {
    if (!pending) return;
    const { macro, terminalIds, dangerous } = pending;
    setPending(null);
    let live = [...terminalIds];
    try {
      for (const step of macro.steps) {
        if (step.kind === "delay") {
          await new Promise((r) => setTimeout(r, Math.min(Number(step.value) || 0, 600_000)));
          continue;
        }
        const missed = await api.terminalsBroadcast(live, `${step.value}\r`, !!dangerous, "macro");
        live = live.filter((id) => !missed.includes(id));
        if (!live.length) {
          toast.warning(tt("macroRun.stopped", { name: macro.name }), { description: tt("macroRun.disconnected") });
          return;
        }
      }
      api.logMacroRun(macro.name, live.length).catch(() => {});
    } catch (e) {
      toast.error(toAppError(e).message);
    }
  };

  return (
    <Dialog open={!!pending} onOpenChange={(o) => !o && setPending(null)}>
      <DialogContent
        title={tr("macroRun.title", { name: pending?.macro.name ?? "" })}
        description={tr("macroRun.target", { label: pending?.label ?? "" })}
        className="w-[520px]"
      >
        <DialogBody className="space-y-2">
          {pending?.dangerous && <p className="rounded border border-error/40 bg-error/10 px-3 py-2 text-error">⚠ {pending.dangerous}</p>}
          <pre className="max-h-64 overflow-auto rounded bg-bg px-3 py-2 font-mono text-[0.8rem] text-fg-2">{pending && previewLines(pending.macro.steps).join("\n")}</pre>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setPending(null)}>
            {tr("common.cancel")}
          </Button>
          <Button autoFocus variant={pending?.dangerous ? "danger" : "default"} onClick={run}>
            <Play /> {tr("macroRun.run")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
