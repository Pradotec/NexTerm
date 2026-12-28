// Scrollback export: serialise a pane's full xterm scrollback buffer to plain
// UTF-8 text, for "Save scrollback…" and "Copy all". The work is split so the
// buffer→string transformation is a pure function over a minimal buffer-like
// interface — unit-testable with a fake buffer, no xterm or DOM needed (see
// __tests__/scrollback.test.ts).

/** The slice of an xterm buffer line this module relies on. */
export interface BufferLineLike {
  /** Line text; `trimRight` drops trailing whitespace cells (we always pass true). */
  translateToString(trimRight?: boolean): string;
}

/** The slice of `term.buffer.active` this module relies on. */
export interface BufferLike {
  /** Total number of lines (scrollback + viewport). */
  readonly length: number;
  /** The line at row `y`, or undefined if out of range. */
  getLine(y: number): BufferLineLike | undefined;
}

/**
 * Serialises an xterm buffer to text: every line from 0 to `length - 1` is
 * translated with trailing whitespace trimmed, joined with "\n". Trailing empty
 * lines (the blank tail below the cursor) are stripped so exports don't end with
 * a wall of blank lines. Output is plain UTF-8 with no trailing newline; an
 * empty / all-blank buffer yields "".
 */
export function serializeBuffer(buf: BufferLike): string {
  const lines: string[] = [];
  for (let y = 0; y < buf.length; y++) {
    lines.push(buf.getLine(y)?.translateToString(true) ?? "");
  }
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.join("\n");
}
