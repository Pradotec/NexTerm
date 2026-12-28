import { describe, expect, it } from "vitest";
import { parsePopout } from "@/lib/popout";

describe("parsePopout", () => {
  it("returns the id when ?popout=<id> is present (with or without leading ?)", () => {
    expect(parsePopout("?popout=abc")).toBe("abc");
    expect(parsePopout("popout=abc")).toBe("abc");
    expect(parsePopout("?popout=a1b2-c3d4")).toBe("a1b2-c3d4");
  });

  it("returns null when the param is absent, empty or whitespace-only", () => {
    expect(parsePopout("")).toBeNull();
    expect(parsePopout(null)).toBeNull();
    expect(parsePopout(undefined)).toBeNull();
    expect(parsePopout("?demo")).toBeNull();
    expect(parsePopout("?foo=bar")).toBeNull();
    expect(parsePopout("?popout=")).toBeNull();
    expect(parsePopout("?popout=%20%20")).toBeNull();
  });

  it("ignores other params and uses the first popout value", () => {
    expect(parsePopout("?foo=1&popout=xyz&bar=2")).toBe("xyz");
    expect(parsePopout("?popout=first&popout=second")).toBe("first");
  });

  it("trims surrounding whitespace from the id", () => {
    expect(parsePopout("?popout=%20abc%20")).toBe("abc");
  });
});
