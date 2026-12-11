import { describe, expect, it } from "vitest";
import { findShortcut, matches } from "@/lib/shortcuts";

const ev = (key: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) =>
  new KeyboardEvent("keydown", { key, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, altKey: !!mods.alt, code: key.length === 1 ? `Key${key.toUpperCase()}` : key });

describe("shortcuts", () => {
  it("matches modifier combinations exactly", () => {
    expect(matches(ev("k", { ctrl: true }), "Ctrl+K")).toBe(true);
    expect(matches(ev("K", { ctrl: true, shift: true }), "Ctrl+K")).toBe(false);
    expect(matches(ev("T", { ctrl: true, shift: true }), "Ctrl+Shift+T")).toBe(true);
    expect(matches(ev("F11"), "F11")).toBe(true);
  });
  it("leaves shell keys to the terminal", () => {
    expect(findShortcut(ev("k", { ctrl: true }), false)).toBe("palette");
    expect(findShortcut(ev("k", { ctrl: true }), true)).toBeNull();
    expect(findShortcut(ev("w", { ctrl: true }), true)).toBeNull();
    expect(findShortcut(ev("W", { ctrl: true, shift: true }), true)).toBe("closeTabTerminal");
    expect(findShortcut(ev("Tab", { ctrl: true }), true)).toBe("nextTab");
    expect(findShortcut(ev("Tab", { ctrl: true, shift: true }), true)).toBe("prevTab");
  });
});

describe("custom shortcuts", () => {
  it("records combos from key events", async () => {
    const { comboFromEvent } = await import("@/lib/shortcuts");
    expect(comboFromEvent(ev("j", { ctrl: true, alt: true }))).toBe("Ctrl+Alt+J");
    expect(comboFromEvent(ev("Shift", { shift: true }))).toBeNull();
    expect(comboFromEvent(ev("F5"))).toBe("F5");
  });
  it("rejects bindings that would block typing", async () => {
    const { isValidCombo } = await import("@/lib/shortcuts");
    expect(isValidCombo("Shift+A")).toBe(false);
    expect(isValidCombo("A")).toBe(false);
    expect(isValidCombo("Alt+1")).toBe(true);
    expect(isValidCombo("F2")).toBe(true);
  });
  it("uses overrides when matching and reports conflicts", async () => {
    const { useSettings } = await import("@/stores/settings");
    const { conflictsFor } = await import("@/lib/shortcuts");
    const prev = useSettings.getState().values;
    useSettings.setState({ values: { ...prev, "keyboard.shortcuts": { newTerminal: "Ctrl+Alt+J" } } });
    try {
      expect(findShortcut(ev("t", { ctrl: true }), false)).toBeNull();
      expect(findShortcut(ev("j", { ctrl: true, alt: true }), false)).toBe("newTerminal");
      expect(conflictsFor("Ctrl+Alt+J", "palette")).toEqual(["newTerminal"]);
      expect(conflictsFor("Ctrl+Alt+J", "newTerminal")).toEqual([]);
    } finally {
      useSettings.setState({ values: prev });
    }
  });
});
