import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildPresetTree,
  leaves,
  presetCellCount,
  removeNode,
  splitNode,
  useWorkspace,
  type PaneNode,
} from "@/stores/workspace";

const reset = () =>
  useWorkspace.setState({ tabs: [{ id: "dashboard", kind: "dashboard", title: "Dashboard" }], activeTabId: "dashboard", closedTabs: [] });

describe("workspace tabs", () => {
  beforeEach(reset);

  it("opens singleton views only once", () => {
    const ws = useWorkspace.getState();
    ws.openView("settings");
    ws.openView("settings");
    expect(useWorkspace.getState().tabs.filter((t) => t.kind === "settings")).toHaveLength(1);
    expect(useWorkspace.getState().activeTabId).toBe("settings");
  });

  it("opens, cycles, closes and reopens terminal tabs", () => {
    const ws = useWorkspace.getState();
    const t1 = ws.openTerminal({ kind: "local" }, "one");
    const t2 = ws.openTerminal({ kind: "ssh", sessionId: "s1" }, "two");
    expect(useWorkspace.getState().activeTabId).toBe(t2);
    ws.cycleTab(1);
    expect(useWorkspace.getState().activeTabId).toBe("dashboard");
    ws.cycleTab(-1);
    expect(useWorkspace.getState().activeTabId).toBe(t2);

    ws.closeTab(t2);
    expect(useWorkspace.getState().tabs.map((t) => t.id)).toEqual(["dashboard", t1]);
    expect(useWorkspace.getState().activeTabId).toBe(t1);

    ws.reopenClosedTab();
    const s = useWorkspace.getState();
    const reopened = s.tabs[s.tabs.length - 1];
    expect(reopened.title).toBe("two");
    expect(reopened.id).not.toBe(t2); // fresh tab => fresh connection
    expect(s.closedTabs).toHaveLength(0);
  });

  it("reorders, renames and duplicates tabs", () => {
    const ws = useWorkspace.getState();
    const t1 = ws.openTerminal({ kind: "local" }, "one");
    ws.moveTab(t1, "dashboard");
    expect(useWorkspace.getState().tabs[0].id).toBe(t1);
    ws.renameTab(t1, "  renamed ");
    expect(useWorkspace.getState().tabs[0].title).toBe("renamed");
    ws.renameTab(t1, "   ");
    expect(useWorkspace.getState().tabs[0].title).toBe("renamed");
    ws.duplicateTab(t1);
    expect(useWorkspace.getState().tabs.filter((t) => t.title === "renamed")).toHaveLength(2);
  });

  it("splits and closes panes", () => {
    const ws = useWorkspace.getState();
    const id = ws.openTerminal({ kind: "local" }, "split me");
    const first = useWorkspace.getState().tabs.find((t) => t.id === id)!.activePaneId!;
    ws.splitPane(id, first, "horizontal");
    let tab = useWorkspace.getState().tabs.find((t) => t.id === id)!;
    expect(leaves(tab.root!)).toHaveLength(2);
    ws.splitPane(id, tab.activePaneId!, "vertical");
    tab = useWorkspace.getState().tabs.find((t) => t.id === id)!;
    expect(leaves(tab.root!)).toHaveLength(3);
    for (const l of leaves(tab.root!)) ws.closePane(id, l.id);
    expect(useWorkspace.getState().tabs.find((t) => t.id === id)).toBeUndefined();
  });
});

describe("pane tree helpers", () => {
  const leaf = (id: string): PaneNode => ({ type: "leaf", id, spec: { kind: "local" } });
  it("inserts siblings in the same direction instead of nesting", () => {
    let root: PaneNode = leaf("a");
    root = splitNode(root, "a", "horizontal", { kind: "local" }, "b");
    root = splitNode(root, "b", "horizontal", { kind: "local" }, "c");
    expect(root.type).toBe("split");
    expect(root.type === "split" && root.children.map((c) => c.id)).toEqual(["a", "b", "c"]);
  });
  it("collapses single-child splits on removal", () => {
    const root = splitNode(leaf("a"), "a", "vertical", { kind: "local" }, "b");
    expect(removeNode(root, "b")).toEqual(leaf("a"));
    expect(removeNode(leaf("a"), "a")).toBeNull();
  });
});

describe("layout preset helpers", () => {
  const leaf = (id: string): PaneNode => ({ type: "leaf", id, spec: { kind: "local" } });

  it("reports the cell count per preset", () => {
    expect(presetCellCount("single")).toBe(1);
    expect(presetCellCount("columns")).toBe(2);
    expect(presetCellCount("rows")).toBe(2);
    expect(presetCellCount("grid")).toBe(4);
  });

  it("builds columns as a horizontal split of two cells", () => {
    const root = buildPresetTree([leaf("a"), leaf("b")], "columns");
    expect(root.type === "split" && root.direction).toBe("horizontal");
    expect(leaves(root).map((l) => l.id)).toEqual(["a", "b"]);
  });

  it("builds rows as a vertical split of two cells", () => {
    const root = buildPresetTree([leaf("a"), leaf("b")], "rows");
    expect(root.type === "split" && root.direction).toBe("vertical");
  });

  it("builds a 2×2 grid: outer horizontal, two vertical columns", () => {
    const root = buildPresetTree([leaf("a"), leaf("b"), leaf("c"), leaf("d")], "grid");
    expect(root.type).toBe("split");
    if (root.type !== "split") throw new Error("expected split");
    expect(root.direction).toBe("horizontal");
    expect(root.children).toHaveLength(2);
    expect(root.children.every((c) => c.type === "split" && c.direction === "vertical")).toBe(true);
    expect(leaves(root).map((l) => l.id)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("applyLayoutPreset", () => {
  const reset = () =>
    useWorkspace.setState({
      tabs: [{ id: "dashboard", kind: "dashboard", title: "Dashboard" }],
      activeTabId: "dashboard",
      closedTabs: [],
    });
  beforeEach(reset);
  afterEach(() => vi.restoreAllMocks());

  it("'2 columns' turns one pane into two side-by-side panes", () => {
    const ws = useWorkspace.getState();
    const id = ws.openTerminal({ kind: "local" }, "t");
    ws.applyLayoutPreset(id, "columns");
    const tab = useWorkspace.getState().tabs.find((t) => t.id === id)!;
    expect(leaves(tab.root!)).toHaveLength(2);
    expect(tab.root!.type === "split" && tab.root!.direction).toBe("horizontal");
  });

  it("'2×2 grid' from one pane opens three more and keeps the original mounted", () => {
    const ws = useWorkspace.getState();
    const id = ws.openTerminal({ kind: "local" }, "t");
    const original = useWorkspace.getState().tabs.find((t) => t.id === id)!.activePaneId!;
    ws.applyLayoutPreset(id, "grid");
    const tab = useWorkspace.getState().tabs.find((t) => t.id === id)!;
    expect(leaves(tab.root!)).toHaveLength(4);
    // Additive: the original pane id is preserved (its terminal stays mounted).
    expect(leaves(tab.root!).map((l) => l.id)).toContain(original);
  });

  it("is additive when the pane count already matches: reuses existing panes", () => {
    const ws = useWorkspace.getState();
    const id = ws.openTerminal({ kind: "local" }, "t");
    const first = useWorkspace.getState().tabs.find((t) => t.id === id)!.activePaneId!;
    ws.splitPane(id, first, "vertical"); // two stacked panes
    const before = leaves(useWorkspace.getState().tabs.find((t) => t.id === id)!.root!).map((l) => l.id);
    ws.applyLayoutPreset(id, "columns"); // reshape to side-by-side, no drop
    const tab = useWorkspace.getState().tabs.find((t) => t.id === id)!;
    expect(leaves(tab.root!)).toHaveLength(2);
    expect(leaves(tab.root!).map((l) => l.id).sort()).toEqual(before.sort());
    expect(tab.root!.type === "split" && tab.root!.direction).toBe("horizontal");
  });

  it("reducing confirms first: cancelled leaves the tree unchanged", () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const ws = useWorkspace.getState();
    const id = ws.openTerminal({ kind: "local" }, "t");
    const first = useWorkspace.getState().tabs.find((t) => t.id === id)!.activePaneId!;
    ws.splitPane(id, first, "horizontal");
    ws.applyLayoutPreset(id, "single"); // would drop one pane
    expect(window.confirm).toHaveBeenCalled();
    expect(leaves(useWorkspace.getState().tabs.find((t) => t.id === id)!.root!)).toHaveLength(2);
  });

  it("reducing to a single pane proceeds when confirmed", () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const ws = useWorkspace.getState();
    const id = ws.openTerminal({ kind: "local" }, "t");
    const first = useWorkspace.getState().tabs.find((t) => t.id === id)!.activePaneId!;
    ws.splitPane(id, first, "horizontal");
    ws.applyLayoutPreset(id, "single");
    const tab = useWorkspace.getState().tabs.find((t) => t.id === id)!;
    expect(leaves(tab.root!)).toHaveLength(1);
  });
});
