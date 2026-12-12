import { describe, expect, it } from "vitest";
import { LAYOUTS, layoutById } from "@/lib/layouts";
import { defaultDocks, findPanel, movePanel, setHidden, validateDocks, type DockLayout } from "@/stores/dock";

const studio = () => defaultDocks(LAYOUTS[0]);
const ids = (d: DockLayout) => ({
  left: d.left.map((g) => g.panels.join("+")),
  right: d.right.map((g) => g.panels.join("+")),
  bottom: d.bottom.map((g) => g.panels.join("+")),
});

describe("dock arrangement", () => {
  it("each layout places every panel once", () => {
    for (const l of LAYOUTS) expect(validateDocks(defaultDocks(l))).not.toBeNull();
    expect(ids(defaultDocks(layoutById("mirrored")))).toEqual({
      left: ["details"],
      right: ["files", "sessions"],
      bottom: [],
    });
    expect(ids(defaultDocks(layoutById("classic"))).left).toEqual(["sessions+files"]);
  });

  it("moves a panel to another side, beside or at the edge", () => {
    let d = movePanel(studio(), "files", { side: "right", index: 0 });
    expect(ids(d)).toEqual({ left: ["sessions"], right: ["files", "details"], bottom: [] });
    d = movePanel(d, "sessions", { side: "bottom", index: 0 });
    expect(ids(d)).toEqual({ left: [], right: ["files", "details"], bottom: ["sessions"] });
  });

  it("reorders on the same side", () => {
    const d = movePanel(studio(), "sessions", { side: "left", index: 2 });
    expect(ids(d).left).toEqual(["files", "sessions"]);
  });

  it("groups panels as tabs and ungroups them", () => {
    const s = studio();
    let d = movePanel(s, "files", { groupId: s.left[0].id });
    expect(ids(d).left).toEqual(["sessions+files"]);
    expect(d.left[0].active).toBe("files");
    d = movePanel(d, "files", { side: "bottom", index: 0 });
    expect(ids(d)).toMatchObject({ left: ["sessions"], bottom: ["files"] });
    expect(d.left[0].active).toBe("sessions");
  });

  it("moving a hidden panel shows it again and keeps its place when hidden", () => {
    let d = setHidden(studio(), "files", true);
    expect(findPanel(d, "files")?.side).toBe("left");
    d = movePanel(d, "details", { side: "left", index: 0 });
    expect(d.hidden).not.toContain("details");
  });

  it("rejects malformed or incomplete stored arrangements", () => {
    expect(validateDocks(null)).toBeNull();
    expect(validateDocks({ left: [], right: [], bottom: [], hidden: [] })).toBeNull();
    const dup = studio();
    dup.right = [{ id: "x", panels: ["sessions"], active: "sessions" }];
    expect(validateDocks(dup)).toBeNull();
    const ok = validateDocks({ ...studio(), hidden: ["sessions", "files", "bogus"] });
    expect(ok?.hidden).toEqual(["files"]);
  });
});
