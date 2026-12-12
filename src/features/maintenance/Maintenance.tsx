import { Component, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, ArchiveRestore, DownloadCloud, HardDriveDownload, Loader2, RefreshCw } from "lucide-react";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { isTauri } from "@/lib/transport";
import { writeClipboard } from "@/lib/clipboard";
import { pickBackupOpen, pickBackupSave, relaunchApp } from "@/lib/dialogs";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/prompt";
import { formatBytes } from "@/features/sftp/fs";
import { formatRelative } from "@/lib/utils";
import type { BackupInfo } from "@/types";
import { useAppInfo } from "@/hooks/useData";

const counts = (b: BackupInfo) =>
  `${b.sessions} session${b.sessions === 1 ? "" : "s"}, ${b.folders} folder${b.folders === 1 ? "" : "s"}, ${b.sshKeys} SSH key${b.sshKeys === 1 ? "" : "s"}, ${b.tunnels} tunnel${b.tunnels === 1 ? "" : "s"}, ${b.macros} macro${b.macros === 1 ? "" : "s"}`;

/** Asks, stages the restore, then restarts NexTerm so the backup is applied before the database opens. */
export async function restoreFrom(path: string) {
  let info: BackupInfo;
  try {
    info = await api.backupInspect(path);
  } catch (e) {
    toast.error("Cannot restore this file", { description: toAppError(e).message });
    return false;
  }
  const ok = await confirmDialog({
    title: "Restore this backup?",
    message: `${counts(info)}.\n\nNexTerm restarts and replaces all current sessions, folders, settings and history with the backup. The current database is kept next to it (nexterm.pre-restore-….db). Passwords stay in your system vault: on another computer they must be entered again.`,
    confirmLabel: "Restore and restart",
    danger: true,
  });
  if (!ok) return false;
  try {
    await api.backupRestore(path);
    toast.success("Restore scheduled — restarting…");
    await relaunchApp();
    return true;
  } catch (e) {
    toast.error("Restore failed", { description: toAppError(e).message });
    return false;
  }
}

export function BackupSettings() {
  const qc = useQueryClient();
  const autos = useQuery({ queryKey: ["backups", "auto"], queryFn: api.backupListAuto });
  const [busy, setBusy] = useState(false);
  const desktop = isTauri();

  const backupNow = async () => {
    const path = await pickBackupSave(`nexterm-backup-${new Date().toISOString().slice(0, 10)}.ntbak`);
    if (!path) return;
    setBusy(true);
    try {
      const info = await api.backupCreate(path);
      toast.success("Backup saved", { description: `${counts(info)} · ${formatBytes(info.bytes)}` });
      qc.invalidateQueries({ queryKey: ["backups"] });
    } catch (e) {
      toast.error("Backup failed", { description: toAppError(e).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" disabled={busy || !desktop} onClick={backupNow}>
          {busy ? <Loader2 className="animate-spin" /> : <HardDriveDownload />} Back up now…
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={!desktop}
          onClick={async () => {
            const p = await pickBackupOpen();
            if (p) await restoreFrom(p);
          }}
        >
          <ArchiveRestore /> Restore from file…
        </Button>
      </div>
      <p className="text-[0.82rem] text-muted">
        Backups contain sessions, folders, SSH key metadata, tunnels, macros, settings and history. Passwords and passphrases are never included: they stay in the system credential vault. NexTerm also keeps one automatic backup per day (last 7).
      </p>
      <div>
        <div className="mb-1 text-[0.78rem] font-semibold text-muted uppercase">Automatic backups</div>
        {(autos.data ?? []).length === 0 ? (
          <div className="text-[0.85rem] text-fg-2">None yet — the first one is made at the next start.</div>
        ) : (
          <ul className="divide-y divide-border/60 rounded-md border border-border">
            {(autos.data ?? []).map((b) => (
              <li key={b.path} className="flex items-center gap-3 px-3 py-1.5 text-[0.85rem]">
                <span className="font-mono text-fg">{b.path.split(/[\\/]/).pop()}</span>
                <span className="flex-1 truncate text-fg-2">
                  {b.sessions} sessions · {formatBytes(b.bytes)}
                  {b.modified ? ` · ${formatRelative(b.modified)}` : ""}
                </span>
                <Button size="sm" variant="ghost" onClick={() => restoreFrom(b.path)}>
                  Restore…
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** "Check for updates" — only signed releases are installed (Tauri updater). */
export function UpdateCheck() {
  const [state, setState] = useState<{ status: "idle" | "checking" | "none" | "available" | "installing" | "error"; version?: string; notes?: string; error?: string }>({ status: "idle" });
  const info = useAppInfo();
  if (!isTauri()) return <div className="text-[0.85rem] text-muted">Updates are checked in the desktop app.</div>;
  if (info.data && !info.data.updatesConfigured)
    return (
      <div className="text-[0.85rem] text-fg-2">
        Automatic updates are not enabled in this build (no update signing key). Install new versions with the latest
        installer.
      </div>
    );
  const check = async () => {
    setState({ status: "checking" });
    try {
      const { check } = await import("@tauri-apps/plugin-updater");
      const u = await check();
      if (!u) return setState({ status: "none" });
      setState({ status: "available", version: u.version, notes: u.body ?? undefined });
      const ok = await confirmDialog({ title: `Install NexTerm ${u.version}?`, message: `${u.body ?? ""}\n\nThe update is verified against NexTerm's signing key before it is installed. Open sessions are closed when NexTerm restarts.`, confirmLabel: "Install and restart" });
      if (!ok) return;
      setState({ status: "installing", version: u.version });
      await u.downloadAndInstall();
      await relaunchApp();
    } catch (e) {
      setState({ status: "error", error: toAppError(e).message });
    }
  };
  return (
    <div className="flex items-center gap-3">
      <Button size="sm" variant="secondary" onClick={check} disabled={state.status === "checking" || state.status === "installing"}>
        {state.status === "checking" || state.status === "installing" ? <Loader2 className="animate-spin" /> : <DownloadCloud />} Check for updates
      </Button>
      <span className="text-[0.85rem] text-fg-2">
        {state.status === "none" && "NexTerm is up to date."}
        {state.status === "available" && `Version ${state.version} is available.`}
        {state.status === "installing" && `Installing ${state.version}…`}
        {state.status === "error" && <span className="text-error">{state.error}</span>}
      </span>
    </div>
  );
}

/** Tells the user, once, that NexTerm crashed last time and where the local report is. */
export function CrashNotice() {
  useEffect(() => {
    api
      .crashReportsPending()
      .then((reports) => {
        if (!reports.length) return;
        const r = reports[0];
        toast.warning("NexTerm closed unexpectedly last time", {
          description: `A crash report was saved on this computer (nothing was sent). ${r.summary}`,
          duration: 20_000,
          action: { label: "Copy report path", onClick: () => writeClipboard(r.path).then(() => toast.success("Path copied")) },
          onDismiss: () => void api.crashReportsDismiss(),
          onAutoClose: () => void api.crashReportsDismiss(),
        });
      })
      .catch(() => {});
    const onError = (e: ErrorEvent) => void api.logFrontendError(e.message, e.error?.stack ?? null).catch(() => {});
    const onRejection = (e: PromiseRejectionEvent) => {
      const r = e.reason as { message?: string; stack?: string } | undefined;
      void api.logFrontendError(`unhandled rejection: ${r?.message ?? String(e.reason)}`, r?.stack ?? null).catch(() => {});
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);
  return null;
}

/** Keeps one broken view from blanking the whole window. */
export class ViewErrorBoundary extends Component<{ children: React.ReactNode; name: string }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    void api.logFrontendError(`view "${this.props.name}" crashed: ${error.message}`, error.stack ?? null).catch(() => {});
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex h-full items-center justify-center p-8">
        <div className="max-w-md rounded-lg border border-border bg-sidebar p-6">
          <div className="flex items-center gap-2 text-warning">
            <AlertTriangle className="size-5" />
            <h2 className="font-semibold text-fg">This view stopped working</h2>
          </div>
          <p className="mt-2 text-fg-2">Other tabs and connections are not affected. The error was written to NexTerm's log.</p>
          <pre className="mt-3 max-h-32 overflow-auto rounded bg-bg p-2 font-mono text-[0.78rem] text-error">{this.state.error.message}</pre>
          <Button className="mt-3" size="sm" onClick={() => this.setState({ error: null })}>
            <RefreshCw /> Reload view
          </Button>
        </div>
      </div>
    );
  }
}
