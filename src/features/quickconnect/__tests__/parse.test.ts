import { describe, expect, it } from "vitest";
import { parseQuickConnect } from "../parse";

describe("parseQuickConnect", () => {
  it("parses user@host with the default SSH port", () => {
    expect(parseQuickConnect("root@10.0.0.9")).toEqual({
      ok: true,
      value: { user: "root", host: "10.0.0.9", port: 22 },
    });
  });

  it("parses user@host:port", () => {
    expect(parseQuickConnect("root@10.0.0.9:2222")).toEqual({
      ok: true,
      value: { user: "root", host: "10.0.0.9", port: 2222 },
    });
  });

  it("strips a leading `ssh ` prefix", () => {
    expect(parseQuickConnect("ssh admin@server.lan")).toEqual({
      ok: true,
      value: { user: "admin", host: "server.lan", port: 22 },
    });
  });

  it("strips an `ssh://` scheme and keeps the port", () => {
    expect(parseQuickConnect("ssh://deploy@host.example.com:2200")).toEqual({
      ok: true,
      value: { user: "deploy", host: "host.example.com", port: 2200 },
    });
  });

  it("uses the supplied default user when none is typed", () => {
    expect(parseQuickConnect("host:2022", { defaultUser: "ops" })).toEqual({
      ok: true,
      value: { user: "ops", host: "host", port: 2022 },
    });
  });

  it("honours a custom default port", () => {
    expect(parseQuickConnect("root@box", { defaultPort: 2022 })).toEqual({
      ok: true,
      value: { user: "root", host: "box", port: 2022 },
    });
  });

  it("trims surrounding whitespace", () => {
    expect(parseQuickConnect("  me@host  ")).toEqual({ ok: true, value: { user: "me", host: "host", port: 22 } });
  });

  it("parses a bracketed IPv6 host with a port", () => {
    expect(parseQuickConnect("root@[fe80::1]:22")).toEqual({
      ok: true,
      value: { user: "root", host: "fe80::1", port: 22 },
    });
  });

  it("treats a bare IPv6 literal as a port-less host", () => {
    expect(parseQuickConnect("root@fe80::1")).toEqual({ ok: true, value: { user: "root", host: "fe80::1", port: 22 } });
  });

  it("rejects an empty entry", () => {
    expect(parseQuickConnect("")).toEqual({ ok: false, error: "empty" });
    expect(parseQuickConnect("   ")).toEqual({ ok: false, error: "empty" });
    expect(parseQuickConnect("ssh ")).toEqual({ ok: false, error: "empty" });
  });

  it("requires a user when none is typed and no default is given", () => {
    expect(parseQuickConnect("host")).toEqual({ ok: false, error: "missingUser" });
    expect(parseQuickConnect("@host")).toEqual({ ok: false, error: "missingUser" });
  });

  it("rejects a bad port", () => {
    expect(parseQuickConnect("root@host:0")).toEqual({ ok: false, error: "invalidPort" });
    expect(parseQuickConnect("root@host:70000")).toEqual({ ok: false, error: "invalidPort" });
    expect(parseQuickConnect("root@host:abc")).toEqual({ ok: false, error: "invalidPort" });
  });

  it("rejects an empty or malformed host", () => {
    expect(parseQuickConnect("root@")).toEqual({ ok: false, error: "invalidHost" });
    expect(parseQuickConnect("root@ho st")).toEqual({ ok: false, error: "invalidHost" });
    expect(parseQuickConnect("root@ho;st")).toEqual({ ok: false, error: "invalidHost" });
  });
});
