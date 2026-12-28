import { describe, expect, it } from "vitest";
import { contextFromSession, expandPlaceholders, hasPlaceholders } from "@/features/snippets/placeholders";
import type { Session } from "@/types";

describe("expandPlaceholders", () => {
  const ctx = { host: "web-01.lan", user: "deploy", port: 2222, name: "Web prod" };

  it("substitutes host, user, port and name", () => {
    expect(expandPlaceholders("ssh {{user}}@{{host}} -p {{port}}", ctx)).toBe("ssh deploy@web-01.lan -p 2222");
    expect(expandPlaceholders("# {{name}}", ctx)).toBe("# Web prod");
  });

  it("leaves unknown placeholders untouched", () => {
    expect(expandPlaceholders("echo {{foo}} {{host}}", ctx)).toBe("echo {{foo}} web-01.lan");
    // Go/shell template syntax (a leading dot) must not be touched.
    expect(expandPlaceholders("docker ps --format '{{.Names}}'", ctx)).toBe("docker ps --format '{{.Names}}'");
  });

  it("tolerates inner whitespace and repeats", () => {
    expect(expandPlaceholders("{{ host }} {{host}}", ctx)).toBe("web-01.lan web-01.lan");
  });

  it("leaves a known placeholder untouched when its value is missing or empty", () => {
    expect(expandPlaceholders("ssh {{user}}@{{host}}", { host: "h.lan", user: null })).toBe("ssh {{user}}@h.lan");
    expect(expandPlaceholders("p={{port}}", { port: null })).toBe("p={{port}}");
    expect(expandPlaceholders("u={{user}}", { user: "" })).toBe("u={{user}}");
  });

  it("builds a context from a session (and an empty one without)", () => {
    const session = { host: "db.lan", username: "ops", port: 22, name: "DB" } as Session;
    expect(contextFromSession(session)).toEqual({ host: "db.lan", user: "ops", port: 22, name: "DB" });
    expect(contextFromSession(null)).toEqual({});
  });

  it("detects whether a command uses known placeholders", () => {
    expect(hasPlaceholders("echo {{host}}")).toBe(true);
    expect(hasPlaceholders("echo {{host}}")).toBe(true); // stateful regex must not flip between calls
    expect(hasPlaceholders("docker ps {{.Names}}")).toBe(false);
    expect(hasPlaceholders("plain command")).toBe(false);
  });
});
