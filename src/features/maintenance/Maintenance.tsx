import { Component, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, ArchiveRestore, DownloadCloud, HardDriveDownload, Loader2, Lock, RefreshCw } from "lucide-react";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { isTauri } from "@/lib/transport";
import { writeClipboard } from "@/lib/clipboard";
import {
  pickBackupOpen,
  pickBackupSave,
  pickFullBackupOpen,
  pickFullBackupSave,
  relaunchApp,
} from "@/lib/dialogs";
import { Button } from "@/components/ui/button";
import { confirmDialog, promptText } from "@/components/ui/prompt";
import { formatBytes } from "@/features/sftp/fs";
import { formatRelative } from "@/lib/utils";
import type { BackupInfo, FullBackupInfo } from "@/types";
import { useAppInfo } from "@/hooks/useData";
import { t, useT } from "@/lib/i18n";

const counts = (b: BackupInfo) =>
  [
    t("maint.countSessions", { count: b.sessions }),
    t("maint.countFolders", { count: b.folders }),
    t("maint.countSshKeys", { count: b.sshKeys }),
    t("maint.countTunnels", { count: b.tunnels }),
    t("maint.countMacros", { count: b.macros }),
  ].join(", ");

/** Asks, stages the restore, then restarts NexTerm so the backup is applied before the database opens. */
export async function restoreFrom(path: string) {
  let info: BackupInfo;
  try {
    info = await api.backupInspect(path);
  } catch (e) {
    toast.error(t("maint.cannotRestore"), { description: toAppError(e).message });
    return false;
  }
  const ok = await confirmDialog({
    title: t("maint.confirmRestoreTitle"),
    message: t("maint.confirmRestoreMessage", { counts: counts(info) }),
    confirmLabel: t("maint.restoreAndRestart"),
    danger: true,
  });
  if (!ok) return false;
  try {
    await api.backupRestore(path);
    toast.success(t("maint.restoreScheduled"));
    await relaunchApp();
    return true;
  } catch (e) {
    toast.error(t("maint.restoreFailed"), { description: toAppError(e).message });
    return false;
  }
}

export function BackupSettings() {
  const t = useT();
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
      toast.success(t("maint.backupSaved"), { description: `${counts(info)} · ${formatBytes(info.bytes)}` });
      qc.invalidateQueries({ queryKey: ["backups"] });
    } catch (e) {
      toast.error(t("maint.backupFailed"), { description: toAppError(e).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" disabled={busy || !desktop} onClick={backupNow}>
          {busy ? <Loader2 className="animate-spin" /> : <HardDriveDownload />} {t("maint.backupNow")}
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
          <ArchiveRestore /> {t("maint.restoreFromFile")}
        </Button>
      </div>
      <p className="text-[0.82rem] text-muted">{t("maint.backupNote")}</p>
      <div>
        <div className="mb-1 text-[0.78rem] font-semibold text-muted uppercase">{t("maint.autoBackups")}</div>
        {(autos.data ?? []).length === 0 ? (
          <div className="text-[0.85rem] text-fg-2">{t("maint.noAutoBackups")}</div>
        ) : (
          <ul className="divide-y divide-border/60 rounded-md border border-border">
            {(autos.data ?? []).map((b) => (
              <li key={b.path} className="flex items-center gap-3 px-3 py-1.5 text-[0.85rem]">
                <span className="font-mono text-fg">{b.path.split(/[\\/]/).pop()}</span>
                <span className="flex-1 truncate text-fg-2">
                  {t("maint.countSessions", { count: b.sessions })} · {formatBytes(b.bytes)}
                  {b.modified ? ` · ${formatRelative(b.modified)}` : ""}
                </span>
                <Button size="sm" variant="ghost" onClick={() => restoreFrom(b.path)}>
                  {t("maint.restore")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

const fullCounts = (b: FullBackupInfo) =>
  [
    t("maint.countSessions", { count: b.sessions }),
    t("maint.countCredentials", { count: b.credentials }),
    t("maint.countSshKeys", { count: b.sshKeys }),
    t("maint.countKeyFiles", { count: b.managedKeyFiles }),
  ].join(", ");

/** Asks for the backup password, inspects to confirm it, then restores + restarts. */
export async function restoreFullFrom(path: string) {
  const password = await promptText({
    title: t("maint.fullBackupPasswordTitle"),
    label: t("maint.fullBackupPasswordLabel"),
    message: t("maint.fullBackupPasswordEnter"),
    password: true,
  });
  if (!password) return false;
  let info: FullBackupInfo;
  try {
    info = await api.fullBackupInspect(password, path);
  } catch (e) {
    toast.error(t("maint.fullBackupCannotRestore"), { description: toAppError(e).message });
    return false;
  }
  const ok = await confirmDialog({
    title: t("maint.fullConfirmRestoreTitle"),
    message: t("maint.fullConfirmRestoreMessage", { counts: fullCounts(info) }),
    confirmLabel: t("maint.restoreAndRestart"),
    danger: true,
  });
  if (!ok) return false;
  try {
    await api.fullBackupRestore(password, path);
    toast.success(t("maint.fullRestoreScheduled"));
    await relaunchApp();
    return true;
  } catch (e) {
    toast.error(t("maint.fullRestoreFailed"), { description: toAppError(e).message });
    return false;
  }
}

/** Full encrypted backup: one portable file carrying managed keys + vault secrets. */
export function FullBackupSettings() {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const desktop = isTauri();

  const createFull = async () => {
    const path = await pickFullBackupSave(`nexterm-full-${new Date().toISOString().slice(0, 10)}.nxbackup`);
    if (!path) return;
    const password = await promptText({
      title: t("maint.fullBackupPasswordTitle"),
      label: t("maint.fullBackupPasswordLabel"),
      message: t("maint.fullBackupPasswordNew"),
      password: true,
      confirmLabel: t("maint.fullBackupCreateConfirm"),
      validate: (v) => (v.length < 8 ? t("maint.fullBackupPasswordShort") : null),
    });
    if (!password) return;
    setBusy(true);
    try {
      const info = await api.fullBackupCreate(password, path);
      toast.success(t("maint.fullBackupSaved"), { description: fullCounts(info) });
    } catch (e) {
      toast.error(t("maint.fullBackupFailed"), { description: toAppError(e).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 py-3">
      <h3 className="flex items-center gap-1.5 text-[0.95rem] font-semibold text-fg">
        <Lock className="size-4" /> {t("maint.fullBackupTitle")}
      </h3>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" disabled={busy || !desktop} onClick={createFull}>
          {busy ? <Loader2 className="animate-spin" /> : <HardDriveDownload />} {t("maint.fullBackupCreate")}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={!desktop}
          onClick={async () => {
            const p = await pickFullBackupOpen();
            if (p) await restoreFullFrom(p);
          }}
        >
          <ArchiveRestore /> {t("maint.fullBackupRestore")}
        </Button>
      </div>
      <p className="text-[0.82rem] text-muted">{t("maint.fullBackupNote")}</p>
    </div>
  );
}

/** "Check for updates" — only signed releases are installed (Tauri updater). */
export function UpdateCheck() {
  const [state, setState] = useState<{ status: "idle" | "checking" | "none" | "available" | "installing" | "error"; version?: string; notes?: string; error?: string }>({ status: "idle" });
  const t = useT();
  const info = useAppInfo();
  if (!isTauri()) return <div className="text-[0.85rem] text-muted">{t("maint.updatesDesktop")}</div>;
  if (info.data && !info.data.updatesConfigured)
    return <div className="text-[0.85rem] text-fg-2">{t("maint.updatesDisabled")}</div>;
  const check = async () => {
    setState({ status: "checking" });
    try {
      const { check } = await import("@tauri-apps/plugin-updater");
      const u = await check();
      if (!u) return setState({ status: "none" });
      setState({ status: "available", version: u.version, notes: u.body ?? undefined });
      const ok = await confirmDialog({
        title: t("maint.installTitle", { version: u.version }),
        message: t("maint.installMessage", { notes: u.body ?? "" }),
        confirmLabel: t("maint.installAndRestart"),
      });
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
        {state.status === "checking" || state.status === "installing" ? <Loader2 className="animate-spin" /> : <DownloadCloud />} {t("maint.checkUpdates")}
      </Button>
      <span className="text-[0.85rem] text-fg-2">
        {state.status === "none" && t("maint.upToDate")}
        {state.status === "available" && t("maint.versionAvailable", { version: state.version ?? "" })}
        {state.status === "installing" && t("maint.installing", { version: state.version ?? "" })}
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
        toast.warning(t("maint.crashTitle"), {
          description: t("maint.crashDesc", { summary: r.summary }),
          duration: 20_000,
          action: {
            label: t("maint.copyReportPath"),
            onClick: () => writeClipboard(r.path).then(() => toast.success(t("common.pathCopied"))),
          },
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
            <h2 className="font-semibold text-fg">{t("maint.viewStopped")}</h2>
          </div>
          <p className="mt-2 text-fg-2">{t("maint.viewStoppedDesc")}</p>
          <pre className="mt-3 max-h-32 overflow-auto rounded bg-bg p-2 font-mono text-[0.78rem] text-error">{this.state.error.message}</pre>
          <Button className="mt-3" size="sm" onClick={() => this.setState({ error: null })}>
            <RefreshCw /> {t("maint.reloadView")}
          </Button>
        </div>
      </div>
    );
  }
}
