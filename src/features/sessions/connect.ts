import { createElement } from "react";
import { Activity, FolderTree, HardDrive, SquareArrowOutUpRight } from "lucide-react";
import { toast } from "sonner";
import type { Session } from "@/types";
import { useWorkspace } from "@/stores/workspace";
import { useSettings } from "@/stores/settings";
import type { MenuEntry } from "@/components/ui/menu";
import { api } from "@/lib/ipc";
import { t } from "@/lib/i18n";

/**
 * Pops a session out into a new OS window (multi-monitor). The new window opens a
 * FRESH instance of the session (new connection / fresh view), not a move of the
 * live one. Errors surface as a toast; in the browser preview the mock backend
 * opens a plain window instead.
 */
export function popoutSession(sessionId: string, title?: string | null): void {
  api.openSessionWindow(sessionId, title).catch((e) => {
    toast.error(t("popout.failed"), { description: e instanceof Error ? e.message : String(e) });
  });
}

function confirmProduction(session: Session): boolean {
  const settings = useSettings.getState().values;
  return !(
    session.environment === "production" &&
    settings["security.confirmProductionConnect"] &&
    !window.confirm(t("connect.confirmProduction", { name: session.name }))
  );
}

/** Opens the dual-pane file explorer for an SSH, SFTP, FTP/FTPS or S3 session. */
export function openSftp(session: Session): string | null {
  if (!confirmProduction(session)) return null;
  // Plain FTP sends credentials and data in clear text; warn like Telnet.
  if (session.protocol === "ftp" && !session.options.ftps) {
    toast.warning(t("connect.ftpNotEncrypted"), {
      description: t("connect.ftpNotEncryptedDesc", { name: session.name }),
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
  return useWorkspace.getState().openSessionView("monitor", t("connect.monitorSuffix", { name: session.name }), {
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
    out.push({ label: t("connect.openSftp"), icon: createElement(FolderTree), onSelect: () => openSftp(session) });
  }
  if (session.protocol === "ftp") {
    out.push({ label: t("connect.openFtp"), icon: createElement(FolderTree), onSelect: () => openSftp(session) });
  }
  if (session.protocol === "s3") {
    out.push({ label: t("connect.openS3"), icon: createElement(FolderTree), onSelect: () => openSftp(session) });
  }
  // "Mount as drive" is available for the protocols rclone can mount: SFTP
  // (SSH/SFTP sessions) and S3. Loaded lazily to avoid a static import cycle.
  if (session.protocol === "ssh" || session.protocol === "sftp" || session.protocol === "s3") {
    out.push({
      label: t("connect.mountDrive"),
      icon: createElement(HardDrive),
      onSelect: () => void import("@/features/mounts/mount").then((m) => m.mountSessionAsDrive(session)),
    });
  }
  if (session.protocol === "ssh") {
    out.push({ label: t("connect.monitorServer"), icon: createElement(Activity), onSelect: () => openMonitor(session) });
  }
  out.push({
    label: t("connect.openInNewWindow"),
    icon: createElement(SquareArrowOutUpRight),
    onSelect: () => popoutSession(session.id, session.name),
  });
  return out;
}

/** Opens a session in a new tab. Returns the tab id, or null if nothing was opened. */
export function connectSession(session: Session): string | null {
  if (session.protocol === "sftp" || session.protocol === "ftp" || session.protocol === "s3") return openSftp(session);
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
    toast.warning(t("connect.telnetNotEncrypted"), { description: t("connect.telnetNotEncryptedDesc", { name: session.name }) });
  }
  if (session.protocol === "rlogin" && !session.options.jumpHost?.sessionId) {
    toast.warning(t("connect.rloginNotEncrypted"), { description: t("connect.rloginNotEncryptedDesc", { name: session.name }) });
  }
  const ws = useWorkspace.getState();
  const meta = { sessionId: session.id, environment: session.environment, protocol: session.protocol, color: session.color };
  if (session.protocol === "local") {
    return ws.openTerminal({ kind: "local", sessionId: session.id }, session.name, meta);
  }
  if (session.protocol === "telnet" || session.protocol === "rlogin" || session.protocol === "serial")
    return ws.openTerminal({ kind: session.protocol, sessionId: session.id }, session.name, meta);
  return ws.openTerminal({ kind: "ssh", sessionId: session.id }, session.name, meta);
}

export function openLocalShell(shellId?: string | null, title = "Terminal"): string {
  return useWorkspace.getState().openTerminal({ kind: "local", shellId: shellId ?? null }, title);
}
