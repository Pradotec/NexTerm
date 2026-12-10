import { toast } from "sonner";
import type { Session } from "@/types";
import { useWorkspace } from "@/stores/workspace";
import { useSettings } from "@/stores/settings";
import { protocolLabel } from "@/lib/sessions";

const PHASE: Partial<Record<Session["protocol"], string>> = {
  sftp: "Phase 3 (SFTP & editor)",
  rdp: "Phase 5 (remote desktop)",
  vnc: "Phase 5 (remote desktop)",
  telnet: "a later release",
  serial: "a later release",
};

/** Opens a session in a new terminal tab. Returns the tab id, or null if nothing was opened. */
export function connectSession(session: Session): string | null {
  const settings = useSettings.getState().values;
  if (session.protocol !== "ssh" && session.protocol !== "local") {
    toast.info(`${protocolLabel(session.protocol)} sessions are not available yet`, {
      description: `This connection type is planned for ${PHASE[session.protocol] ?? "a later release"}. The session is saved and will work once the engine ships.`,
    });
    return null;
  }
  if (
    session.environment === "production" &&
    settings["security.confirmProductionConnect"] &&
    !window.confirm(`"${session.name}" is a PRODUCTION server.\n\nOpen a connection?`)
  ) {
    return null;
  }
  const ws = useWorkspace.getState();
  const meta = { sessionId: session.id, environment: session.environment, color: session.color };
  if (session.protocol === "local") {
    return ws.openTerminal({ kind: "local", sessionId: session.id }, session.name, meta);
  }
  return ws.openTerminal({ kind: "ssh", sessionId: session.id }, session.name, meta);
}

export function openLocalShell(shellId?: string | null, title = "Terminal"): string {
  return useWorkspace.getState().openTerminal({ kind: "local", shellId: shellId ?? null }, title);
}
