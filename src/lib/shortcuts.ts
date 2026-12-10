// Central keyboard-shortcut definitions. Shortcuts are matched against
// KeyboardEvents; labels are shown in menus and tooltips.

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
  if (key === "tab") return k === "tab";
  if (key === ",") return k === "," || e.code === "Comma";
  if (key.startsWith("f") && key.length > 1) return k === key;
  return k === key || e.code.toLowerCase() === `key${key}`;
}

/** Finds the shortcut for an event. Inside a terminal only `global` shortcuts apply,
 *  so Ctrl+K / Ctrl+T / Ctrl+W keep their usual meaning in the shell. */
export function findShortcut(e: KeyboardEvent, inTerminal: boolean): ShortcutId | null {
  for (const [id, s] of Object.entries(SHORTCUTS) as [ShortcutId, (typeof SHORTCUTS)[ShortcutId]][]) {
    if (inTerminal && !s.global) continue;
    if (matches(e, s.keys)) return id;
  }
  return null;
}
