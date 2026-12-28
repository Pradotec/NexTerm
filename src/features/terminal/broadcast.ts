// Broadcast groups: which panes a keystroke (or a quick-sent command) typed in
// one pane is mirrored to. The old model was a single global `syncInput` boolean
// that fanned input out to *every* pane of a tab. Groups let a user mirror input
// to a named subset instead, while the global toggle stays the master switch and,
// with no groups assigned, keeps the original "all panes" behaviour.
//
// The target resolution is a pure function so it can be unit-tested in isolation
// from xterm, the store and the backend (see __tests__/broadcast.test.ts).

/** The named broadcast groups a pane can be assigned to. "All" is implicit (no group). */
export const BROADCAST_GROUPS = ["A", "B", "C", "D"] as const;
export type BroadcastGroupId = (typeof BROADCAST_GROUPS)[number];

/** A distinct, theme-neutral colour per group, for badges and group chips. */
export const GROUP_COLORS: Record<string, string> = {
  A: "#3b82f6", // blue
  B: "#22c55e", // green
  C: "#f59e0b", // amber
  D: "#a855f7", // violet
};

/** Colour for a group id, falling back to the accent token for unknown ids. */
export function groupColor(groupId: string): string {
  return GROUP_COLORS[groupId] ?? "var(--color-accent)";
}

export interface BroadcastResolveInput {
  /** The pane the input was typed in. */
  sourceId: string;
  /** paneId -> groupId for every pane in the tab that has an explicit group. */
  groups: Record<string, string>;
  /** Pane ids eligible to receive the input (e.g. connected) in the same tab. */
  eligibleIds: string[];
  /** The global broadcast master toggle. */
  syncInput: boolean;
}

/**
 * Pure resolver: the set of pane ids that receive the input typed in `sourceId`,
 * INCLUDING the source itself (the source always receives what is typed there).
 * Callers mirror the result minus the source into the other panes.
 *
 * Semantics (backward-compatible with the old global `syncInput`):
 *  - master toggle off .............................. just the source (no mirroring)
 *  - toggle on, no groups active .................... every eligible pane (implicit "All" group)
 *  - toggle on, source assigned to group G ......... every eligible pane in G (source included)
 *  - toggle on, source ungrouped while groups exist . just the source (no mirroring)
 */
export function resolveBroadcastTargets({ sourceId, groups, eligibleIds, syncInput }: BroadcastResolveInput): string[] {
  if (!syncInput) return [sourceId];
  // Source is always a recipient, whether or not it was listed as eligible.
  const eligible = eligibleIds.includes(sourceId) ? eligibleIds : [...eligibleIds, sourceId];
  const anyGrouped = Object.keys(groups).length > 0;
  if (!anyGrouped) return eligible; // "All" group — original behaviour.
  const g = groups[sourceId];
  if (!g) return [sourceId]; // grouping active but this pane is in no group.
  return eligible.filter((id) => groups[id] === g);
}
