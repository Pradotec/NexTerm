import { ArrowDownToLine, ArrowUpFromLine, Pause, Play, RotateCcw, X, Trash } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/misc";
import { api } from "@/lib/ipc";
import { errorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useTransfers } from "@/stores/transfers";
import type { TransferInfo } from "@/types";
import { formatBytes } from "./fs";

export function formatEta(t: TransferInfo): string {
  if (t.status !== "running" || t.speed <= 0 || t.totalBytes <= 0) return "";
  const secs = Math.max(0, (t.totalBytes - t.transferredBytes) / t.speed);
  if (secs < 60) return `${Math.ceil(secs)} s left`;
  if (secs < 3600) return `${Math.floor(secs / 60)} min ${Math.round(secs % 60)} s left`;
  return `${Math.floor(secs / 3600)} h ${Math.round((secs % 3600) / 60)} min left`;
}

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

function Row({ t, compact }: { t: TransferInfo; compact?: boolean }) {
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
        <ArrowUpFromLine className="size-3.5 text-accent" aria-label="Upload" />
      ) : (
        <ArrowDownToLine className="size-3.5 text-success" aria-label="Download" />
      )}
      <div className="min-w-0">
        <div className="truncate font-medium text-fg">{t.name}</div>
        <div className="truncate text-[0.74rem] text-muted">
          {t.filesTotal > 1 ? `${t.filesDone}/${t.filesTotal} files` : ""}
          {t.filesSkipped > 0 ? ` · ${t.filesSkipped} skipped` : ""}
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
        <div className={cn("font-medium capitalize", STATUS_COLOR[t.status])} title={t.error ?? undefined}>
          {t.status}
        </div>
        <div className="truncate text-muted" title={t.error ?? undefined}>
          {t.status === "running" ? `${formatBytes(t.speed)}/s · ${formatEta(t)}` : t.error ?? ""}
        </div>
      </div>
      <div className="flex justify-end gap-0.5">
        {t.status === "running" && (
          <Tooltip content="Pause">
            <Button variant="ghost" size="icon-sm" aria-label="Pause" onClick={() => act(() => api.transferPause(t.id))}>
              <Pause />
            </Button>
          </Tooltip>
        )}
        {t.status === "paused" && (
          <Tooltip content="Resume">
            <Button variant="ghost" size="icon-sm" aria-label="Resume" onClick={() => act(() => api.transferResume(t.id))}>
              <Play />
            </Button>
          </Tooltip>
        )}
        {(t.status === "failed" || t.status === "cancelled") && (
          <Tooltip content="Retry (resumes partial files)">
            <Button variant="ghost" size="icon-sm" aria-label="Retry" onClick={() => act(() => api.transferRetry(t.id))}>
              <RotateCcw />
            </Button>
          </Tooltip>
        )}
        {(active || t.status === "paused") && (
          <Tooltip content="Cancel">
            <Button variant="ghost" size="icon-sm" aria-label="Cancel" onClick={() => act(() => api.transferCancel(t.id))}>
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
  const { items, order, clearFinished } = useTransfers();
  const list = order.map((id) => items[id]).filter((t) => t && (!sftpId || t.sftpId === sftpId)).reverse();
  const finished = list.filter((t) => ["completed", "failed", "cancelled"].includes(t.status)).length;
  return (
    <div className={cn("flex min-h-0 flex-col bg-sidebar", className)}>
      <div className="flex h-7 shrink-0 items-center gap-2 border-b border-border px-3 text-[0.78rem]">
        <span className="font-semibold text-fg-2">Transfers</span>
        <span className="text-muted">{list.length === 0 ? "none" : `${list.length - finished} active · ${finished} finished`}</span>
        <Button variant="ghost" size="sm" className="ml-auto h-5 text-[0.75rem]" disabled={!finished} onClick={() => act(clearFinished)}>
          <Trash className="size-3" /> Clear finished
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {list.length === 0 ? (
          <div className="p-4 text-center text-[0.8rem] text-muted">
            {compact
              ? "Drop files from your computer here, or use Upload / Download."
              : "Drag files between the panes, or use Upload / Download, to start a transfer."}
          </div>
        ) : (
          list.map((t) => <Row key={t.id} t={t} compact={compact} />)
        )}
      </div>
    </div>
  );
}
