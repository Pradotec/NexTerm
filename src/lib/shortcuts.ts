// Central keyboard-shortcut definitions. Shortcuts are matched against
// KeyboardEvents; labels are shown in menus and tooltips. Users can remap any
// of them in Settings: overrides live in the `keyboard.shortcuts` setting.

import { useSettings } from "@/stores/settings";

export type ShortcutId =
  | "palette"
  | "commandPalette"
  | "newTerminal"
  | "closeTab"
  | "closeTabTerminal"
  | "reopenTab"
  | "nextTab"
  | "prevTab"
  | "newSsh"
  | "quickConnect"
  | "searchSessions"
  | "syncInput"
  | "fullscreen"
  | "toggleSidebar"
  | "toggleRightPanel"
  | "splitRight"
  | "splitDown"
  | "sftpPanel"
  | "settings";

export const SHORTCUTS: Record<ShortcutId, { keys: string; label: string; global: boolean }> = {
  palette: { keys: "Ctrl+K", label: "Global search", global: false },
  commandPalette: { keys: "Ctrl+Shift+P", label: "Command palette", global: true },
  newTerminal: { keys: "Ctrl+T", label: "New terminal", global: false },
  closeTab: { keys: "Ctrl+W", label: "Close tab", global: false },
  closeTabTerminal: { keys: "Ctrl+Shift+W", label: "Close tab (from a terminal)", global: true },
  reopenTab: { keys: "Ctrl+Shift+T", label: "Reopen closed tab", global: true },
  nextTab: { keys: "Ctrl+Tab", label: "Next tab", global: true },
  prevTab: { keys: "Ctrl+Shift+Tab", label: "Previous tab", global: true },
  newSsh: { keys: "Ctrl+Shift+N", label: "New SSH session", global: true },
  quickConnect: { keys: "Ctrl+Shift+Q", label: "Quick connect", global: true },
  searchSessions: { keys: "Ctrl+Shift+F", label: "Search sessions", global: false },
  syncInput: { keys: "Ctrl+Shift+S", label: "Toggle synchronized input", global: true },
  fullscreen: { keys: "F11", label: "Full screen", global: true },
  toggleSidebar: { keys: "Ctrl+B", label: "Toggle sidebar", global: false },
  toggleRightPanel: { keys: "Ctrl+Alt+B", label: "Toggle details panel", global: true },
  splitRight: { keys: "Ctrl+Shift+D", label: "Split terminal right", global: true },
  splitDown: { keys: "Ctrl+Shift+E", label: "Split terminal down", global: true },
  sftpPanel: { keys: "Ctrl+Shift+O", label: "Toggle SSH file explorer", global: true },
  settings: { keys: "Ctrl+,", label: "Settings", global: true },
};

let recordingShortcut = false;
/** While the Settings editor records a new combo, no shortcut fires. */
export function setRecordingShortcut(on: boolean) {
  recordingShortcut = on;
}

/** The key combination currently bound to a shortcut (user override or default). */
export function keysFor(id: ShortcutId): string {
  const overrides = useSettings.getState().values["keyboard.shortcuts"] ?? {};
  const o = overrides[id];
  return typeof o === "string" && isValidCombo(o) ? o : SHORTCUTS[id].keys;
}

/** React hook variant of `keysFor`, re-rendering when the binding changes. */
export function useShortcutKeys(id: ShortcutId): string {
  const o = useSettings((s) => (s.values["keyboard.shortcuts"] ?? {})[id]);
  return typeof o === "string" && isValidCombo(o) ? o : SHORTCUTS[id].keys;
}

const NAMED_KEYS: Record<string, string> = {
  tab: "Tab",
  enter: "Enter",
  escape: "Escape",
  " ": "Space",
  arrowup: "Up",
  arrowdown: "Down",
  arrowleft: "Left",
  arrowright: "Right",
  pageup: "PageUp",
  pagedown: "PageDown",
  home: "Home",
  end: "End",
  insert: "Insert",
  delete: "Delete",
  backspace: "Backspace",
};

/** Turns a key press into a combo string such as `Ctrl+Shift+K`, or null when
 *  only modifiers are pressed. */
export function comboFromEvent(e: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">): string | null {
  const k = e.key;
  if (["Control", "Shift", "Alt", "Meta", "AltGraph", "OS"].includes(k)) return null;
  let key: string;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit[0-9]$/.test(e.code)) key = e.code.slice(5);
  else if (/^F([1-9]|1[0-2])$/.test(k)) key = k;
  else if (NAMED_KEYS[k.toLowerCase()]) key = NAMED_KEYS[k.toLowerCase()];
  else if (e.code === "Comma") key = ",";
  else if (e.code === "Period") key = ".";
  else if (e.code === "Slash") key = "/";
  else if (k.length === 1) key = k.toUpperCase();
  else return null;
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(key);
  return parts.join("+");
}

/** A binding must use Ctrl or Alt, or be a function key: plain letters (with or
 *  without Shift) would steal ordinary typing. */
export function isValidCombo(keys: string): boolean {
  const parts = keys.split("+");
  const key = parts[parts.length - 1];
  if (!key) return false;
  if (/^F([1-9]|1[0-2])$/.test(key)) return true;
  return parts.includes("Ctrl") || parts.includes("Alt");
}

/** Other shortcuts already bound to `keys`, ignoring `except`. */
export function conflictsFor(keys: string, except: ShortcutId): ShortcutId[] {
  const norm = keys.toLowerCase();
  return (Object.keys(SHORTCUTS) as ShortcutId[]).filter((id) => id !== except && keysFor(id).toLowerCase() === norm);
}

export function matches(e: KeyboardEvent, keys: string): boolean {
  const parts = keys.split("+");
  const key = parts[parts.length - 1].toLowerCase();
  const want = {
    ctrl: parts.includes("Ctrl"),
    shift: parts.includes("Shift"),
    alt: parts.includes("Alt"),
  };
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl !== want.ctrl || e.shiftKey !== want.shift || e.altKey !== want.alt) return false;
  const k = e.key.toLowerCase();
  const named = Object.entries(NAMED_KEYS).find(([, v]) => v.toLowerCase() === key);
  if (named) return k === named[0];
  if (/^[0-9]$/.test(key)) return e.code === `Digit${key}` || k === key;
  if (key === ".") return k === "." || e.code === "Period";
  if (key === "/") return k === "/" || e.code === "Slash";
  if (key === ",") return k === "," || e.code === "Comma";
  if (key.startsWith("f") && key.length > 1) return k === key;
  return k === key || e.code.toLowerCase() === `key${key}`;
}

/** Finds the shortcut for an event. Inside a terminal only `global` shortcuts apply,
 *  so Ctrl+K / Ctrl+T / Ctrl+W keep their usual meaning in the shell. */
export function findShortcut(e: KeyboardEvent, inTerminal: boolean): ShortcutId | null {
  if (recordingShortcut) return null;
  for (const [id, s] of Object.entries(SHORTCUTS) as [ShortcutId, (typeof SHORTCUTS)[ShortcutId]][]) {
    if (inTerminal && !s.global) continue;
    if (matches(e, keysFor(id))) return id;
  }
  return null;
}
