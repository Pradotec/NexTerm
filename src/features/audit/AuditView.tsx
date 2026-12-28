import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ClipboardList, Download, FileJson, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { useActivity } from "@/hooks/useData";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/misc";
import { confirmDialog } from "@/components/ui/prompt";
import { cn, formatDateTime } from "@/lib/utils";
import { writeClipboard } from "@/lib/clipboard";
import { pickSavePath } from "@/lib/dialogs";
import { errorMessage } from "@/lib/errors";
import { useT, type MessageKey } from "@/lib/i18n";
import { ACTIVITY_CATEGORIES, type ActivityCategory, type ActivityFilter } from "@/types";

const CATEGORY_LABEL: Record<ActivityCategory, MessageKey> = {
  tunnel: "audit.cat.tunnel",
  macro: "audit.cat.macro",
  multi_exec: "audit.cat.multi_exec",
  network: "audit.cat.network",
  monitoring: "audit.cat.monitoring",
  transfer: "audit.cat.transfer",
  system: "audit.cat.system",
};

type Tone = "ok" | "error" | "warn" | "info";

const toneOf = (s: string): Tone =>
  s === "ok" || s === "connected" || s === "completed"
    ? "ok"
    : s === "error" || s === "failed"
      ? "error"
      : s === "warn" || s === "warning" || s === "cancelled" || s === "skipped"
        ? "warn"
        : "info";

function Badge({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        "inline-block rounded px-1.5 py-0.5 text-[0.78rem] font-medium",
        tone === "ok" && "bg-success/15 text-success",
        tone === "error" && "bg-error/15 text-error",
        tone === "warn" && "bg-warning/15 text-warning",
        tone === "info" && "bg-secondary text-fg-2",
      )}
    >
      {children}
    </span>
  );
}

/** Base name of a saved path, for the success toast (handles both separators). */
function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

export function AuditView() {
  const t = useT();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [cats, setCats] = useState<Set<ActivityCategory>>(new Set());
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  // Date inputs are local calendar days; widen `to` to end-of-day so a single
  // day selected on both ends still matches that whole day.
  const filter: ActivityFilter = useMemo(
    () => ({
      categories: cats.size ? [...cats] : undefined,
      search: search.trim() || undefined,
      from: from ? new Date(from).toISOString() : undefined,
      to: to ? new Date(`${to}T23:59:59.999`).toISOString() : undefined,
      limit: 2000,
    }),
    [cats, search, from, to],
  );

  const activity = useActivity(filter);
  const rows = activity.data ?? [];
  const filtered = !!(search || cats.size || from || to);

  const toggleCat = (c: ActivityCategory) =>
    setCats((prev) => {
      const next = new Set(prev);
      if (next.has(c)) next.delete(c);
      else next.add(c);
      return next;
    });

  const resetFilters = () => {
    setSearch("");
    setCats(new Set());
    setFrom("");
    setTo("");
  };

  const doExport = async (format: "csv" | "json") => {
    try {
      const path = await pickSavePath(
        `nexterm-audit.${format}`,
        format === "csv" ? t("audit.exportCsv") : t("audit.exportJson"),
      );
      const text = await api.exportActivity(filter, format, path);
      if (path) {
        toast.success(t("audit.exported", { count: rows.length, name: baseName(path) }));
      } else {
        // No filesystem plugin in the webview / preview: fall back to the clipboard.
        await writeClipboard(text);
        toast.success(t("audit.copied", { count: rows.length }));
      }
    } catch (e) {
      toast.error(t("audit.exportFailed"), { description: errorMessage(e) });
    }
  };

  const clear = async () => {
    if (
      !(await confirmDialog({
        title: t("audit.clearConfirmTitle"),
        message: t("audit.clearConfirmMsg"),
        confirmLabel: t("audit.clear"),
        danger: true,
      }))
    )
      return;
    const n = await api.clearActivity();
    qc.invalidateQueries({ queryKey: ["activity"] });
    qc.invalidateQueries({ queryKey: ["history"] });
    toast.success(t("audit.removed", { count: n }));
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-start gap-3 border-b border-border px-6 pt-4 pb-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-[1.25rem] font-semibold text-fg">{t("audit.title")}</h1>
          <p className="max-w-3xl text-fg-2">{t("audit.subtitle")}</p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button variant="secondary" onClick={() => doExport("csv")} disabled={!rows.length}>
            <Download /> {t("audit.exportCsv")}
          </Button>
          <Button variant="secondary" onClick={() => doExport("json")} disabled={!rows.length}>
            <FileJson /> {t("audit.exportJson")}
          </Button>
          <Button variant="secondary" onClick={clear}>
            <Trash2 /> {t("audit.clear")}
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 px-6 py-3">
        <Input
          aria-label={t("audit.searchAria")}
          placeholder={t("audit.searchPlaceholder")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="max-w-xs"
        />
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t("audit.categories")}>
          {ACTIVITY_CATEGORIES.map((c) => {
            const on = cats.has(c);
            return (
              <button
                key={c}
                type="button"
                aria-pressed={on}
                onClick={() => toggleCat(c)}
                className={cn(
                  "rounded-full border px-2.5 py-1 text-[0.8rem] transition-colors",
                  on
                    ? "border-accent bg-accent/15 text-accent"
                    : "border-border text-fg-2 hover:bg-hover hover:text-fg",
                )}
              >
                {t(CATEGORY_LABEL[c])}
              </button>
            );
          })}
        </div>
        <Input
          aria-label={t("audit.fromDate")}
          type="date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          className="w-40"
        />
        <Input
          aria-label={t("audit.toDate")}
          type="date"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          className="w-40"
        />
        {filtered && (
          <Button variant="ghost" size="sm" onClick={resetFilters}>
            <X /> {t("audit.resetFilters")}
          </Button>
        )}
        <span className="ml-auto text-[0.82rem] text-muted tabular-nums">
          {t("audit.count", { count: rows.length })}
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-6 pb-6">
        {activity.isError ? (
          <EmptyState icon={<ClipboardList />} title={t("audit.emptyTitle")}>
            {errorMessage(activity.error)}
          </EmptyState>
        ) : rows.length === 0 ? (
          <EmptyState icon={<ClipboardList />} title={t("audit.emptyTitle")}>
            {filtered ? t("audit.emptyFiltered") : t("audit.emptyDefault")}
          </EmptyState>
        ) : (
          <table className="w-full border-collapse text-left">
            <thead className="sticky top-0 bg-bg text-[0.8rem] text-muted uppercase">
              <tr>
                {[
                  t("audit.colTime"),
                  t("audit.colCategory"),
                  t("audit.colEvent"),
                  t("audit.colDetails"),
                  t("audit.colStatus"),
                ].map((h) => (
                  <th key={h} className="py-2 pr-4 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody data-selectable data-testid="audit-rows">
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-border/60 hover:bg-hover" data-testid="audit-row">
                  <td className="py-1.5 pr-4 whitespace-nowrap text-fg-2 tabular-nums">
                    {formatDateTime(r.createdAt)}
                  </td>
                  <td className="py-1.5 pr-4">
                    <Badge tone="info">{t(CATEGORY_LABEL[r.category])}</Badge>
                  </td>
                  <td className="py-1.5 pr-4 text-fg">{r.title}</td>
                  <td className="py-1.5 pr-4 font-mono text-[0.82rem] text-fg-2">{r.detail}</td>
                  <td className="py-1.5">
                    <Badge tone={toneOf(r.status)}>{r.status}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
