import { createElement } from "react";
import { FolderTree } from "lucide-react";
import { toast } from "sonner";
import type { Session } from "@/types";
import { useWorkspace } from "@/stores/workspace";
import { useSettings } from "@/stores/settings";
import { protocolLabel } from "@/lib/sessions";
import type { MenuEntry } from "@/components/ui/menu";

const PHASE: Partial<Record<Session["protocol"], string>> = {
  rdp: "Phase 5 (remote desktop)",
  vnc: "Phase 5 (remote desktop)",
  telnet: "a later release",
  serial: "a later release",
};

function confirmProduction(session: Session): boolean {
  const settings = useSettings.getState().values;
  return !(
    session.environment === "production" &&
    settings["security.confirmProductionConnect"] &&
    !window.confirm(`"${session.name}" is a PRODUCTION server.\n\nOpen a connection?`)
  );
}

/** Opens the dual-pane SFTP explorer for an SSH or SFTP session. */
export function openSftp(session: Session): string | null {
  if (!confirmProduction(session)) return null;
  return useWorkspace.getState().openSessionView("sftp", session.name, {
    sessionId: session.id,
    environment: session.environment,
    color: session.color,
  });
}

/** Extra per-session actions shown in context menus and the command palette. */
export function sessionExtraActions(session: Session): MenuEntry[] {
  const out: MenuEntry[] = [];
  if (session.protocol === "ssh" || session.protocol === "sftp") {
    out.push({ label: "Open SFTP browser", icon: createElement(FolderTree), onSelect: () => openSftp(session) });
  }
  return out;
}

/** Opens a session in a new tab. Returns the tab id, or null if nothing was opened. */
export function connectSession(session: Session): string | null {
  if (session.protocol === "sftp") return openSftp(session);
  if (session.protocol !== "ssh" && session.protocol !== "local") {
    toast.info(`${protocolLabel(session.protocol)} sessions are not available yet`, {
      description: `This connection type is planned for ${PHASE[session.protocol] ?? "a later release"}. The session is saved and will work once the engine ships.`,
    });
    return null;
  }
  if (!confirmProduction(session)) return null;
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
