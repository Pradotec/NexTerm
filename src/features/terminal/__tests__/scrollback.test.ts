import { describe, expect, it } from "vitest";
import { serializeBuffer, type BufferLike } from "@/features/terminal/scrollback";
import { scrollbackFileName } from "@/features/terminal/scrollbackActions";

/** Builds a fake xterm buffer from raw line strings. Each line trims its own
 *  trailing whitespace when asked, mirroring xterm's translateToString(true). */
function fakeBuffer(lines: string[]): BufferLike {
  return {
    length: lines.length,
    getLine(y) {
      if (y < 0 || y >= lines.length) return undefined;
      const raw = lines[y];
      return { translateToString: (trimRight?: boolean) => (trimRight ? raw.replace(/\s+$/u, "") : raw) };
    },
  };
}

describe("serializeBuffer", () => {
  it("joins lines with newlines", () => {
    expect(serializeBuffer(fakeBuffer(["one", "two", "three"]))).toBe("one\ntwo\nthree");
  });

  it("trims trailing whitespace on each line", () => {
    expect(serializeBuffer(fakeBuffer(["hello    ", "world\t"]))).toBe("hello\nworld");
  });

  it("strips trailing empty lines (the blank tail below the cursor)", () => {
    expect(serializeBuffer(fakeBuffer(["a", "b", "", "   ", ""]))).toBe("a\nb");
  });

  it("keeps blank lines that sit between content", () => {
    expect(serializeBuffer(fakeBuffer(["a", "", "b"]))).toBe("a\n\nb");
  });

  it("returns an empty string for an empty or all-blank buffer", () => {
    expect(serializeBuffer(fakeBuffer([]))).toBe("");
    expect(serializeBuffer(fakeBuffer(["", "  ", ""]))).toBe("");
  });

  it("preserves leading whitespace and unicode", () => {
    expect(serializeBuffer(fakeBuffer(["  indented", "café ☕  "]))).toBe("  indented\ncafé ☕");
  });

  it("tolerates missing lines (getLine returns undefined)", () => {
    const buf: BufferLike = { length: 3, getLine: (y) => (y === 1 ? undefined : { translateToString: () => "x" }) };
    expect(serializeBuffer(buf)).toBe("x\n\nx");
  });
});

describe("scrollbackFileName", () => {
  const at = new Date("2026-01-02T03:04:05Z");

  it("slugifies the tab title and stamps the time, ending in .txt", () => {
    expect(scrollbackFileName("prod web 01", at)).toBe("prod-web-01-scrollback-2026-01-02-03-04-05.txt");
  });

  it("falls back to 'terminal' when there is no usable title", () => {
    expect(scrollbackFileName(undefined, at)).toBe("terminal-scrollback-2026-01-02-03-04-05.txt");
    expect(scrollbackFileName("  ///  ", at)).toBe("terminal-scrollback-2026-01-02-03-04-05.txt");
  });

  it("strips unsafe characters but keeps dots, dashes and underscores", () => {
    expect(scrollbackFileName("user@host:~/path", at)).toBe("user-host-path-scrollback-2026-01-02-03-04-05.txt");
  });
});
