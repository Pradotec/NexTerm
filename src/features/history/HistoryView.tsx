import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownToLine, ArrowUpFromLine, Download, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { qk } from "@/hooks/useData";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/misc";
import { confirmDialog } from "@/components/ui/prompt";
import { cn, formatDateTime } from "@/lib/utils";
import { writeClipboard } from "@/lib/clipboard";
import { formatBytes } from "@/features/sftp/fs";
import { useSettings } from "@/stores/settings";

type HistoryTab = "connections" | "activity" | "commands" | "transfers";

const TABS: { id: HistoryTab; label: string }[] = [
  { id: "connections", label: "Connections" },
  { id: "activity", label: "Activity" },
  { id: "commands", label: "Commands" },
  { id: "transfers", label: "Transfers" },
];

const esc = (s: string | number | null | undefined) => `"${String(s ?? "").replace(/"/g, '""')}"`;
async function copyCsv(header: string[], rows: (string | number | null | undefined)[][]) {
  await writeClipboard([header.join(","), ...rows.map((r) => r.map(esc).join(","))].join("\n"));
  toast.success(`Copied ${rows.length} rows as CSV`);
}

function Pill({ tone, children }: { tone: "ok" | "error" | "warn" | "info"; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        "rounded px-1.5 py-0.5 text-[0.78rem] font-medium",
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

const toneOf = (s: string): "ok" | "error" | "warn" | "info" =>
  s === "connected" || s === "ok" || s === "completed" ? "ok" : s === "error" || s === "failed" ? "error" : s === "attempt" || s === "skipped" || s === "cancelled" ? "warn" : "info";

function useRange() {
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  return {
    search,
    setSearch,
    from,
    setFrom,
    to,
    setTo,
    iso: {
      from: from ? new Date(from).toISOString() : undefined,
      to: to ? new Date(`${to}T23:59:59`).toISOString() : undefined,
    },
  };
}

function inRange(iso: string, r: { from?: string; to?: string }) {
  return (!r.from || iso >= r.from) && (!r.to || iso <= r.to);
}

function Table({ head, children }: { head: string[]; children: React.ReactNode }) {
  return (
    <table className="w-full border-collapse text-left">
      <thead className="sticky top-0 bg-bg text-[0.8rem] text-muted uppercase">
        <tr>
          {head.map((h) => (
            <th key={h} className="py-2 pr-4 font-medium">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody data-selectable>{children}</tbody>
    </table>
  );
}

const td = "py-1.5 pr-4";

export function HistoryView() {
  const [tab, setTab] = useState<HistoryTab>("connections");
  const [event, setEvent] = useState("");
  const [category, setCategory] = useState("");
  const range = useRange();
  const qc = useQueryClient();
  const recordCommands = useSettings((s) => s.values["history.commandHistory"]);

  const connQuery = { search: range.search, event, ...range.iso, limit: 1000 };
  const connections = useQuery({ queryKey: qk.history(connQuery), queryFn: () => api.listConnectionHistory(connQuery), enabled: tab === "connections" });
  const actQuery = { category: category || undefined, search: range.search || undefined, ...range.iso, limit: 1000 };
  const activity = useQuery({ queryKey: ["history", "activity", actQuery], queryFn: () => api.listActivity(actQuery), enabled: tab === "activity" });
  const commands = useQuery({ queryKey: ["history", "commands"], queryFn: () => api.listCommandHistory(1000), enabled: tab === "commands" });
  const transfers = useQuery({ queryKey: ["history", "transfers"], queryFn: () => api.listTransferHistory(1000), enabled: tab === "transfers" });

  const q = range.search.toLowerCase();
  const cmdRows = (commands.data ?? []).filter((c) => inRange(c.createdAt, range.iso) && (!q || `${c.command} ${c.sessionName ?? ""}`.toLowerCase().includes(q)));
  const xferRows = (transfers.data ?? []).filter((t) => inRange(t.createdAt, range.iso) && (!q || `${t.source} ${t.destination}`.toLowerCase().includes(q)));
  const connRows = connections.data ?? [];
  const actRows = activity.data ?? [];
  const filtered = !!(range.search || range.from || range.to || event || category);

  const exportCsv = () => {
    if (tab === "connections") return copyCsv(["time", "session", "protocol", "host", "event", "message"], connRows.map((r) => [r.createdAt, r.sessionName, r.protocol, r.host, r.event, r.message]));
    if (tab === "activity") return copyCsv(["time", "category", "title", "detail", "status"], actRows.map((r) => [r.createdAt, r.category, r.title, r.detail, r.status]));
    if (tab === "commands") return copyCsv(["time", "session", "source", "command", "exit"], cmdRows.map((r) => [r.createdAt, r.sessionName, r.source, r.command, r.exitStatus]));
    return copyCsv(["time", "direction", "source", "destination", "bytes", "status", "message"], xferRows.map((r) => [r.createdAt, r.direction, r.source, r.destination, r.bytes, r.status, r.message]));
  };

  const clear = async () => {
    const label = TABS.find((t) => t.id === tab)!.label.toLowerCase();
    if (!(await confirmDialog({ title: `Clear ${label} history?`, message: "Entries are deleted permanently.", confirmLabel: "Clear", danger: true }))) return;
    const n =
      tab === "connections"
        ? await api.clearConnectionHistory()
        : tab === "activity"
          ? await api.clearActivity()
          : tab === "commands"
            ? await api.clearCommandHistory()
            : await api.clearTransferHistory();
    qc.invalidateQueries({ queryKey: ["history"] });
    qc.invalidateQueries({ queryKey: qk.stats });
    toast.success(`Removed ${n} entries`);
  };

  const count = tab === "connections" ? connRows.length : tab === "activity" ? actRows.length : tab === "commands" ? cmdRows.length : xferRows.length;

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-end gap-3 border-b border-border px-6 pt-4">
        <div className="flex-1">
          <h1 className="text-[1.25rem] font-semibold text-fg">History</h1>
          <p className="text-fg-2">Connections, tunnels, macros, transfers and explicitly executed commands. Terminal keystrokes and secrets are never recorded.</p>
          <div className="mt-3 flex gap-1" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={tab === t.id}
                className={cn("-mb-px border-b-2 px-3 py-2 text-fg-2 hover:text-fg", tab === t.id ? "border-accent text-fg" : "border-transparent")}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <div className="mb-3 flex gap-2">
          <Button variant="secondary" onClick={exportCsv} disabled={!count}>
            <Download /> Copy as CSV
          </Button>
          <Button variant="secondary" onClick={clear}>
            <Trash2 /> Clear
          </Button>
        </div>
      </div>
      <div className="flex gap-2 px-6 py-3">
        <Input aria-label="Search history" placeholder="Search" value={range.search} onChange={(e) => range.setSearch(e.target.value)} className="max-w-sm" />
        {tab === "connections" && (
          <Select aria-label="Event type" value={event} onChange={(e) => setEvent(e.target.value)} className="w-40">
            <option value="">All events</option>
            <option value="attempt">Attempts</option>
            <option value="connected">Connected</option>
            <option value="disconnected">Disconnected</option>
            <option value="error">Errors</option>
          </Select>
        )}
        {tab === "activity" && (
          <Select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)} className="w-40">
            <option value="">All categories</option>
            {["tunnel", "macro", "multi_exec", "network", "monitoring", "transfer", "system"].map((c) => (
              <option key={c} value={c}>
                {c.replace("_", "-")}
              </option>
            ))}
          </Select>
        )}
        <Input aria-label="From date" type="date" value={range.from} onChange={(e) => range.setFrom(e.target.value)} className="w-40" />
        <Input aria-label="To date" type="date" value={range.to} onChange={(e) => range.setTo(e.target.value)} className="w-40" />
        {tab === "commands" && !recordCommands && <span className="self-center text-[0.82rem] text-warning">Command history is disabled in Settings.</span>}
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-6 pb-6">
        {count === 0 ? (
          <EmptyState title="No history entries">{filtered ? "Nothing matches the filters." : "Entries appear here as you use NexTerm."}</EmptyState>
        ) : tab === "connections" ? (
          <Table head={["Time", "Session", "Host", "Event", "Details"]}>
            {connRows.map((r) => (
              <tr key={r.id} className="border-t border-border/60 hover:bg-hover">
                <td className={cn(td, "whitespace-nowrap text-fg-2 tabular-nums")}>{formatDateTime(r.createdAt)}</td>
                <td className={cn(td, "text-fg")}>{r.sessionName}</td>
                <td className={cn(td, "font-mono text-[0.85rem] text-fg-2")}>{r.host || r.protocol}</td>
                <td className={td}>
                  <Pill tone={toneOf(r.event)}>{r.event}</Pill>
                </td>
                <td className="py-1.5 text-fg-2">{r.message}</td>
              </tr>
            ))}
          </Table>
        ) : tab === "activity" ? (
          <Table head={["Time", "Category", "Event", "Details", "Status"]}>
            {actRows.map((r) => (
              <tr key={r.id} className="border-t border-border/60 hover:bg-hover">
                <td className={cn(td, "whitespace-nowrap text-fg-2 tabular-nums")}>{formatDateTime(r.createdAt)}</td>
                <td className={cn(td, "text-fg-2")}>{r.category.replace("_", "-")}</td>
                <td className={cn(td, "text-fg")}>{r.title}</td>
                <td className={cn(td, "font-mono text-[0.82rem] text-fg-2")}>{r.detail}</td>
                <td className="py-1.5">
                  <Pill tone={toneOf(r.status)}>{r.status}</Pill>
                </td>
              </tr>
            ))}
          </Table>
        ) : tab === "commands" ? (
          <Table head={["Time", "Session", "Source", "Command", "Exit"]}>
            {cmdRows.map((r) => (
              <tr key={r.id} className="border-t border-border/60 hover:bg-hover">
                <td className={cn(td, "whitespace-nowrap text-fg-2 tabular-nums")}>{formatDateTime(r.createdAt)}</td>
                <td className={cn(td, "text-fg")}>{r.sessionName ?? "—"}</td>
                <td className={cn(td, "text-fg-2")}>{r.source.replace("_", "-")}</td>
                <td className={cn(td, "font-mono text-[0.85rem] text-fg")}>{r.command}</td>
                <td className="py-1.5">{r.exitStatus === null ? <span className="text-muted">—</span> : <Pill tone={r.exitStatus === 0 ? "ok" : "error"}>{r.exitStatus}</Pill>}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <Table head={["Time", "", "Source", "Destination", "Size", "Status"]}>
            {xferRows.map((r) => (
              <tr key={r.id} className="border-t border-border/60 hover:bg-hover">
                <td className={cn(td, "whitespace-nowrap text-fg-2 tabular-nums")}>{formatDateTime(r.createdAt)}</td>
                <td className={td}>{r.direction === "upload" ? <ArrowUpFromLine className="size-4 text-accent" /> : <ArrowDownToLine className="size-4 text-success" />}</td>
                <td className={cn(td, "max-w-[280px] truncate font-mono text-[0.82rem] text-fg-2")} title={r.source}>
                  {r.source}
                </td>
                <td className={cn(td, "max-w-[280px] truncate font-mono text-[0.82rem] text-fg-2")} title={r.destination}>
                  {r.destination}
                </td>
                <td className={cn(td, "whitespace-nowrap text-fg-2 tabular-nums")}>{formatBytes(r.bytes)}</td>
                <td className="py-1.5" title={r.message ?? undefined}>
                  <Pill tone={toneOf(r.status)}>{r.status}</Pill>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </div>
    </div>
  );
}
