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

// One colour per token; the first matching class wins. SGR codes read well on a
// dark terminal and each is closed with 39 (default foreground) so surrounding
// attributes are preserved:
//   keywords  31 red / 33 amber / 32 green  (error / warn / success)
//   IP        36 cyan   (IPv4 and IPv6, MobaXterm-style)
//   URL       34 blue
//   date/time 35 magenta
//   number    90 bright-black (muted grey)
const IP_COLOR = 36;
const URL_COLOR = 34;
const DATETIME_COLOR = 35;
const NUMBER_COLOR = 90;

const COLOR_BY_WORD: Record<string, number> = {};
for (const w of ["error", "errors", "failed", "failure", "fatal", "denied", "refused", "cannot", "unable"])
  COLOR_BY_WORD[w] = 31;
for (const w of ["warning", "warn", "deprecated"]) COLOR_BY_WORD[w] = 33;
for (const w of ["success", "succeeded", "ok", "done", "passed", "ready", "active", "running"]) COLOR_BY_WORD[w] = 32;

// --- Sub-patterns (all internal groups are non-capturing so the combined regex
// exposes exactly one capturing group per category, in alternation order). ---

// A single 0-255 octet, then the dotted IPv4 quad, bounded so it can't match
// inside a larger token (e.g. the "192" of a version string or a longer number).
const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4 = `\\b(?:${OCTET}\\.){3}${OCTET}\\b`;

// Common IPv6 forms: full 8-group, and the "::"-compressed variants. Every
// alternative needs either 7 colons or a "::", so a plain "HH:MM" time or a
// two-word "a:b" can never be mistaken for an address. Alternatives that end in a
// hextet come BEFORE the "::"-terminated one so "fe80::1" matches in full rather
// than stopping at "fe80::" (JS alternation takes the first match, not the
// longest).
const IPV6 =
  "(?:(?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,6}:[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,5}(?::[0-9A-Fa-f]{1,4}){1,2}|(?:[0-9A-Fa-f]{1,4}:){1,4}(?::[0-9A-Fa-f]{1,4}){1,3}|(?:[0-9A-Fa-f]{1,4}:){1,3}(?::[0-9A-Fa-f]{1,4}){1,4}|(?:[0-9A-Fa-f]{1,4}:){1,2}(?::[0-9A-Fa-f]{1,4}){1,5}|[0-9A-Fa-f]{1,4}:(?::[0-9A-Fa-f]{1,4}){1,6}|::(?:[0-9A-Fa-f]{1,4}:){0,6}[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,7}:|::)";

// A URL runs to the next whitespace; matched first so an IP/number inside it is
// not separately coloured.
const URL = "(?:https?|s?ftp):\\/\\/\\S+";

// Dates: ISO YYYY-MM-DD and the common "Mon DD" log form. Times: HH:MM(:SS).
const DATE = "\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\\s+\\d{1,2}\\b";
const TIME = "\\b\\d{1,2}:\\d{2}(?::\\d{2})?\\b";

const KEYWORDS = Object.keys(COLOR_BY_WORD).join("|");

// A standalone integer/decimal. Lookarounds reject any digit touching a word
// char or dot, so the octet of an IP or the day/year of a date — already
// consumed by an earlier alternative in this single pass — can't re-match, and
// a stray "192.168" fragment is never read as a decimal.
const NUMBER = "(?<![\\w.])\\d+(?:\\.\\d+)?(?![\\w.])";

// Single left-to-right pass. Ordered alternation decides precedence: URL first
// (it may contain IPs/numbers), then IP, date/time, keyword, and number LAST so
// it never eats part of a higher-priority token. Because an inserted SGR pair is
// never re-scanned by the same pass, a match can't land inside a code we just
// wrote. Exactly one capturing group per category:
//   1 url · 2 ipv4 · 3 ipv6 · 4 date · 5 time · 6 keyword · 7 number
const COMBINED = new RegExp(`(${URL})|(${IPV4})|(${IPV6})|(${DATE})|(${TIME})|\\b(${KEYWORDS})\\b|(${NUMBER})`, "gi");

function colorizeLine(line: string): string {
  return line.replace(COMBINED, (m, url, ipv4, ipv6, date, time, keyword, _number, _offset, _full): string => {
    let code: number | undefined;
    if (url != null) code = URL_COLOR;
    else if (ipv4 != null || ipv6 != null) code = IP_COLOR;
    else if (date != null || time != null) code = DATETIME_COLOR;
    else if (keyword != null) code = COLOR_BY_WORD[keyword.toLowerCase()];
    else code = NUMBER_COLOR; // the number alternative is the only one left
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
