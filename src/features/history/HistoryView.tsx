import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { qk } from "@/hooks/useData";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/misc";
import { cn, formatDateTime } from "@/lib/utils";
import { writeClipboard } from "@/lib/clipboard";

export function HistoryView() {
  const [search, setSearch] = useState("");
  const [event, setEvent] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const qc = useQueryClient();
  const query = {
    search,
    event,
    from: from ? new Date(from).toISOString() : undefined,
    to: to ? new Date(`${to}T23:59:59`).toISOString() : undefined,
    limit: 1000,
  };
  const history = useQuery({ queryKey: qk.history(query), queryFn: () => api.listConnectionHistory(query) });
  const rows = history.data ?? [];

  const exportCsv = async () => {
    const esc = (s: string | null) => `"${(s ?? "").replace(/"/g, '""')}"`;
    const csv = ["time,session,protocol,host,event,message", ...rows.map((r) => [r.createdAt, r.sessionName, r.protocol, r.host, r.event, r.message].map(esc).join(","))].join("\n");
    await writeClipboard(csv);
    toast.success(`Copied ${rows.length} rows as CSV`);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-end gap-3 border-b border-border px-6 py-4">
        <div className="flex-1">
          <h1 className="text-[1.25rem] font-semibold text-fg">Connection history</h1>
          <p className="text-fg-2">Attempts, successes, disconnections and errors. Terminal input is never recorded here.</p>
        </div>
        <Button variant="secondary" onClick={exportCsv} disabled={!rows.length}>
          <Download /> Copy as CSV
        </Button>
        <Button
          variant="secondary"
          onClick={async () => {
            if (!window.confirm("Clear the entire connection history?")) return;
            const n = await api.clearConnectionHistory();
            qc.invalidateQueries({ queryKey: ["history"] });
            qc.invalidateQueries({ queryKey: qk.stats });
            toast.success(`Removed ${n} entries`);
          }}
        >
          <Trash2 /> Clear
        </Button>
      </div>
      <div className="flex gap-2 px-6 py-3">
        <Input aria-label="Search history" placeholder="Search session, host or message" value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-sm" />
        <Select aria-label="Event type" value={event} onChange={(e) => setEvent(e.target.value)} className="w-40">
          <option value="">All events</option>
          <option value="attempt">Attempts</option>
          <option value="connected">Connected</option>
          <option value="disconnected">Disconnected</option>
          <option value="error">Errors</option>
        </Select>
        <Input aria-label="From date" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-40" />
        <Input aria-label="To date" type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-40" />
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-6 pb-6">
        {rows.length === 0 ? (
          <EmptyState title="No history entries">{search || event || from || to ? "Nothing matches the filters." : "Connect to a session to start recording activity."}</EmptyState>
        ) : (
          <table className="w-full border-collapse text-left">
            <thead className="sticky top-0 bg-bg text-[0.8rem] text-muted uppercase">
              <tr>
                <th className="py-2 pr-4 font-medium">Time</th>
                <th className="py-2 pr-4 font-medium">Session</th>
                <th className="py-2 pr-4 font-medium">Host</th>
                <th className="py-2 pr-4 font-medium">Event</th>
                <th className="py-2 font-medium">Details</th>
              </tr>
            </thead>
            <tbody data-selectable>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-border/60 hover:bg-hover">
                  <td className="py-1.5 pr-4 whitespace-nowrap text-fg-2 tabular-nums">{formatDateTime(r.createdAt)}</td>
                  <td className="py-1.5 pr-4 text-fg">{r.sessionName}</td>
                  <td className="py-1.5 pr-4 font-mono text-[0.85rem] text-fg-2">{r.host || r.protocol}</td>
                  <td className="py-1.5 pr-4">
                    <span
                      className={cn(
                        "rounded px-1.5 py-0.5 text-[0.78rem] font-medium",
                        r.event === "connected" && "bg-success/15 text-success",
                        r.event === "error" && "bg-error/15 text-error",
                        r.event === "attempt" && "bg-warning/15 text-warning",
                        r.event === "disconnected" && "bg-secondary text-fg-2",
                      )}
                    >
                      {r.event}
                    </span>
                  </td>
                  <td className="py-1.5 text-fg-2">{r.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
