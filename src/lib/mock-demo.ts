// Demo data for UI previews (`?demo` in a browser preview). Never part of
// the desktop runtime: the mock backend is only loaded outside Tauri.

import type { ConnectionEvent, Folder, Session } from "@/types";
import { emptySessionInput } from "./sessions";

export function demoData(): { folders: Folder[]; sessions: Session[]; history: ConnectionEvent[] } {
  const now = Date.now();
  const iso = (minsAgo: number) => new Date(now - minsAgo * 60_000).toISOString();
  const folder = (id: string, name: string, parentId: string | null = null): Folder => ({
    id, parentId, name, color: null, sortOrder: 0, expanded: true, createdAt: iso(9000), updatedAt: iso(9000),
  });
  const folders = [
    folder("f-prod", "Production"),
    folder("f-web", "Web tier", "f-prod"),
    folder("f-data", "Data", "f-prod"),
    folder("f-stg", "Staging"),
    folder("f-lab", "Lab"),
  ];
  let order = 0;
  const s = (id: string, p: Partial<Session> & { name: string }): Session => ({
    ...emptySessionInput({ username: "deploy", authMethod: "key", privateKeyPath: "~/.ssh/id_ed25519" }),
    id, sortOrder: order++, lastConnectedAt: null, createdAt: iso(9000), updatedAt: iso(60), tags: [], ...p,
  } as Session);
  const sessions: Session[] = [
    s("s-web1", { name: "web-01", host: "10.0.1.11", folderId: "f-web", environment: "production", favorite: true, tags: ["nginx", "debian"], lastConnectedAt: iso(4) }),
    s("s-web2", { name: "web-02", host: "10.0.1.12", folderId: "f-web", environment: "production", tags: ["nginx", "debian"], lastConnectedAt: iso(55) }),
    s("s-lb", { name: "lb-edge", host: "lb.prod.example.internal", folderId: "f-web", environment: "production", tags: ["haproxy"] }),
    s("s-db1", { name: "db-01", host: "10.0.4.12", folderId: "f-data", environment: "production", favorite: true, tags: ["postgres"], lastConnectedAt: iso(180) }),
    s("s-backup", { name: "backup-store", host: "10.0.4.40", protocol: "sftp", folderId: "f-data", environment: "production", tags: ["backups"] }),
    s("s-stg", { name: "app-staging", host: "stg.example.internal", folderId: "f-stg", environment: "staging", tags: ["docker"], lastConnectedAt: iso(1440) }),
    s("s-stgdb", { name: "db-staging", host: "db.stg.example.internal", folderId: "f-stg", environment: "staging", tags: ["postgres"] }),
    s("s-win", { name: "win-ad-01", host: "10.0.9.5", protocol: "rdp", folderId: "f-lab", environment: "test", username: "Administrator", authMethod: "password", privateKeyPath: null, tags: ["windows"] }),
    s("s-pi", { name: "raspberry-lab", host: "192.168.1.40", folderId: "f-lab", environment: "development", favorite: true, username: "pi", tags: ["arm"] }),
    s("s-vnc", { name: "kiosk-display", host: "10.0.7.20", protocol: "vnc", folderId: "f-lab", environment: "development", username: null, authMethod: "password", privateKeyPath: null, tags: ["vnc"] }),
    s("s-local", { name: "PowerShell", host: "", protocol: "local", environment: "local", username: null, authMethod: "none", privateKeyPath: null }),
  ];
  const ev = (i: number, sid: string, event: ConnectionEvent["event"], mins: number, message: string | null = null): ConnectionEvent => {
    const ss = sessions.find((x) => x.id === sid)!;
    return { id: `h${i}`, sessionId: sid, sessionName: ss.name, protocol: ss.protocol, host: ss.host, event, message, createdAt: iso(mins) };
  };
  const history = [
    ev(1, "s-web1", "connected", 4),
    ev(2, "s-web2", "disconnected", 20, "exit status 0"),
    ev(3, "s-web2", "connected", 55),
    ev(4, "s-stg", "error", 70, "ssh error: connection to stg.example.internal:22 timed out"),
    ev(5, "s-db1", "connected", 180),
    ev(6, "s-db1", "disconnected", 150),
    ev(7, "s-pi", "connected", 300),
  ];
  return { folders, sessions, history };
}
