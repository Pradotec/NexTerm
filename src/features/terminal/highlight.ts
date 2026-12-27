// Opt-in keyword colouring for plain terminal output (MobaXterm-style): plain
// log lines that mention errors, warnings or successes are tinted red / amber /
// green so they stand out at a glance. Off by default.
//
// Correctness contract — NEVER drop or duplicate a byte. The stream is handled
// line by line and a line is recoloured only when ALL of these hold:
//   * it is COMPLETE — terminated by "\n" (a preceding "\r" is fine), and
//   * it did NOT start in a previous chunk (not a continuation), and
//   * it contains no ESC (\x1b) / CSI sequence.
// Everything else is passed through verbatim: trailing partial lines (so a
// prompt with no final newline still shows up immediately), continuation lines,
// and any line already carrying escape codes (ls --color, vim, htop, coloured
// prompts). The concatenation of every returned chunk is therefore byte-for-byte
// identical to the concatenation of every input chunk, except that SGR pairs
// ("\x1b[<code>m" … "\x1b[39m") are inserted around matched keywords inside
// eligible lines. A trailing partial line is emitted immediately and the state
// only records that we are mid-line, so the completion of that line in the next
// chunk is passed through unchanged rather than emitted twice.

export interface HighlightState {
  /** The previous chunk ended in the middle of a line (no final "\n"). That
   *  partial line was already emitted verbatim, so its completion must pass
   *  through unchanged. */
  inLine: boolean;
}

export function initialHighlightState(): HighlightState {
  return { inLine: false };
}

// One colour per word; the first (and only) class a word belongs to wins. SGR
// codes: 31 red, 33 amber, 32 green — each closed with 39 (default foreground)
// so surrounding attributes are preserved.
const COLOR_BY_WORD: Record<string, number> = {};
for (const w of ["error", "errors", "failed", "failure", "fatal", "denied", "refused", "cannot", "unable"])
  COLOR_BY_WORD[w] = 31;
for (const w of ["warning", "warn", "deprecated"]) COLOR_BY_WORD[w] = 33;
for (const w of ["success", "succeeded", "ok", "done", "passed", "ready", "active", "running"]) COLOR_BY_WORD[w] = 32;

const KEYWORDS = new RegExp(`\\b(${Object.keys(COLOR_BY_WORD).join("|")})\\b`, "gi");

function colorizeLine(line: string): string {
  return line.replace(KEYWORDS, (m) => {
    const code = COLOR_BY_WORD[m.toLowerCase()];
    return code ? `\x1b[${code}m${m}\x1b[39m` : m;
  });
}

function endsMidLine(chunk: string, prev: boolean): boolean {
  if (chunk === "") return prev;
  return chunk.charCodeAt(chunk.length - 1) !== 10; // 10 === "\n"
}

/**
 * Transforms one streaming chunk, carrying partial-line state across chunks.
 * When `enabled` is false the chunk is returned unchanged (line tracking is
 * still updated so toggling mid-stream never corrupts a line).
 */
export function highlightChunk(
  chunk: string,
  state: HighlightState,
  enabled: boolean,
): { output: string; state: HighlightState } {
  if (!enabled) return { output: chunk, state: { inLine: endsMidLine(chunk, state.inLine) } };
  if (chunk === "") return { output: "", state };

  let out = "";
  let inLine = state.inLine;
  let start = 0;
  for (let i = 0; i < chunk.length; i++) {
    if (chunk.charCodeAt(i) === 10 /* "\n" */) {
      const seg = chunk.slice(start, i + 1); // includes the trailing "\n"
      // Recolour only a self-contained line (not a continuation) with no ESC.
      out += !inLine && seg.indexOf("\x1b") === -1 ? colorizeLine(seg) : seg;
      inLine = false;
      start = i + 1;
    }
  }
  if (start < chunk.length) {
    // Trailing partial line: emit verbatim now, remember we are mid-line.
    out += chunk.slice(start);
    inLine = true;
  }
  return { output: out, state: { inLine } };
}
