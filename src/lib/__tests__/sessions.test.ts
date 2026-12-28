import { describe, expect, it } from "vitest";
import { buildTree, emptySessionInput, folderPath, matchesQuery, sessionAddress, sortSessions } from "@/lib/sessions";
import type { Folder, Session } from "@/types";

const ts = "2026-01-01T00:00:00.000Z";
const folder = (id: string, name: string, parentId: string | null = null, sortOrder = 0): Folder => ({
  id, name, parentId, sortOrder, color: null, expanded: true, createdAt: ts, updatedAt: ts,
});
const session = (over: Partial<Session>): Session => ({
  ...emptySessionInput(),
  id: Math.random().toString(36).slice(2),
  name: "s",
  host: "h",
  sortOrder: 0,
  lastConnectedAt: null,
  createdAt: ts,
  updatedAt: ts,
  ...over,
});

describe("matchesQuery", () => {
  const s = session({ name: "web-01", host: "10.0.0.1", username: "deploy", tags: ["nginx", "EU"], environment: "production", favorite: true });
  it("matches free text across fields", () => {
    expect(matchesQuery(s, "web")).toBe(true);
    expect(matchesQuery(s, "10.0.0")).toBe(true);
    expect(matchesQuery(s, "deploy")).toBe(true);
    expect(matchesQuery(s, "nginx")).toBe(true);
    expect(matchesQuery(s, "WEB 10.0")).toBe(true);
    expect(matchesQuery(s, "db")).toBe(false);
  });
  it("matches free text inside the session note", () => {
    const noted = session({ name: "edge", host: "h", options: { notes: "runbook: systemctl restart haproxy" } });
    expect(matchesQuery(noted, "haproxy")).toBe(true);
    expect(matchesQuery(noted, "runbook")).toBe(true);
    expect(matchesQuery(noted, "postgres")).toBe(false);
  });
  it("supports qualifiers", () => {
    expect(matchesQuery(s, "env:prod")).toBe(true);
    expect(matchesQuery(s, "env:stag")).toBe(false);
    expect(matchesQuery(s, "tag:eu")).toBe(true);
    expect(matchesQuery(s, "proto:ssh")).toBe(true);
    expect(matchesQuery(s, "is:fav")).toBe(true);
    expect(matchesQuery(session({ favorite: false }), "is:fav")).toBe(false);
  });
  it("matches folder path", () => {
    expect(matchesQuery(s, "clients", "Clients / ACME")).toBe(true);
  });
  it("empty query matches everything", () => {
    expect(matchesQuery(s, "   ")).toBe(true);
  });
});

describe("buildTree", () => {
  const folders = [folder("a", "A", null, 1), folder("b", "B", "a"), folder("c", "C", null, 0)];
  const sessions = [session({ name: "in-b", folderId: "b" }), session({ name: "root" }), session({ name: "orphan", folderId: "gone" })];

  it("nests folders and counts sessions recursively", () => {
    const t = buildTree(folders, sessions);
    expect(t.roots.map((r) => r.folder.name)).toEqual(["C", "A"]);
    const a = t.roots[1];
    expect(a.children[0].folder.name).toBe("B");
    expect(a.total).toBe(1);
    // Sessions whose folder no longer exists show at the root.
    expect(t.rootSessions.map((s) => s.name).sort()).toEqual(["orphan", "root"]);
  });

  it("prunes empty folders when filtering", () => {
    const t = buildTree(folders, sessions, true);
    expect(t.roots.map((r) => r.folder.name)).toEqual(["A"]);
  });

  it("computes folder paths", () => {
    expect(folderPath(folders, "b")).toBe("A / B");
    expect(folderPath(folders, null)).toBe("");
  });
});

describe("sortSessions / sessionAddress", () => {
  it("sorts naturally by name", () => {
    const list = [session({ name: "web-10" }), session({ name: "web-2" }), session({ name: "Api" })];
    expect(sortSessions(list, "name").map((s) => s.name)).toEqual(["Api", "web-2", "web-10"]);
  });
  it("sorts by most recent", () => {
    const list = [session({ name: "old", lastConnectedAt: "2026-01-01" }), session({ name: "never" }), session({ name: "new", lastConnectedAt: "2026-02-01" })];
    expect(sortSessions(list, "recent").map((s) => s.name)).toEqual(["new", "old", "never"]);
  });
  it("formats addresses", () => {
    expect(sessionAddress(session({ host: "h", username: "u", port: 22 }))).toBe("u@h");
    expect(sessionAddress(session({ host: "h", username: null, port: 2222 }))).toBe("h:2222");
    expect(sessionAddress(session({ protocol: "local", options: { shell: "pwsh" } }))).toBe("Local · pwsh");
  });
});
