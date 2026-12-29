// Pure/injectable decision helpers for PuTTY/MobaXterm-style mouse & keyboard
// copy-paste in the terminal. Kept free of xterm and DOM imports so the rules can
// be unit-tested with a fake terminal and a mocked clipboard. The real clipboard
// reads and the xterm paste live in the PaneSession (session.ts).

/** The minimal terminal surface copy-on-select needs. */
export interface SelectableTerminal {
  hasSelection(): boolean;
  getSelection(): string;
}

/** Copy-on-select: when the setting is on AND there is a non-empty selection,
 *  write it to the clipboard via `write`. The selection is left intact (we never
 *  clear it). Returns true when it copied — handy for assertions. Safe to call on
 *  every xterm `onSelectionChange` (which fires once the selection settles), so no
 *  extra debounce is needed. */
export function copyOnSelection(
  term: SelectableTerminal,
  copyOnSelect: boolean,
  write: (text: string) => void,
): boolean {
  if (!copyOnSelect || !term.hasSelection()) return false;
  const sel = term.getSelection();
  if (!sel) return false;
  write(sel);
  return true;
}

/** A right-click pastes the clipboard only when the setting is on AND Shift is
 *  not held. Shift+right-click always falls through to the context menu, so the
 *  menu stays reachable even with right-click-paste enabled. */
export function shouldPasteOnContextMenu(rightClickPaste: boolean, shiftKey: boolean): boolean {
  return rightClickPaste && !shiftKey;
}

/** Whether a keydown is the platform "paste" combo:
 *   - non-macOS: Ctrl+V (no Shift, no Alt, no Meta)
 *   - macOS:     Cmd+V (no Shift, no Alt, no Ctrl)
 *  On macOS plain Ctrl+V is deliberately NOT matched so the shell still gets ^V
 *  (a common readline/tmux key there). Shift excludes a match because Ctrl+Shift+V
 *  / Cmd+Shift+V is the separate always-available paste. */
export function isPrimaryPasteKey(
  ev: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">,
  isMac: boolean,
): boolean {
  if (ev.key.toLowerCase() !== "v" || ev.shiftKey || ev.altKey) return false;
  return isMac ? ev.metaKey && !ev.ctrlKey : ev.ctrlKey && !ev.metaKey;
}

/** Terminal key-handler decision: should this keydown paste (and be swallowed so
 *  the raw key is not also sent to the shell)? Combines the setting with the
 *  platform paste combo. */
export function shouldCtrlVPaste(
  ev: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">,
  ctrlVPaste: boolean,
  isMac: boolean,
): boolean {
  return ctrlVPaste && isPrimaryPasteKey(ev, isMac);
}
