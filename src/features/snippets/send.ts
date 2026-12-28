// Quick-send plumbing: resolve which terminals a snippet should reach and write
// the (placeholder-expanded) command into each via the existing broadcast path.

import { api } from "@/lib/ipc";
import { leaves, useWorkspace } from "@/stores/workspace";
import { useTerminals } from "@/stores/terminals";
import { resolveBroadcastTargets } from "@/features/terminal/broadcast";
import { t as tt } from "@/lib/i18n";
import type { Session, Snippet } from "@/types";
import { contextFromSession, expandPlaceholders } from "./placeholders";

export interface SnippetTarget {
  terminalId: string;
  /** Session bound to the pane (null for a local shell), used for placeholders. */
  sessionId: string | null;
}

export interface SnippetTargeting {
  targets: SnippetTarget[];
  label: string;
  /** True when synchronized input fanned the send out to more than one pane. */
  synced: boolean;
}

/**
 * Terminals a snippet targets: every *connected* pane of the active terminal tab
 * when synchronized input is on, otherwise just the focused pane. Mirrors how
 * macros choose their targets.
 */
export function snippetTargets(): SnippetTargeting {
  const ws = useWorkspace.getState();
  const tab = ws.tabs.find((t) => t.id === ws.activeTabId);
  if (tab?.kind !== "terminal" || !tab.root) return { targets: [], label: "", synced: false };
  const term = useTerminals.getState();
  const all = leaves(tab.root);
  const sourceId = tab.activePaneId ?? all[0].id;
  // Resolve recipients from the active pane's broadcast group (same model as
  // live keystroke mirroring), so a group-scoped sync fans the snippet out to
  // exactly that group, and the ungrouped "All" case stays all panes.
  const groups: Record<string, string> = {};
  for (const l of all) {
    const g = term.paneGroups[l.id];
    if (g) groups[l.id] = g;
  }
  const paneIds = resolveBroadcastTargets({
    sourceId,
    groups,
    eligibleIds: all.map((l) => l.id),
    syncInput: term.syncInput,
  });
  const specById = new Map(all.map((l) => [l.id, l.spec]));
  const targets: SnippetTarget[] = [];
  for (const paneId of paneIds) {
    const pane = term.panes[paneId];
    if (pane?.status !== "connected" || !pane.terminalId) continue;
    const spec = specById.get(paneId);
    const sessionId = spec && "sessionId" in spec ? (spec.sessionId ?? null) : null;
    targets.push({ terminalId: pane.terminalId, sessionId });
  }
  const synced = paneIds.length > 1;
  return { targets, label: synced ? tt("snippets.allPanes", { title: tab.title }) : tab.title, synced };
}

/** The command a target will receive, with placeholders resolved against its own session. */
export function expandForTarget(command: string, target: SnippetTarget, sessions: Session[]): string {
  const session = target.sessionId ? sessions.find((s) => s.id === target.sessionId) : null;
  return expandPlaceholders(command, contextFromSession(session));
}

/**
 * Writes the snippet into every target. Placeholders are expanded per pane so a
 * fan-out to several hosts resolves `{{host}}` correctly for each. Sent with a
 * trailing carriage return so the command runs, matching macro quick-send.
 */
export async function sendSnippetToTerminals(
  snippet: Snippet,
  targets: SnippetTarget[],
  sessions: Session[],
  confirmDangerous: boolean,
): Promise<{ sent: number; skipped: number }> {
  let sent = 0;
  let skipped = 0;
  for (const target of targets) {
    const text = expandForTarget(snippet.command, target, sessions);
    const missed = await api.terminalsBroadcast([target.terminalId], `${text}\r`, confirmDangerous, "snippet");
    if (missed.includes(target.terminalId)) skipped++;
    else sent++;
  }
  return { sent, skipped };
}
