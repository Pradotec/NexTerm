import { useMemo } from "react";
import { leaves, useWorkspace } from "@/stores/workspace";
import { useTerminals } from "@/stores/terminals";

export interface TerminalTarget {
  paneId: string;
  terminalId: string | null;
  label: string;
  sessionId: string | null;
  environment: string | null;
  connected: boolean;
}

/** Every terminal pane currently open in the workspace, connected or not. */
export function useTerminalTargets(): TerminalTarget[] {
  const tabs = useWorkspace((s) => s.tabs);
  const panes = useTerminals((s) => s.panes);
  return useMemo(() => {
    const out: TerminalTarget[] = [];
    for (const tab of tabs) {
      if (tab.kind !== "terminal" || !tab.root) continue;
      const ls = leaves(tab.root);
      ls.forEach((leaf, i) => {
        const rt = panes[leaf.id];
        out.push({
          paneId: leaf.id,
          terminalId: rt?.terminalId ?? null,
          label: ls.length > 1 ? `${tab.title} · pane ${i + 1}` : tab.title,
          sessionId: tab.sessionId ?? null,
          environment: tab.environment ?? null,
          connected: rt?.status === "connected" && !!rt.terminalId,
        });
      });
    }
    return out;
  }, [tabs, panes]);
}

/** Commands of a step list, as the user will see them in a preview. */
export function previewLines(steps: { kind: "command" | "delay"; value: string; condition?: string }[]): string[] {
  return steps.map((s) =>
    s.kind === "delay"
      ? `# wait ${s.value} ms`
      : s.condition === "if_succeeded"
        ? `# only if the previous command succeeded:\n${s.value}`
        : s.condition === "if_failed"
          ? `# only if the previous command failed:\n${s.value}`
          : s.value,
  );
}

/** Conditional steps need exit codes, which typing into a terminal cannot observe. */
export function hasConditions(steps: { kind: string; condition?: string }[]): boolean {
  return steps.some((s) => s.kind === "command" && s.condition && s.condition !== "always");
}

export const CONDITIONAL_TERMINAL_MESSAGE =
  "This macro has conditional steps, which need exit codes: run it on servers instead of typing it into terminals.";

/** Splits a text box into command steps: one non-empty line per step. */
export function linesToSteps(text: string) {
  return text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0)
    .map((value) => ({ kind: "command" as const, value }));
}
