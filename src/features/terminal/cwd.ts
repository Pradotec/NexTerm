import { create } from "zustand";

/**
 * Working directory reported by each terminal's shell through OSC 7
 * (`ESC ] 7 ; file://host/path BEL`), used by the SSH file explorer to
 * follow `cd`. `seq` grows on every report, so returning to the same folder
 * after browsing elsewhere still moves the explorer.
 */
interface CwdState {
  byTerminal: Record<string, { path: string; seq: number }>;
  report: (terminalId: string, path: string) => void;
  forget: (terminalId: string) => void;
}

let seq = 0;

export const useTerminalCwd = create<CwdState>((set) => ({
  byTerminal: {},
  report: (terminalId, path) =>
    set((s) => {
      const prev = s.byTerminal[terminalId];
      if (prev?.path === path) return s;
      return { byTerminal: { ...s.byTerminal, [terminalId]: { path, seq: ++seq } } };
    }),
  forget: (terminalId) =>
    set((s) => {
      if (!(terminalId in s.byTerminal)) return s;
      const next = { ...s.byTerminal };
      delete next[terminalId];
      return { byTerminal: next };
    }),
}));

/** Path from an OSC 7 payload, or null when it is not an absolute file URL path. */
export function parseOsc7(data: string): string | null {
  const m = /^file:\/\/[^/]*(\/.*)$/.exec(data.trim());
  if (!m) return null;
  let path = m[1];
  try {
    path = decodeURIComponent(path);
  } catch {
    /* shells that do not encode spaces etc.: keep as sent */
  }
  if (path.length > 4096 || path.includes("\0")) return null;
  return path;
}

/**
 * Typed into the shell when the user asks the explorer to follow it (shown
 * in the terminal, nothing hidden). Leading space: kept out of history where
 * HISTCONTROL ignores spaced commands. Works in bash and zsh.
 */
export const CWD_SETUP_SNIPPET =
  " if [ -n \"$ZSH_VERSION\" ]; then nx_cwd() { printf '\\033]7;file://%s%s\\007' \"$HOST\" \"$PWD\"; }; precmd_functions+=(nx_cwd); " +
  "else PROMPT_COMMAND='printf \"\\033]7;file://%s%s\\007\" \"$HOSTNAME\" \"$PWD\"'\"${PROMPT_COMMAND:+;$PROMPT_COMMAND}\"; fi\r";
