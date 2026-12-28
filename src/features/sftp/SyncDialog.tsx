import { useEffect, useState } from "react";
import { ArrowRight, FilePlus2, RefreshCw, Loader2, Trash2, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/ipc";
import { errorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n";
import type { SyncAction, SyncSummary, TransferDirection } from "@/types";
import { formatBytes } from "./fs";

export interface SyncRequest {
  direction: TransferDirection;
  localDir: string;
  remoteDir: string;
}

const ACTION_ICON: Record<SyncAction, typeof FilePlus2> = {
  copy: FilePlus2,
  update: RefreshCw,
  skip: FilePlus2,
  extraneous: Trash2,
};

const ACTION_COLOR: Record<SyncAction, string> = {
  copy: "text-success",
  update: "text-accent",
  skip: "text-muted",
  extraneous: "text-warning",
};

/**
 * One-way directory mirror. Loads a non-destructive plan first (what would be
 * copied / updated / left extraneous) and only runs once the user confirms.
 * Deleting files found only on the destination is opt-in and off by default.
 */
export function SyncDialog({
  sftpId,
  request,
  onClose,
  onStarted,
}: {
  sftpId: string;
  request: SyncRequest | null;
  onClose: () => void;
  onStarted?: () => void;
}) {
  const t = useT();
  const [summary, setSummary] = useState<SyncSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [deleteExtraneous, setDeleteExtraneous] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSummary(null);
    setError(null);
    setDeleteExtraneous(false);
    if (!request) return;
    setLoading(true);
    let active = true;
    api
      .sftpSyncPlan(sftpId, request.direction, request.localDir, request.remoteDir)
      .then((s) => active && setSummary(s))
      .catch((e) => active && setError(errorMessage(e)))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [request, sftpId]);

  const run = async () => {
    if (!request) return;
    setRunning(true);
    try {
      const res = await api.sftpSyncRun(
        sftpId,
        request.direction,
        request.localDir,
        request.remoteDir,
        deleteExtraneous,
      );
      toast.success(t("sync.started"), {
        description: t("sync.startedDesc", { copy: res.toCopy, update: res.toUpdate, deleted: res.deleted }),
      });
      onStarted?.();
      onClose();
    } catch (e) {
      toast.error(t("sync.failed"), { description: errorMessage(e) });
    } finally {
      setRunning(false);
    }
  };

  const toDelete = deleteExtraneous ? (summary?.extraneous ?? 0) : 0;
  const nothingToDo = !!summary && summary.toCopy === 0 && summary.toUpdate === 0 && toDelete === 0;
  const visible = summary?.items.filter((i) => i.action !== "skip") ?? [];

  const source = request?.direction === "upload" ? t("files.localLabel") : t("sync.remote");
  const dest = request?.direction === "upload" ? t("sync.remote") : t("files.localLabel");

  return (
    <Dialog open={!!request} onOpenChange={(o) => !o && !running && onClose()}>
      <DialogContent title={t("sync.title")} description={t("sync.desc")} className="w-[560px]">
        <DialogBody>
          <div className="mb-3 flex items-center justify-center gap-2 text-[0.85rem] text-fg-2">
            <span className="font-medium">{source}</span>
            <ArrowRight className="size-4 text-accent" />
            <span className="font-medium">{dest}</span>
          </div>

          {loading && (
            <div className="flex items-center justify-center gap-2 py-6 text-muted">
              <Loader2 className="size-4 animate-spin" /> {t("sync.scanning")}
            </div>
          )}
          {error && <p className="py-4 text-center text-[0.85rem] text-error">{error}</p>}

          {summary && !loading && (
            <>
              <div className="grid grid-cols-4 gap-2 text-center">
                <Stat label={t("sync.toCopy")} value={summary.toCopy} color="text-success" />
                <Stat label={t("sync.toUpdate")} value={summary.toUpdate} color="text-accent" />
                <Stat label={t("sync.unchanged")} value={summary.unchanged} color="text-muted" />
                <Stat label={t("sync.extraneous")} value={summary.extraneous} color="text-warning" />
              </div>

              {visible.length > 0 && (
                <ul className="mt-3 max-h-48 overflow-auto rounded border border-border bg-main p-1 text-[0.8rem]">
                  {visible.map((it) => {
                    const Icon = ACTION_ICON[it.action];
                    return (
                      <li key={`${it.action}:${it.rel}`} className="flex items-center gap-2 px-2 py-0.5">
                        <Icon className={cn("size-3.5 shrink-0", ACTION_COLOR[it.action])} />
                        <span className="truncate font-mono text-fg-2" title={it.rel}>
                          {it.rel}
                        </span>
                        <span className="ml-auto shrink-0 text-[0.72rem] text-muted tabular-nums">
                          {it.action === "extraneous" ? t(`sync.action.extraneous`) : formatBytes(it.size)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}

              <label className="mt-3 flex items-start gap-2 text-[0.83rem] text-fg-2">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 accent-[var(--nx-accent)]"
                  checked={deleteExtraneous}
                  onChange={(e) => setDeleteExtraneous(e.target.checked)}
                  disabled={summary.extraneous === 0}
                />
                <span>
                  {t("sync.deleteExtraneous")}
                  <span className="block text-[0.76rem] text-muted">{t("sync.deleteExtraneousHint")}</span>
                </span>
              </label>
              {toDelete > 0 && (
                <p className="mt-2 flex items-center gap-1.5 rounded bg-warning/10 px-2 py-1.5 text-[0.8rem] text-warning">
                  <AlertTriangle className="size-3.5 shrink-0" />
                  {t("sync.deleteWarning", { count: toDelete, dest })}
                </p>
              )}
              {nothingToDo && <p className="mt-3 text-center text-[0.83rem] text-muted">{t("sync.upToDate")}</p>}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={running}>
            {t("common.cancel")}
          </Button>
          <Button onClick={run} disabled={!summary || loading || running || nothingToDo}>
            {running ? <Loader2 className="size-4 animate-spin" /> : null}
            {t("sync.run")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Stat({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className="rounded border border-border bg-sidebar px-1 py-2">
      <div className={cn("text-lg font-semibold tabular-nums", color)}>{value}</div>
      <div className="text-[0.72rem] text-muted">{label}</div>
    </div>
  );
}
