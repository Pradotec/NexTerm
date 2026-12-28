import { ArrowDownToLine, ArrowUpFromLine, Pause, Play, RotateCcw, Shield, ShieldAlert, ShieldCheck, X, Trash } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/misc";
import { api } from "@/lib/ipc";
import { errorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useTransfers } from "@/stores/transfers";
import { t as tr, useT, type MessageKey } from "@/lib/i18n";
import type { TransferInfo } from "@/types";
import { formatBytes } from "./fs";

export function formatEta(t: TransferInfo): string {
  if (t.status !== "running" || t.speed <= 0 || t.totalBytes <= 0) return "";
  const secs = Math.max(0, (t.totalBytes - t.transferredBytes) / t.speed);
  if (secs < 60) return tr("transfer.etaSeconds", { secs: Math.ceil(secs) });
  if (secs < 3600) return tr("transfer.etaMinutes", { min: Math.floor(secs / 60), secs: Math.round(secs % 60) });
  return tr("transfer.etaHours", { hours: Math.floor(secs / 3600), min: Math.round((secs % 3600) / 60) });
}

const STATUS_LABEL: Record<TransferInfo["status"], MessageKey> = {
  queued: "transfer.statusQueued",
  running: "transfer.statusRunning",
  paused: "transfer.statusPaused",
  completed: "transfer.statusCompleted",
  failed: "transfer.statusFailed",
  cancelled: "transfer.statusCancelled",
};

const STATUS_COLOR: Record<TransferInfo["status"], string> = {
  queued: "text-muted",
  running: "text-accent",
  paused: "text-warning",
  completed: "text-success",
  failed: "text-error",
  cancelled: "text-muted",
};

function act(fn: () => Promise<void>) {
  fn().catch((e) => toast.error(errorMessage(e)));
}

/** Shows the SHA-256 verification state for a transfer that requested it. */
function VerifyBadge({ t }: { t: TransferInfo }) {
  const T = useT();
  if (!t.verify) return null;
  if (t.verified === true)
    return (
      <Tooltip content={T("transfer.verifyOk")}>
        <ShieldCheck className="size-3.5 shrink-0 text-success" aria-label={T("transfer.verifyOk")} />
      </Tooltip>
    );
  if (t.verified === false)
    return (
      <Tooltip content={T("transfer.verifyFail")}>
        <ShieldAlert className="size-3.5 shrink-0 text-error" aria-label={T("transfer.verifyFail")} />
      </Tooltip>
    );
  return (
    <Tooltip content={T("transfer.verifyPending")}>
      <Shield className="size-3.5 shrink-0 text-muted" aria-label={T("transfer.verifyPending")} />
    </Tooltip>
  );
}

function Row({ t, compact }: { t: TransferInfo; compact?: boolean }) {
  const T = useT();
  const pct = t.totalBytes > 0 ? Math.min(100, (t.transferredBytes / t.totalBytes) * 100) : t.status === "completed" ? 100 : 0;
  const active = t.status === "running" || t.status === "queued";
  return (
    <div
      className={cn(
        "grid items-center gap-3 border-b border-border/60 px-3 py-1.5 text-[0.82rem]",
        compact
          ? "grid-cols-[18px_minmax(0,1fr)_minmax(80px,0.8fr)_64px_auto] gap-2 px-2"
          : "grid-cols-[18px_minmax(0,1.3fr)_minmax(0,1.6fr)_minmax(140px,1fr)_120px_76px]",
      )}
    >
      {t.direction === "upload" ? (
        <ArrowUpFromLine className="size-3.5 text-accent" aria-label={T("files.upload")} />
      ) : (
        <ArrowDownToLine className="size-3.5 text-success" aria-label={T("files.download")} />
      )}
      <div className="min-w-0">
        <div className="flex items-center gap-1">
          <span className="truncate font-medium text-fg">{t.name}</span>
          <VerifyBadge t={t} />
        </div>
        <div className="truncate text-[0.74rem] text-muted">
          {t.filesTotal > 1 ? T("transfer.filesProgress", { done: t.filesDone, total: t.filesTotal }) : ""}
          {t.filesSkipped > 0 ? T("transfer.skipped", { count: t.filesSkipped }) : ""}
        </div>
      </div>
      <div className={cn("min-w-0 text-[0.74rem] text-fg-2", compact && "hidden")}>
        <div className="truncate" title={t.source}>
          {t.source}
        </div>
        <div className="truncate text-muted" title={t.destination}>
          → {t.destination}
        </div>
      </div>
      <div>
        <div className="h-1.5 overflow-hidden rounded-full bg-panel">
          <div
            className={cn("h-full rounded-full transition-[width]", t.status === "failed" ? "bg-error" : t.status === "paused" ? "bg-warning" : t.status === "completed" ? "bg-success" : "bg-accent")}
            style={{ width: `${pct}%` }}
          />
        </div>
        <div className="mt-0.5 flex justify-between text-[0.72rem] text-muted tabular-nums">
          <span>
            {formatBytes(t.transferredBytes)} / {formatBytes(t.totalBytes)}
          </span>
          <span>{Math.round(pct)}%</span>
        </div>
      </div>
      <div className="text-[0.74rem] tabular-nums">
        <div className={cn("font-medium", STATUS_COLOR[t.status])} title={t.error ?? undefined}>
          {T(STATUS_LABEL[t.status])}
        </div>
        <div className="truncate text-muted" title={t.error ?? undefined}>
          {t.status === "running" ? `${formatBytes(t.speed)}/s · ${formatEta(t)}` : t.error ?? ""}
        </div>
      </div>
      <div className="flex justify-end gap-0.5">
        {t.status === "running" && (
          <Tooltip content={T("transfer.pause")}>
            <Button variant="ghost" size="icon-sm" aria-label={T("transfer.pause")} onClick={() => act(() => api.transferPause(t.id))}>
              <Pause />
            </Button>
          </Tooltip>
        )}
        {t.status === "paused" && (
          <Tooltip content={T("transfer.resume")}>
            <Button variant="ghost" size="icon-sm" aria-label={T("transfer.resume")} onClick={() => act(() => api.transferResume(t.id))}>
              <Play />
            </Button>
          </Tooltip>
        )}
        {(t.status === "failed" || t.status === "cancelled") && (
          <Tooltip content={T("transfer.retry")}>
            <Button variant="ghost" size="icon-sm" aria-label={T("transfer.retryShort")} onClick={() => act(() => api.transferRetry(t.id))}>
              <RotateCcw />
            </Button>
          </Tooltip>
        )}
        {(active || t.status === "paused") && (
          <Tooltip content={T("transfer.cancel")}>
            <Button variant="ghost" size="icon-sm" aria-label={T("transfer.cancel")} onClick={() => act(() => api.transferCancel(t.id))}>
              <X />
            </Button>
          </Tooltip>
        )}
      </div>
    </div>
  );
}

export function TransferPanel({
  sftpId,
  className,
  compact = false,
}: {
  sftpId?: string;
  className?: string;
  /** Narrow layout (SSH file explorer beside a terminal). */
  compact?: boolean;
}) {
  const T = useT();
  const { items, order, clearFinished } = useTransfers();
  const list = order.map((id) => items[id]).filter((t) => t && (!sftpId || t.sftpId === sftpId)).reverse();
  const finished = list.filter((t) => ["completed", "failed", "cancelled"].includes(t.status)).length;
  return (
    <div className={cn("flex min-h-0 flex-col bg-sidebar", className)}>
      <div className="flex h-7 shrink-0 items-center gap-2 border-b border-border px-3 text-[0.78rem]">
        <span className="font-semibold text-fg-2">{T("transfer.title")}</span>
        <span className="text-muted">{list.length === 0 ? T("transfer.none") : T("transfer.summary", { active: list.length - finished, finished })}</span>
        <Button variant="ghost" size="sm" className="ml-auto h-5 text-[0.75rem]" disabled={!finished} onClick={() => act(clearFinished)}>
          <Trash className="size-3" /> {T("transfer.clearFinished")}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {list.length === 0 ? (
          <div className="p-4 text-center text-[0.8rem] text-muted">
            {compact ? T("transfer.emptyCompact") : T("transfer.empty")}
          </div>
        ) : (
          list.map((t) => <Row key={t.id} t={t} compact={compact} />)
        )}
      </div>
    </div>
  );
}
