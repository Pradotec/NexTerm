import { useEffect, useState } from "react";
import { ArrowLeftRight, ArrowRight, ArrowLeft, Loader2, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/ipc";
import { errorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n";
import type { BidiSummary, ConflictResolution } from "@/types";

export interface BidiSyncRequest {
  localDir: string;
  remoteDir: string;
}

const RESOLUTIONS: ConflictResolution[] = ["local", "remote", "both", "skip"];

/**
 * Two-way (bidirectional) directory sync. Loads a non-destructive plan first
 * (push / pull / conflict / skip — never a delete) and only runs once the user
 * confirms, resolving each conflict explicitly. Nothing is ever deleted.
 */
export function BidiSyncDialog({
  sftpId,
  request,
  onClose,
  onDone,
}: {
  sftpId: string;
  request: BidiSyncRequest | null;
  onClose: () => void;
  onDone?: () => void;
}) {
  const t = useT();
  const [summary, setSummary] = useState<BidiSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resolutions, setResolutions] = useState<Record<string, ConflictResolution>>({});

  useEffect(() => {
    setSummary(null);
    setError(null);
    setResolutions({});
    if (!request) return;
    setLoading(true);
    let active = true;
    api
      .sftpSyncPlanBidi(sftpId, request.localDir, request.remoteDir)
      .then((s) => {
        if (!active) return;
        setSummary(s);
        // Default every conflict to "skip" so nothing is overwritten by accident.
        const defaults: Record<string, ConflictResolution> = {};
        for (const it of s.items) if (it.action === "conflict") defaults[it.rel] = "skip";
        setResolutions(defaults);
      })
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
      const res = await api.sftpSyncRunBidi(sftpId, request.localDir, request.remoteDir, resolutions);
      toast.success(t("sync.started"), {
        description: t("bidi.startedDesc", { pushed: res.pushed, pulled: res.pulled, skipped: res.skipped }),
      });
      onDone?.();
      onClose();
    } catch (e) {
      toast.error(t("sync.failed"), { description: errorMessage(e) });
    } finally {
      setRunning(false);
    }
  };

  const conflicts = summary?.items.filter((i) => i.action === "conflict") ?? [];
  const nothingToDo = !!summary && summary.push === 0 && summary.pull === 0 && summary.conflicts === 0;

  return (
    <Dialog open={!!request} onOpenChange={(o) => !o && !running && onClose()}>
      <DialogContent title={t("bidi.title")} description={t("bidi.desc")} className="w-[600px]">
        <DialogBody>
          <div className="mb-3 flex items-center justify-center gap-2 text-[0.85rem] text-fg-2">
            <span className="font-medium">{t("files.localLabel")}</span>
            <ArrowLeftRight className="size-4 text-accent" />
            <span className="font-medium">{t("sync.remote")}</span>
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
                <Stat label={t("bidi.push")} value={summary.push} color="text-success" />
                <Stat label={t("bidi.pull")} value={summary.pull} color="text-accent" />
                <Stat label={t("bidi.conflicts")} value={summary.conflicts} color="text-warning" />
                <Stat label={t("sync.unchanged")} value={summary.unchanged} color="text-muted" />
              </div>

              {conflicts.length > 0 && (
                <div className="mt-3">
                  <p className="mb-1 flex items-center gap-1.5 text-[0.8rem] text-warning">
                    <AlertTriangle className="size-3.5 shrink-0" />
                    {t("bidi.conflictsHint")}
                  </p>
                  <ul className="max-h-48 overflow-auto rounded border border-border bg-main p-1 text-[0.8rem]">
                    {conflicts.map((it) => (
                      <li key={it.rel} className="flex items-center gap-2 px-2 py-1">
                        <span className="min-w-0 flex-1 truncate font-mono text-fg-2" title={it.rel}>
                          {it.rel}
                        </span>
                        <select
                          aria-label={t("bidi.resolveAria", { name: it.rel })}
                          value={resolutions[it.rel] ?? "skip"}
                          onChange={(e) =>
                            setResolutions((r) => ({ ...r, [it.rel]: e.target.value as ConflictResolution }))
                          }
                          className="shrink-0 rounded border border-border bg-secondary px-1.5 py-0.5 text-[0.75rem] text-fg outline-none focus:border-accent"
                        >
                          {RESOLUTIONS.map((res) => (
                            <option key={res} value={res}>
                              {t(`bidi.keep.${res}`)}
                            </option>
                          ))}
                        </select>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {summary.push + summary.pull > 0 && (
                <ul className="mt-3 max-h-40 overflow-auto rounded border border-border bg-main p-1 text-[0.8rem]">
                  {summary.items
                    .filter((i) => i.action === "push" || i.action === "pull")
                    .map((it) => (
                      <li key={`${it.action}:${it.rel}`} className="flex items-center gap-2 px-2 py-0.5">
                        {it.action === "push" ? (
                          <ArrowRight className="size-3.5 shrink-0 text-success" />
                        ) : (
                          <ArrowLeft className="size-3.5 shrink-0 text-accent" />
                        )}
                        <span className="truncate font-mono text-fg-2" title={it.rel}>
                          {it.rel}
                        </span>
                      </li>
                    ))}
                </ul>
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
