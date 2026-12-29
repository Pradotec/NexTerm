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
//   URL       34 blue
//   email     95 bright-magenta
//   MAC       96 bright-cyan
//   IP        36 cyan            (IPv4 and IPv6, MobaXterm-style)
//   path      93 bright-yellow   (absolute "/usr/local/bin" and home "~/...")
//   hex/hash  94 bright-blue     (0x… and long hashes/shas)
//   size      92 bright-green    (12K, 3.4MB, 200ms, 1.5GiB …)
//   date/time 35 magenta
//   number    90 bright-black    (muted grey)
const IP_COLOR = 36;
const URL_COLOR = 34;
const EMAIL_COLOR = 95;
const MAC_COLOR = 96;
const PATH_COLOR = 93;
const HEX_COLOR = 94;
const SIZE_COLOR = 92;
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

// A URL runs to the next whitespace; matched first so an IP/number/path inside
// it is not separately coloured.
const URL = "(?:https?|s?ftp):\\/\\/\\S+";

// An email "user@host.tld". Placed before any host/IP/number matching so the
// address is coloured as a whole. The TLD must end in letters, so a user@IP
// form (scp-style "deploy@10.0.0.5") is NOT seen as an email — the IP inside it
// is coloured instead by the later IPv4 alternative.
const EMAIL = "\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}\\b";

// A MAC address: six hex pairs separated by ":" or "-". Placed BEFORE TIME and
// NUMBER so an all-digit MAC ("11:22:33:44:55:66") is never mis-split as a time
// or its pairs greyed as numbers — the whole token wins here first.
const MAC = "\\b(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}\\b";

// A filesystem path: a home "~/…" path, or an absolute "/a/b" path. The absolute
// form requires a leading "/" that is NOT preceded by a word char (so "and/or"
// is not split into a "/or" path) followed by a name of length >= 2, then any
// further "/segment"s — keeping a lone "/" or a mid-word slash from matching.
// A path inside a URL never reaches here: the URL alternative consumes it first.
const PATH = "~\\/[\\w.\\-]*(?:\\/[\\w.\\-]*)*|(?<![\\w])\\/[\\w.\\-]{2,}(?:\\/[\\w.\\-]*)*";

// Hex / hashes: a "0x…" literal, or a word-bounded run of >= 7 hex chars that
// contains BOTH a digit AND an a-f letter. Requiring both avoids colouring plain
// English words (e.g. "deadbeef", no digit; "facade", too short + no digit) and
// plain long decimals (e.g. "12345678", no letter) while still catching real
// git shas / md5 / sha256 digests.
const HEX = "\\b0x[0-9A-Fa-f]+\\b|\\b(?=[0-9A-Fa-f]*\\d)(?=[0-9A-Fa-f]*[A-Fa-f])[0-9A-Fa-f]{7,}\\b";

// Size / duration units: a number with a byte or time unit ("12K", "3.4MB",
// "1.5GiB", "200ms", "4KB"). Longer units come first in the alternation so the
// whole unit is consumed. Placed BEFORE NUMBER so "12K" is one green token
// rather than a greyed "12" next to a bare "K". The left lookbehind keeps it
// from starting inside a word.
const SIZE = "(?<![\\w.])\\d+(?:\\.\\d+)?\\s?(?:KiB|MiB|GiB|TiB|KB|MB|GB|TB|ms|B|K|M|G|T|s)\\b";

// Dates: ISO YYYY-MM-DD and the common "Mon DD" log form. Times: HH:MM(:SS).
const DATE = "\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\\s+\\d{1,2}\\b";
const TIME = "\\b\\d{1,2}:\\d{2}(?::\\d{2})?\\b";

const KEYWORDS = Object.keys(COLOR_BY_WORD).join("|");

// A standalone integer/decimal. Lookarounds reject any digit touching a word
// char or dot, so the octet of an IP or the day/year of a date — already
// consumed by an earlier alternative in this single pass — can't re-match, and
// a stray "192.168" fragment is never read as a decimal.
const NUMBER = "(?<![\\w.])\\d+(?:\\.\\d+)?(?![\\w.])";

// Single left-to-right pass. Ordered alternation decides precedence, high to low:
//   URL (may contain IPs/paths/numbers) · email (before any host match) ·
//   MAC (before TIME/NUMBER) · IPv4 · IPv6 · path (after URL) · hex ·
//   size (before NUMBER) · date · time · keyword · number LAST.
// Each earlier alternative consumes the overlap-prone token so a lower one can't
// re-split it. Because an inserted SGR pair is never re-scanned by the same pass,
// a match can't land inside a code we just wrote. One capturing group per
// category:
//   1 url · 2 email · 3 mac · 4 ipv4 · 5 ipv6 · 6 path · 7 hex · 8 size ·
//   9 date · 10 time · 11 keyword · 12 number
const COMBINED = new RegExp(
  `(${URL})|(${EMAIL})|(${MAC})|(${IPV4})|(${IPV6})|(${PATH})|(${HEX})|(${SIZE})|(${DATE})|(${TIME})|\\b(${KEYWORDS})\\b|(${NUMBER})`,
  "gi",
);

function colorizeLine(line: string): string {
  return line.replace(
    COMBINED,
    (m, url, email, mac, ipv4, ipv6, path, hex, size, date, time, keyword, _number, _offset, _full): string => {
      let code: number | undefined;
      if (url != null) code = URL_COLOR;
      else if (email != null) code = EMAIL_COLOR;
      else if (mac != null) code = MAC_COLOR;
      else if (ipv4 != null || ipv6 != null) code = IP_COLOR;
      else if (path != null) code = PATH_COLOR;
      else if (hex != null) code = HEX_COLOR;
      else if (size != null) code = SIZE_COLOR;
      else if (date != null || time != null) code = DATETIME_COLOR;
      else if (keyword != null) code = COLOR_BY_WORD[keyword.toLowerCase()];
      else code = NUMBER_COLOR; // the number alternative is the only one left
      return code ? `\x1b[${code}m${m}\x1b[39m` : m;
    },
  );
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
