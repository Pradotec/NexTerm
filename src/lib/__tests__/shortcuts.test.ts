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
