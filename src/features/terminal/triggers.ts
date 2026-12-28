// Output triggers: per-session (and global) regex patterns that fire an alert
// (toast and/or a line flash) when they match a completed terminal output line.
//
// Everything here is PURE and unit-tested so the renderer's data path (session.ts)
// can stay thin. The design goals:
//   * Correctness — line extraction mirrors highlight.ts exactly: only COMPLETE,
//     self-contained (non-continuation), ESC-free lines are matched, so coloured
//     / interactive programs (vim, htop, ls --color) never trip a trigger and no
//     byte is ever consumed from the stream (we only READ the chunk).
//   * ReDoS safety — patterns are length-capped, screened for obviously
//     catastrophic nesting, compiled once (invalid ones disabled), and matching
//     only ever scans the first N characters of a line.
//
// None of this touches xterm or the DOM; the side effects (toast, flash, the
// per-pattern debounce and the lines/sec cap) live in session.ts.

import type { OutputTrigger } from "@/types";

export type { OutputTrigger };

/** Patterns longer than this are rejected outright (a crude ReDoS guard). */
export const MAX_PATTERN_LENGTH = 200;
/** Only the first N characters of any line are ever tested (bounds match time). */
export const MAX_LINE_SCAN = 2000;

export type TriggerCompileError = "empty" | "too_long" | "catastrophic" | "invalid";

export interface CompiledTrigger {
  trigger: OutputTrigger;
  /** The compiled matcher, or null when the trigger is disabled or rejected. */
  regex: RegExp | null;
  /** Why `regex` is null for an ENABLED trigger (so callers can warn once). */
  error?: TriggerCompileError;
}

/**
 * Conservative screen for catastrophic backtracking: a group that contains an
 * unbounded quantifier and is itself quantified, e.g. `(a+)+`, `(a*)*`, `(.*)+`,
 * `(x+){3,}`. This is a heuristic, not a proof — it errs toward rejecting a few
 * exotic-but-safe patterns rather than letting an obvious ReDoS through. Normal
 * patterns ("error", "FAILED", "code=\\d+", "(warn|error)") are unaffected.
 */
export function looksCatastrophic(pattern: string): boolean {
  return /\([^()]*[+*][^()]*\)\s*[+*]/.test(pattern) || /\([^()]*[+*][^()]*\)\s*\{\d+,\}/.test(pattern);
}

/** Compiles one trigger, applying every ReDoS guard. Never throws. */
export function compileTrigger(trigger: OutputTrigger): CompiledTrigger {
  if (!trigger.enabled) return { trigger, regex: null };
  const pattern = trigger.pattern ?? "";
  if (!pattern.trim()) return { trigger, regex: null, error: "empty" };
  if (pattern.length > MAX_PATTERN_LENGTH) return { trigger, regex: null, error: "too_long" };
  if (looksCatastrophic(pattern)) return { trigger, regex: null, error: "catastrophic" };
  try {
    // No `g` flag: `test()` then never advances lastIndex, so a matcher is safe
    // to reuse across lines without resetting state.
    const regex = new RegExp(pattern, trigger.caseInsensitive ? "i" : "");
    return { trigger, regex };
  } catch {
    return { trigger, regex: null, error: "invalid" };
  }
}

export function compileTriggers(triggers: readonly OutputTrigger[]): CompiledTrigger[] {
  return triggers.map(compileTrigger);
}

/**
 * Returns every compiled trigger whose pattern matches `line`. Pure and cheap:
 * only the first MAX_LINE_SCAN chars are scanned and disabled/invalid triggers
 * are skipped. An empty line matches nothing.
 */
export function matchLine(compiled: readonly CompiledTrigger[], line: string): CompiledTrigger[] {
  if (line === "") return [];
  const scan = line.length > MAX_LINE_SCAN ? line.slice(0, MAX_LINE_SCAN) : line;
  const fired: CompiledTrigger[] = [];
  for (const c of compiled) {
    if (!c.regex) continue;
    if (c.regex.test(scan)) fired.push(c);
  }
  return fired;
}

// --- Line extraction (mirrors the highlight.ts correctness contract) ----------

export interface TriggerLineState {
  /** The previous chunk ended mid-line (no final "\n"); its completion in the
   *  next chunk is a continuation and must NOT be matched. */
  inLine: boolean;
}

export function initialTriggerLineState(): TriggerLineState {
  return { inLine: false };
}

/**
 * Pulls the COMPLETE, matchable lines out of a streaming chunk, carrying
 * partial-line state across chunks. A line qualifies only when it is terminated
 * by "\n", did not start in a previous chunk, and contains no ESC (\x1b). The
 * trailing "\r" (CRLF) is stripped from the returned text. The input chunk is
 * only read, never modified — triggers are observe-only.
 */
export function extractLines(chunk: string, state: TriggerLineState): { lines: string[]; state: TriggerLineState } {
  if (chunk === "") return { lines: [], state };
  const lines: string[] = [];
  let inLine = state.inLine;
  let start = 0;
  for (let i = 0; i < chunk.length; i++) {
    if (chunk.charCodeAt(i) === 10 /* "\n" */) {
      const seg = chunk.slice(start, i); // excludes the trailing "\n"
      if (!inLine && seg.indexOf("\x1b") === -1) {
        lines.push(seg.charCodeAt(seg.length - 1) === 13 /* "\r" */ ? seg.slice(0, -1) : seg);
      }
      inLine = false;
      start = i + 1;
    }
  }
  if (start < chunk.length) inLine = true; // trailing partial line
  return { lines, state: { inLine } };
}
