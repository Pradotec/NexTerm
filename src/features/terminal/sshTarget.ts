import { useTerminals } from "@/stores/terminals";
import { leaves, useWorkspace, type Tab } from "@/stores/workspace";

export interface SshTarget {
  terminalId: string;
  title: string;
  sessionId: string | null;
}

/** The SSH terminal whose files and statistics are shown: the focused pane, else the first connected SSH pane. */
export function useSshTarget(tab: Tab | undefined): SshTarget | null {
  const panes = useTerminals((s) => s.panes);
  if (!tab?.root) return null;
  const ssh = leaves(tab.root).filter((l) => l.spec.kind === "ssh");
  const ready = (id: string) => panes[id]?.status === "connected" && !!panes[id]?.terminalId;
  const pick = ssh.find((l) => l.id === tab.activePaneId && ready(l.id)) ?? ssh.find((l) => ready(l.id));
  if (!pick) return null;
  const sessionId = "sessionId" in pick.spec ? (pick.spec.sessionId ?? null) : null;
  return { terminalId: panes[pick.id]!.terminalId!, title: tab.title, sessionId };
}

export function useActiveSshTarget(): SshTarget | null {
  const tab = useWorkspace((s) => s.tabs.find((t) => t.id === s.activeTabId));
  return useSshTarget(tab?.kind === "terminal" ? tab : undefined);
}
