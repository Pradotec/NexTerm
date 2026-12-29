import { describe, expect, it, vi } from "vitest";
import {
  copyOnSelection,
  isPrimaryPasteKey,
  shouldCtrlVPaste,
  shouldPasteOnContextMenu,
  type SelectableTerminal,
} from "@/features/terminal/mouseCopyPaste";

/** A fake xterm with a fixed selection, mirroring the bits copy-on-select uses. */
function fakeTerm(selection: string): SelectableTerminal {
  return { hasSelection: () => selection.length > 0, getSelection: () => selection };
}

function keyEvent(
  part: Partial<KeyboardEvent>,
): Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey"> {
  return { key: "v", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...part };
}

describe("copyOnSelection", () => {
  it("writes the selection to the clipboard when enabled and there is a selection", () => {
    const write = vi.fn();
    expect(copyOnSelection(fakeTerm("hello world"), true, write)).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith("hello world");
  });

  it("does nothing when the setting is off", () => {
    const write = vi.fn();
    expect(copyOnSelection(fakeTerm("hello"), false, write)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it("does nothing when there is no selection", () => {
    const write = vi.fn();
    expect(copyOnSelection(fakeTerm(""), true, write)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });
});

describe("shouldPasteOnContextMenu", () => {
  it("pastes on a plain right-click when the setting is on", () => {
    expect(shouldPasteOnContextMenu(true, false)).toBe(true);
  });

  it("falls through to the menu on Shift+right-click (menu stays reachable)", () => {
    expect(shouldPasteOnContextMenu(true, true)).toBe(false);
  });

  it("opens the menu normally when the setting is off", () => {
    expect(shouldPasteOnContextMenu(false, false)).toBe(false);
    expect(shouldPasteOnContextMenu(false, true)).toBe(false);
  });
});

describe("isPrimaryPasteKey", () => {
  it("matches Ctrl+V on non-mac", () => {
    expect(isPrimaryPasteKey(keyEvent({ ctrlKey: true }), false)).toBe(true);
  });

  it("does NOT match Cmd+V on non-mac", () => {
    expect(isPrimaryPasteKey(keyEvent({ metaKey: true }), false)).toBe(false);
  });

  it("matches Cmd+V on mac", () => {
    expect(isPrimaryPasteKey(keyEvent({ metaKey: true }), true)).toBe(true);
  });

  it("leaves plain Ctrl+V alone on mac (so the shell still gets ^V)", () => {
    expect(isPrimaryPasteKey(keyEvent({ ctrlKey: true }), true)).toBe(false);
  });

  it("never matches with Shift (that is Ctrl+Shift+V) or Alt", () => {
    expect(isPrimaryPasteKey(keyEvent({ ctrlKey: true, shiftKey: true }), false)).toBe(false);
    expect(isPrimaryPasteKey(keyEvent({ ctrlKey: true, altKey: true }), false)).toBe(false);
  });

  it("only matches the V key", () => {
    expect(isPrimaryPasteKey(keyEvent({ key: "c", ctrlKey: true }), false)).toBe(false);
    expect(isPrimaryPasteKey(keyEvent({ key: "V", ctrlKey: true }), false)).toBe(true);
  });
});

describe("shouldCtrlVPaste", () => {
  it("pastes (and so suppresses the key) when enabled and the combo matches", () => {
    expect(shouldCtrlVPaste(keyEvent({ ctrlKey: true }), true, false)).toBe(true);
  });

  it("does nothing when the setting is off", () => {
    expect(shouldCtrlVPaste(keyEvent({ ctrlKey: true }), false, false)).toBe(false);
  });

  it("does nothing for Ctrl+Shift+V (handled separately)", () => {
    expect(shouldCtrlVPaste(keyEvent({ ctrlKey: true, shiftKey: true }), true, false)).toBe(false);
  });
});
