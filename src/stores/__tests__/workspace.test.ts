import { beforeEach, describe, expect, it } from "vitest";
import { leaves, removeNode, splitNode, useWorkspace, type PaneNode } from "@/stores/workspace";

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
