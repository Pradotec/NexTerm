import type { ITheme } from "@xterm/xterm";

export function terminalTheme(): ITheme {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const light = document.documentElement.dataset.theme === "light";
  const base: ITheme = {
    background: v("--nx-bg", "#101216"),
    foreground: v("--nx-text", "#E8EDF3"),
    cursor: v("--nx-accent", "#5B9CF5"),
    cursorAccent: v("--nx-bg", "#101216"),
    selectionBackground: light ? "#B8D4FA" : "#2C4A73",
    selectionInactiveBackground: light ? "#D6E4F7" : "#243447",
  };
  return light
    ? {
        ...base,
        black: "#1F2328", red: "#CF222E", green: "#1A7F37", yellow: "#9A6700", blue: "#0969DA",
        magenta: "#8250DF", cyan: "#1B7C83", white: "#6E7781", brightBlack: "#57606A", brightRed: "#A40E26",
        brightGreen: "#2DA44E", brightYellow: "#BF8700", brightBlue: "#218BFF", brightMagenta: "#A475F9",
        brightCyan: "#3192AA", brightWhite: "#8C959F",
      }
    : {
        ...base,
        black: "#1B2028", red: "#E45C68", green: "#36B879", yellow: "#E5AD4E", blue: "#5B9CF5",
        magenta: "#C27FE8", cyan: "#4CC2D1", white: "#C9D1DB", brightBlack: "#657181", brightRed: "#F07A85",
        brightGreen: "#5ED39A", brightYellow: "#F2C46F", brightBlue: "#82B6FA", brightMagenta: "#D6A2F2",
        brightCyan: "#76D6E2", brightWhite: "#F2F5F8",
      };
}
