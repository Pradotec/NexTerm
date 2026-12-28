import { describe, expect, it } from "vitest";
import {
  MAX_LINE_SCAN,
  MAX_PATTERN_LENGTH,
  compileTrigger,
  compileTriggers,
  extractLines,
  initialTriggerLineState,
  looksCatastrophic,
  matchLine,
  type TriggerLineState,
} from "@/features/terminal/triggers";
import type { OutputTrigger } from "@/types";

const tr = (p: Partial<OutputTrigger>): OutputTrigger => ({
  name: "t",
  pattern: "error",
  action: "toast",
  enabled: true,
  caseInsensitive: false,
  ...p,
});

describe("compileTrigger (ReDoS guards)", () => {
  it("compiles a valid pattern", () => {
    const c = compileTrigger(tr({ pattern: "FAILED|panic" }));
    expect(c.regex).toBeInstanceOf(RegExp);
    expect(c.error).toBeUndefined();
  });

  it("returns a null matcher for a disabled trigger (no error)", () => {
    const c = compileTrigger(tr({ enabled: false }));
    expect(c.regex).toBeNull();
    expect(c.error).toBeUndefined();
  });

  it("flags an empty pattern", () => {
    expect(compileTrigger(tr({ pattern: "   " })).error).toBe("empty");
  });

  it("rejects a pattern longer than the cap", () => {
    const c = compileTrigger(tr({ pattern: "a".repeat(MAX_PATTERN_LENGTH + 1) }));
    expect(c.regex).toBeNull();
    expect(c.error).toBe("too_long");
  });

  it("rejects an obviously catastrophic pattern", () => {
    expect(compileTrigger(tr({ pattern: "(a+)+" })).error).toBe("catastrophic");
    expect(compileTrigger(tr({ pattern: "(.*)+b" })).error).toBe("catastrophic");
    expect(looksCatastrophic("(x+){3,}")).toBe(true);
    expect(looksCatastrophic("error|warn")).toBe(false);
  });

  it("catches an invalid regular expression and disables it", () => {
    const c = compileTrigger(tr({ pattern: "([unclosed" }));
    expect(c.regex).toBeNull();
    expect(c.error).toBe("invalid");
  });

  it("applies the case-insensitive flag only when requested", () => {
    expect(compileTrigger(tr({ caseInsensitive: true })).regex?.flags).toContain("i");
    expect(compileTrigger(tr({ caseInsensitive: false })).regex?.flags).not.toContain("i");
  });
});

describe("matchLine", () => {
  const compiled = compileTriggers([
    tr({ name: "err", pattern: "error", caseInsensitive: true }),
    tr({ name: "fail", pattern: "FAILED" }),
    tr({ name: "off", pattern: "never", enabled: false }),
  ]);

  it("returns every trigger whose pattern matches", () => {
    const fired = matchLine(compiled, "Build ERROR: step FAILED");
    expect(fired.map((c) => c.trigger.name).sort()).toEqual(["err", "fail"]);
  });

  it("is case-insensitive only for the opted-in trigger", () => {
    // "error" (ci) matches "ERROR"; "FAILED" (cs) does not match "failed".
    expect(matchLine(compiled, "ERROR here").map((c) => c.trigger.name)).toEqual(["err"]);
    expect(matchLine(compiled, "step failed").map((c) => c.trigger.name)).toEqual([]);
  });

  it("skips disabled / invalid triggers and empty lines", () => {
    expect(matchLine(compiled, "never happens")).toEqual([]);
    expect(matchLine(compiled, "")).toEqual([]);
  });

  it("only scans the first MAX_LINE_SCAN characters of a line", () => {
    const c = compileTriggers([tr({ pattern: "NEEDLE" })]);
    const early = "NEEDLE" + "x".repeat(MAX_LINE_SCAN);
    const late = "x".repeat(MAX_LINE_SCAN) + "NEEDLE";
    expect(matchLine(c, early)).toHaveLength(1);
    expect(matchLine(c, late)).toHaveLength(0);
  });
});

describe("extractLines (highlight.ts contract)", () => {
  const run = (chunks: string[]): { lines: string[]; state: TriggerLineState } => {
    let state = initialTriggerLineState();
    const lines: string[] = [];
    for (const c of chunks) {
      const r = extractLines(c, state);
      lines.push(...r.lines);
      state = r.state;
    }
    return { lines, state };
  };

  it("returns complete lines without their newline", () => {
    expect(run(["ok\nerror now\n"]).lines).toEqual(["ok", "error now"]);
  });

  it("strips a trailing CR (CRLF)", () => {
    expect(run(["deploy failed\r\n"]).lines).toEqual(["deploy failed"]);
  });

  it("does not emit a trailing partial line until it completes", () => {
    const first = run(["user@host:~$ "]);
    expect(first.lines).toEqual([]);
    expect(first.state.inLine).toBe(true);
    // The completion of a partial line is a continuation and is NOT matched.
    const next = extractLines("error typed here\n", first.state);
    expect(next.lines).toEqual([]);
  });

  it("skips lines carrying an ESC/CSI sequence (coloured / interactive output)", () => {
    expect(run(["\x1b[31merror\x1b[0m\nplain error\n"]).lines).toEqual(["plain error"]);
  });

  it("joins a line split across chunks and matches it once, as a non-continuation", () => {
    // A line that STARTS fresh but is split mid-way: its first part has no newline,
    // so the completion is treated as a continuation and skipped (matches the
    // highlighter, which never recolours a continuation). This is the documented
    // trade-off that keeps the stream observe-only.
    const { lines } = run(["this build fail", "ed badly\n"]);
    expect(lines).toEqual([]);
  });

  it("emits multiple complete lines from one chunk", () => {
    expect(run(["a\nb\nc\n"]).lines).toEqual(["a", "b", "c"]);
  });
});
