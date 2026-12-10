// KeyboardEvent → X11 keysym (RFB key events use X11 keysyms).

const SPECIAL: Record<string, number> = {
  Backspace: 0xff08, Tab: 0xff09, Enter: 0xff0d, Escape: 0xff1b, Insert: 0xff63, Delete: 0xffff,
  Home: 0xff50, End: 0xff57, PageUp: 0xff55, PageDown: 0xff56,
  ArrowLeft: 0xff51, ArrowUp: 0xff52, ArrowRight: 0xff53, ArrowDown: 0xff54,
  F1: 0xffbe, F2: 0xffbf, F3: 0xffc0, F4: 0xffc1, F5: 0xffc2, F6: 0xffc3,
  F7: 0xffc4, F8: 0xffc5, F9: 0xffc6, F10: 0xffc7, F11: 0xffc8, F12: 0xffc9,
  CapsLock: 0xffe5, NumLock: 0xff7f, ScrollLock: 0xff14, Pause: 0xff13, PrintScreen: 0xff61,
  ContextMenu: 0xff67,
};

const MODIFIERS: Record<string, [number, number]> = {
  Shift: [0xffe1, 0xffe2],
  Control: [0xffe3, 0xffe4],
  Alt: [0xffe9, 0xffea],
  Meta: [0xffeb, 0xffec],
  AltGraph: [0xfe03, 0xfe03],
};

/** Returns the keysym for a key event, or null when it has none. */
export function keysymFor(e: Pick<KeyboardEvent, "key" | "code" | "location">): number | null {
  const mod = MODIFIERS[e.key];
  if (mod) return e.location === 2 ? mod[1] : mod[0];
  if (e.key in SPECIAL) return SPECIAL[e.key];
  if (e.code?.startsWith("Numpad") && e.key === "Enter") return 0xff8d;
  const chars = Array.from(e.key);
  if (chars.length !== 1) return null;
  const cp = chars[0].codePointAt(0)!;
  if (cp < 0x20) return null;
  // Latin-1 maps directly; other characters use the Unicode keysym range.
  return cp <= 0xff ? cp : 0x01000000 + cp;
}

/** Ctrl+Alt+Del as a sequence of key events. */
export const CTRL_ALT_DEL: [number, boolean][] = [
  [0xffe3, true], [0xffe9, true], [0xffff, true], [0xffff, false], [0xffe9, false], [0xffe3, false],
];
