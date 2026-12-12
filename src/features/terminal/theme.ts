import type { ITheme } from "@xterm/xterm";
import { prefersDarkScheme } from "@/lib/themes";
import { activeDesign, useSettings } from "@/stores/settings";

/** xterm colours for the design in effect (read from settings, not the DOM,
 *  so terminals re-theme correctly in the same render as the settings change). */
export function terminalTheme(): ITheme {
  const s = useSettings.getState().values;
  const d = activeDesign(s, prefersDarkScheme());
  const accent = s["appearance.accent"];
  const [black, red, green, yellow, blue, magenta, cyan, white, bBlack, bRed, bGreen, bYellow, bBlue, bMagenta, bCyan, bWhite] =
    d.terminal.ansi;
  return {
    background: d.ui.bg,
    foreground: d.terminal.foreground,
    cursor: accent,
    cursorAccent: d.ui.bg,
    selectionBackground: `${accent}${d.mode === "light" ? "40" : "55"}`,
    selectionInactiveBackground: `${accent}${d.mode === "light" ? "26" : "33"}`,
    black,
    red,
    green,
    yellow,
    blue,
    magenta,
    cyan,
    white,
    brightBlack: bBlack,
    brightRed: bRed,
    brightGreen: bGreen,
    brightYellow: bYellow,
    brightBlue: bBlue,
    brightMagenta: bMagenta,
    brightCyan: bCyan,
    brightWhite: bWhite,
  };
}
