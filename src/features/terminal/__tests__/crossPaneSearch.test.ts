import { describe, expect, it } from "vitest";
import {
  comparePosition,
  crossedPaneBoundary,
  nextMatchingPane,
  type MatchPosition,
} from "@/features/terminal/crossPaneSearch";

describe("comparePosition", () => {
  it("orders by row first, then column", () => {
    expect(comparePosition({ row: 1, col: 5 }, { row: 2, col: 1 })).toBeLessThan(0);
    expect(comparePosition({ row: 3, col: 1 }, { row: 2, col: 9 })).toBeGreaterThan(0);
    expect(comparePosition({ row: 2, col: 1 }, { row: 2, col: 4 })).toBeLessThan(0);
    expect(comparePosition({ row: 2, col: 7 }, { row: 2, col: 7 })).toBe(0);
  });
});

describe("crossedPaneBoundary", () => {
  const a: MatchPosition = { row: 5, col: 2 };

  it("never crosses when there was no prior selection", () => {
    expect(crossedPaneBoundary(null, a, 1)).toBe(false);
    expect(crossedPaneBoundary(null, a, -1)).toBe(false);
    expect(crossedPaneBoundary(a, null, 1)).toBe(false);
  });

  it("forward: advancing to a later match stays in the pane", () => {
    expect(crossedPaneBoundary(a, { row: 6, col: 0 }, 1)).toBe(false);
    expect(crossedPaneBoundary(a, { row: 5, col: 9 }, 1)).toBe(false);
  });

  it("forward: wrapping back to an earlier/equal match crosses", () => {
    expect(crossedPaneBoundary(a, { row: 1, col: 0 }, 1)).toBe(true); // looped to top
    expect(crossedPaneBoundary(a, { row: 5, col: 2 }, 1)).toBe(true); // single match re-selected
  });

  it("backward: moving to an earlier match stays in the pane", () => {
    expect(crossedPaneBoundary(a, { row: 4, col: 9 }, -1)).toBe(false);
    expect(crossedPaneBoundary(a, { row: 5, col: 0 }, -1)).toBe(false);
  });

  it("backward: wrapping to a later/equal match crosses", () => {
    expect(crossedPaneBoundary(a, { row: 9, col: 0 }, -1)).toBe(true); // looped to bottom
    expect(crossedPaneBoundary(a, { row: 5, col: 2 }, -1)).toBe(true);
  });
});

describe("nextMatchingPane", () => {
  it("returns -1 when there are no panes or none match", () => {
    expect(nextMatchingPane(0, 0, 1, () => true)).toBe(-1);
    expect(nextMatchingPane(3, 0, 1, () => false)).toBe(-1);
  });

  it("forward: picks the next pane with a match", () => {
    expect(nextMatchingPane(4, 0, 1, () => true)).toBe(1);
  });

  it("backward: picks the previous pane with a match (wrapping)", () => {
    expect(nextMatchingPane(4, 0, -1, () => true)).toBe(3);
  });

  it("skips panes without a match", () => {
    // Only pane 2 and 3 have matches; from pane 0 forward we reach pane 2.
    const has = (i: number) => i === 2 || i === 3;
    expect(nextMatchingPane(4, 0, 1, has)).toBe(2);
    // From pane 3 forward, wrap past 0 and 1 (no match) to 2.
    expect(nextMatchingPane(4, 3, 1, has)).toBe(2);
  });

  it("wraps around the ring", () => {
    expect(nextMatchingPane(3, 2, 1, () => true)).toBe(0);
    expect(nextMatchingPane(3, 0, -1, () => true)).toBe(2);
  });

  it("can land back on the current pane when it is the only one with a match", () => {
    const has = (i: number) => i === 1;
    expect(nextMatchingPane(3, 1, 1, has)).toBe(1);
    expect(nextMatchingPane(3, 1, -1, has)).toBe(1);
  });

  it("probes candidates in order and stops at the first match (forward)", () => {
    const probed: number[] = [];
    const idx = nextMatchingPane(4, 0, 1, (i) => {
      probed.push(i);
      return i === 3;
    });
    expect(idx).toBe(3);
    expect(probed).toEqual([1, 2, 3]); // never probes beyond the first hit
  });

  it("normalises an out-of-range current index", () => {
    expect(nextMatchingPane(3, 7, 1, () => true)).toBe(2); // 7 % 3 == 1 → next is 2
    expect(nextMatchingPane(3, -1, 1, () => true)).toBe(0); // -1 → 2 → next is 0
  });
});
