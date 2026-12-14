import { useMemo } from "react";
import { leaves, useWorkspace } from "@/stores/workspace";
import { useTerminals } from "@/stores/terminals";

/**
 * The set of session ids with at least one terminal pane currently connected.
 *
 * This is the same real runtime state the Dashboard reads for "Open
 * connections": a session counts as online only when one of its open terminal
 * panes reports status "connected". Nothing here is invented — sessions with no
 * open, connected pane are simply absent from the set.
 */
export function useConnectedSessionIds(): Set<string> {
  const tabs = useWorkspace((s) => s.tabs);
  const panes = useTerminals((s) => s.panes);
  return useMemo(() => {
    const ids = new Set<string>();
    for (const t of tabs) {
      if (t.kind === "terminal" && t.root) {
        for (const leaf of leaves(t.root)) {
          const sid = leaf.spec.sessionId;
          if (sid && panes[leaf.id]?.status === "connected") ids.add(sid);
        }
      }
    }
    return ids;
  }, [tabs, panes]);
}
