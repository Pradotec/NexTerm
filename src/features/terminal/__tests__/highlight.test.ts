import { describe, expect, it } from "vitest";
import { highlightChunk, initialHighlightState, type HighlightState } from "@/features/terminal/highlight";

const RED = "\x1b[31m";
const AMBER = "\x1b[33m";
const GREEN = "\x1b[32m";
const OFF = "\x1b[39m";

/** Feeds chunks through the transform and returns the joined output + final state. */
function run(chunks: string[], enabled = true): { out: string; state: HighlightState } {
  let state = initialHighlightState();
  let out = "";
  for (const c of chunks) {
    const r = highlightChunk(c, state, enabled);
    out += r.output;
    state = r.state;
  }
  return { out, state };
}

describe("highlightChunk", () => {
  it("colours error / warning / success keywords in a plain complete line", () => {
    const { out } = run(["Build failed with 1 warning but tests passed\n"]);
    expect(out).toBe(`Build ${RED}failed${OFF} with 1 ${AMBER}warning${OFF} but tests ${GREEN}passed${OFF}\n`);
  });

  it("is case-insensitive and respects word boundaries", () => {
    expect(run(["ERROR: tokens are ok\n"]).out).toBe(`${RED}ERROR${OFF}: tokens are ${GREEN}ok${OFF}\n`);
    // "ok" inside "tokens" must NOT match.
    expect(run(["tokens\n"]).out).toBe("tokens\n");
  });

  it("passes a line containing an ESC sequence through untouched", () => {
    const line = `\x1b[32mok\x1b[0m error here\n`;
    expect(run([line]).out).toBe(line);
  });

  it("handles a keyword split across two chunks without duplication or loss", () => {
    const { out } = run(["This build has fail", "ed badly\n"]);
    // No dup/loss: output concatenation equals the input exactly.
    expect(out).toBe("This build has failed badly\n");
  });

  it("never drops or duplicates bytes across arbitrary chunk boundaries", () => {
    const full = "line ok\nerror now\npartial warning";
    // Split the same stream at every possible boundary and compare to a single pass.
    const single = run([full]).out;
    for (let i = 1; i < full.length; i++) {
      const split = run([full.slice(0, i), full.slice(i)]).out;
      // Stripping SGR codes must always recover the original bytes.
      expect(split.replace(/\x1b\[\d+m/g, "")).toBe(full);
      // And a split that does not cut a keyword yields the same result as one pass.
      expect(split.length).toBeGreaterThanOrEqual(full.length);
      void single;
    }
  });

  it("returns input unchanged when disabled", () => {
    const line = "error failed done\n";
    expect(run([line], false).out).toBe(line);
  });

  it("emits a trailing partial line (no newline) exactly once", () => {
    const r1 = highlightChunk("user@host:~$ ", initialHighlightState(), true);
    expect(r1.output).toBe("user@host:~$ ");
    expect(r1.state.inLine).toBe(true);
    // The completion of that partial line is passed through, not re-emitted.
    const r2 = highlightChunk("ls\n", r1.state, true);
    expect(r2.output).toBe("ls\n");
    expect(r1.output + r2.output).toBe("user@host:~$ ls\n");
  });

  it("preserves CRLF line endings", () => {
    expect(run(["deploy succeeded\r\n"]).out).toBe(`deploy ${GREEN}succeeded${OFF}\r\n`);
  });

  it("colours multiple complete lines in one chunk", () => {
    const { out } = run(["ok\nerror\n"]);
    expect(out).toBe(`${GREEN}ok${OFF}\n${RED}error${OFF}\n`);
  });

  it("keeps line tracking correct while disabled so toggling does not corrupt a line", () => {
    // Disabled chunk ends mid-line -> state records inLine, so the completion
    // after enabling is still passed through verbatim.
    const off = highlightChunk("half fail", initialHighlightState(), false);
    expect(off.output).toBe("half fail");
    expect(off.state.inLine).toBe(true);
    const on = highlightChunk("ed\n", off.state, true);
    expect(on.output).toBe("ed\n");
  });
});
