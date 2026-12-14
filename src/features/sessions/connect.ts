import { createElement } from "react";
import { Activity, FolderTree } from "lucide-react";
import { toast } from "sonner";
import type { Session } from "@/types";
import { useWorkspace } from "@/stores/workspace";
import { useSettings } from "@/stores/settings";
import type { MenuEntry } from "@/components/ui/menu";

function confirmProduction(session: Session): boolean {
  const settings = useSettings.getState().values;
  return !(
    session.environment === "production" &&
    settings["security.confirmProductionConnect"] &&
    !window.confirm(`"${session.name}" is a PRODUCTION server.\n\nOpen a connection?`)
  );
}

/** Opens the dual-pane file explorer for an SSH, SFTP or FTP/FTPS session. */
export function openSftp(session: Session): string | null {
  if (!confirmProduction(session)) return null;
  // Plain FTP sends credentials and data in clear text; warn like Telnet.
  if (session.protocol === "ftp" && !session.options.ftps) {
    toast.warning("FTP is not encrypted", {
      description: `Everything sent to "${session.name}", the password included, crosses the network in clear text. Turn on FTPS (explicit TLS) in the session, or use SFTP instead.`,
    });
  }
  return useWorkspace.getState().openSessionView("sftp", session.name, {
    sessionId: session.id,
    environment: session.environment,
    protocol: session.protocol,
    color: session.color,
  });
}

/** Opens the monitoring tab. Monitoring itself only starts on the user's request. */
export function openMonitor(session: Session): string {
  return useWorkspace.getState().openSessionView("monitor", `${session.name} · monitor`, {
    sessionId: session.id,
    environment: session.environment,
    protocol: session.protocol,
    color: session.color,
  });
}

/** Extra per-session actions shown in context menus and the command palette. */
export function sessionExtraActions(session: Session): MenuEntry[] {
  const out: MenuEntry[] = [];
  if (session.protocol === "ssh" || session.protocol === "sftp") {
    out.push({ label: "Open SFTP browser", icon: createElement(FolderTree), onSelect: () => openSftp(session) });
  }
  if (session.protocol === "ftp") {
    out.push({ label: "Open FTP browser", icon: createElement(FolderTree), onSelect: () => openSftp(session) });
  }
  if (session.protocol === "ssh") {
    out.push({ label: "Monitor server", icon: createElement(Activity), onSelect: () => openMonitor(session) });
  }
  return out;
}

/** Opens a session in a new tab. Returns the tab id, or null if nothing was opened. */
export function connectSession(session: Session): string | null {
  if (session.protocol === "sftp" || session.protocol === "ftp") return openSftp(session);
  if (session.protocol === "rdp" || session.protocol === "vnc") {
    if (!confirmProduction(session)) return null;
    return useWorkspace.getState().openSessionView("remote-desktop", session.name, {
      sessionId: session.id,
      environment: session.environment,
      protocol: session.protocol,
      color: session.color,
    });
  }
  if (!confirmProduction(session)) return null;
  if (session.protocol === "telnet" && !session.options.jumpHost?.sessionId) {
    toast.warning("Telnet is not encrypted", { description: `Everything typed in "${session.name}", passwords included, crosses the network in clear text. Prefer SSH, or route it through an SSH bastion.` });
  }
  const ws = useWorkspace.getState();
  const meta = { sessionId: session.id, environment: session.environment, protocol: session.protocol, color: session.color };
  if (session.protocol === "local") {
    return ws.openTerminal({ kind: "local", sessionId: session.id }, session.name, meta);
  }
  if (session.protocol === "telnet" || session.protocol === "serial")
    return ws.openTerminal({ kind: session.protocol, sessionId: session.id }, session.name, meta);
  return ws.openTerminal({ kind: "ssh", sessionId: session.id }, session.name, meta);
}

export function openLocalShell(shellId?: string | null, title = "Terminal"): string {
  return useWorkspace.getState().openTerminal({ kind: "local", shellId: shellId ?? null }, title);
}
