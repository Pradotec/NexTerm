import { describe, expect, it } from "vitest";
import { resolveBroadcastTargets } from "@/features/terminal/broadcast";

const ids = ["p1", "p2", "p3", "p4"];

describe("resolveBroadcastTargets", () => {
  it("master toggle off: only the source receives input (no mirroring)", () => {
    expect(resolveBroadcastTargets({ sourceId: "p1", groups: {}, eligibleIds: ids, syncInput: false })).toEqual(["p1"]);
    // Groups are ignored entirely while the master switch is off.
    expect(
      resolveBroadcastTargets({ sourceId: "p1", groups: { p1: "A", p2: "A" }, eligibleIds: ids, syncInput: false }),
    ).toEqual(["p1"]);
  });

  it("toggle on, no groups: every eligible pane (backward-compatible 'All')", () => {
    expect(resolveBroadcastTargets({ sourceId: "p1", groups: {}, eligibleIds: ids, syncInput: true })).toEqual(ids);
  });

  it("toggle on, no groups: only connected (eligible) panes receive", () => {
    expect(resolveBroadcastTargets({ sourceId: "p1", groups: {}, eligibleIds: ["p1", "p3"], syncInput: true })).toEqual(
      ["p1", "p3"],
    );
  });

  it("source in group G: every eligible pane in G, source included", () => {
    const groups = { p1: "A", p2: "A", p3: "B", p4: "A" };
    const targets = resolveBroadcastTargets({ sourceId: "p1", groups, eligibleIds: ids, syncInput: true });
    expect(new Set(targets)).toEqual(new Set(["p1", "p2", "p4"]));
    expect(targets).not.toContain("p3");
  });

  it("source in group G: disconnected group members are excluded", () => {
    const groups = { p1: "A", p2: "A", p4: "A" };
    // p2 is not eligible (disconnected): it must not be targeted.
    const targets = resolveBroadcastTargets({ sourceId: "p1", groups, eligibleIds: ["p1", "p4"], syncInput: true });
    expect(new Set(targets)).toEqual(new Set(["p1", "p4"]));
  });

  it("ungrouped source while groups exist: no mirroring (just the source)", () => {
    const groups = { p2: "A", p3: "A" }; // p1 has no group
    expect(resolveBroadcastTargets({ sourceId: "p1", groups, eligibleIds: ids, syncInput: true })).toEqual(["p1"]);
  });

  it("always includes the source even when it is not in the eligible list", () => {
    expect(
      resolveBroadcastTargets({ sourceId: "p1", groups: {}, eligibleIds: ["p2", "p3"], syncInput: true }),
    ).toContain("p1");
  });

  it("a lone pane in its group only reaches itself", () => {
    const groups = { p1: "A", p2: "B" };
    expect(resolveBroadcastTargets({ sourceId: "p1", groups, eligibleIds: ids, syncInput: true })).toEqual(["p1"]);
  });
});
