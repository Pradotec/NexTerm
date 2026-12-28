// Cross-pane search: when the find box is in "All panes" mode, Enter / next /
// prev cycle matches across every pane of the active tab instead of looping
// within the focused pane. xterm's SearchAddon always wraps within a single
// pane, so the component steps through a pane's own matches until it wraps past
// the boundary (last match going forward, first going backward) and only THEN
// hands off to the next pane in the tab's deterministic leaves() order.
//
// The two decisions below — "did this step wrap past the pane's boundary?" and
// "which pane do we jump to next?" — are pure so they can be unit-tested in
// isolation from xterm, the stores and the backend (see __tests__).

/** Search direction: forward (next) or backward (previous). */
export type SearchDirection = 1 | -1;

/** A match position in buffer coordinates (xterm rows/cols are 1-based). */
export interface MatchPosition {
  row: number;
  col: number;
}

/** Orders two buffer positions: <0 if a is before b, 0 if equal, >0 if after. */
export function comparePosition(a: MatchPosition, b: MatchPosition): number {
  return a.row !== b.row ? a.row - b.row : a.col - b.col;
}

/**
 * Whether a find step wrapped past the current pane's boundary, so the caller
 * should cross to another pane. Given the active match position BEFORE and AFTER
 * a findNext/findPrevious inside one pane:
 *  - forward (dir 1): wrapped when the new position is not strictly after the old
 *    one — it looped back to the top, or a single match re-selected itself.
 *  - backward (dir -1): wrapped when the new position is not strictly before it.
 *
 * With no prior position (`before` null — the pane had no selection yet) a step
 * is never a wrap: the pane just gained its first active match.
 */
export function crossedPaneBoundary(
  before: MatchPosition | null,
  after: MatchPosition | null,
  dir: SearchDirection,
): boolean {
  if (!before || !after) return false;
  const cmp = comparePosition(after, before);
  return dir === 1 ? cmp <= 0 : cmp >= 0;
}

/**
 * Index (into an ordered pane list of length `length`) of the next pane to search.
 * The scan starts one step away from `current` in direction `dir` and wraps
 * around, skipping panes for which `hasMatch(index)` is false. It probes at most
 * `length` panes, so when no OTHER pane has a match it can land back on `current`
 * (the single-pane wrap case); it returns -1 only when NO pane has a match.
 *
 * `hasMatch` is a predicate kept pure for testing; the component passes one that
 * actually probes a pane's SearchAddon (a falsy return means "no match there").
 *
 * @param length  number of panes in the ordered list
 * @param current index of the pane currently holding the active match (any value
 *                is tolerated; it is normalised into range)
 * @param dir     scan direction
 * @param hasMatch reports whether the pane at a given index has at least one match
 */
export function nextMatchingPane(
  length: number,
  current: number,
  dir: SearchDirection,
  hasMatch: (index: number) => boolean,
): number {
  if (length <= 0) return -1;
  const base = ((current % length) + length) % length;
  for (let step = 1; step <= length; step++) {
    const idx = (((base + dir * step) % length) + length) % length;
    if (hasMatch(idx)) return idx;
  }
  return -1;
}
