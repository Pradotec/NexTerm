import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, CircleSlash, Clock, Loader2, Play, Rows3, Search, Server, SquareTerminal, XCircle, Columns2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { useSessions } from "@/hooks/useData";
import { ENVIRONMENTS } from "@/lib/sessions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge, Switch } from "@/components/ui/misc";
import { Card } from "@/components/ui/page";
import { confirmDialog } from "@/components/ui/prompt";
import { writeClipboard } from "@/lib/clipboard";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n";
import { hasConditions, previewLines, useTerminalTargets } from "./targets";
import type { ExecEvent, ExecStatus, MacroStep } from "@/types";

export type RunMode = "servers" | "terminals";

interface Row {
  sessionId: string;
  name: string;
  host: string;
  status: ExecStatus;
  step: number;
  exitCode: number | null;
  output: string;
  message: string | null;
  durationMs: number;
}

const STATUS_ICON: Record<ExecStatus, React.ReactNode> = {
  pending: <Clock className="size-4 text-muted" />,
  connecting: <Loader2 className="size-4 animate-spin text-warning" />,
  running: <Loader2 className="size-4 animate-spin text-accent" />,
  ok: <CheckCircle2 className="size-4 text-success" />,
  failed: <XCircle className="size-4 text-error" />,
  skipped: <CircleSlash className="size-4 text-warning" />,
};

function envColor(env: string | null | undefined) {
  return ENVIRONMENTS.find((e) => e.value === env)?.color;
}

/**
 * Target picker + runner shared by Multi-Execution and Macros.
 * Nothing runs until the user presses Run, sees the preview and confirms
 * dangerous commands or production targets.
 */
export function ExecRunner({
  steps,
  label,
  source,
  onRan,
}: {
  steps: MacroStep[];
  label: string;
  source: "multi_exec" | "macro";
  onRan?: (targets: number, mode: RunMode) => void;
}) {
  const t = useT();
  const sessions = useSessions();
  const terminals = useTerminalTargets();
  const [mode, setMode] = useState<RunMode>("servers");
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectedPanes, setSelectedPanes] = useState<Set<string>>(new Set());
  const [timeout, setTimeoutSecs] = useState(60);
  const [stopOnError, setStopOnError] = useState(true);
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [running, setRunning] = useState(false);
  const [view, setView] = useState<"split" | "combined">("split");

  const sshSessions = useMemo(
    () =>
      (sessions.data ?? [])
        .filter((s) => s.protocol === "ssh")
        .filter((s) => !filter || `${s.name} ${s.host} ${s.tags.join(" ")}`.toLowerCase().includes(filter.toLowerCase())),
    [sessions.data, filter],
  );
  const commands = steps.filter((s) => s.kind === "command");
  const targetCount = mode === "servers" ? selected.size : selectedPanes.size;

  const toggle = (set: Set<string>, id: string) => {
    const n = new Set(set);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  };

  const confirmRun = async (production: string[]) => {
    const reason = await api.checkDangerous(commands.map((c) => c.value)).catch(() => null);
    const preview = previewLines(steps).join("\n");
    if (reason || production.length) {
      const ok = await confirmDialog({
        title: reason ? t("exec.destructiveTitle") : t("exec.productionTitle"),
        message: [
          reason ? `⚠ ${reason}` : null,
          production.length ? t("exec.productionLabel", { names: production.join(", ") }) : null,
          t("exec.targetsLabel", { count: targetCount }),
          "",
          preview,
        ]
          .filter((l) => l !== null)
          .join("\n"),
        confirmLabel: t("exec.runAnyway"),
        danger: true,
      });
      return ok ? { confirmed: true } : null;
    }
    const ok = await confirmDialog({
      title: t("exec.runConfirmTitle", { count: targetCount }),
      message: preview,
      confirmLabel: t("exec.run"),
    });
    return ok ? { confirmed: false } : null;
  };

  const runServers = async () => {
    const chosen = (sessions.data ?? []).filter((s) => selected.has(s.id));
    const decision = await confirmRun(chosen.filter((s) => s.environment === "production").map((s) => s.name));
    if (!decision) return;
    setRows(
      Object.fromEntries(
        chosen.map((s) => [s.id, { sessionId: s.id, name: s.name, host: s.host, status: "pending", step: 0, exitCode: null, output: "", message: null, durationMs: 0 } as Row]),
      ),
    );
    setRunning(true);
    try {
      await api.multiExecRun(
        { sessionIds: chosen.map((s) => s.id), steps, timeoutSecs: timeout, stopOnError, confirmDangerous: decision.confirmed, source, label },
        (e: ExecEvent) => {
          setRows((r) => {
            const prev = r[e.sessionId];
            const output = e.output ? (prev?.output ? `${prev.output}${prev.output.endsWith("\n") ? "" : "\n"}${e.output}` : e.output) : (prev?.output ?? "");
            return { ...r, [e.sessionId]: { sessionId: e.sessionId, name: e.sessionName, host: e.host, status: e.status, step: e.step, exitCode: e.exitCode, output, message: e.message, durationMs: e.durationMs } };
          });
        },
      );
      onRan?.(chosen.length, "servers");
    } catch (e) {
      toast.error(toAppError(e).message);
    } finally {
      setRunning(false);
    }
  };

  const runTerminals = async () => {
    const chosen = terminals.filter((t) => selectedPanes.has(t.paneId));
    const decision = await confirmRun(chosen.filter((t) => t.environment === "production").map((t) => t.label));
    if (!decision) return;
    const live = chosen.filter((t) => t.connected && t.terminalId);
    const offline = chosen.filter((t) => !(t.connected && t.terminalId));
    setRunning(true);
    const skipped = new Set<string>(offline.map((t) => t.paneId));
    try {
      for (const step of steps) {
        if (step.kind === "delay") {
          await new Promise((r) => setTimeout(r, Math.min(Number(step.value) || 0, 600_000)));
          continue;
        }
        const ids = live.filter((t) => !skipped.has(t.paneId)).map((t) => t.terminalId!);
        if (!ids.length) break;
        const missed = await api.terminalsBroadcast(ids, `${step.value}\r`, decision.confirmed, source);
        live.filter((t) => missed.includes(t.terminalId!)).forEach((t) => skipped.add(t.paneId));
      }
      const sent = chosen.length - skipped.size;
      if (skipped.size) {
        toast.warning(t("exec.sentTo", { count: sent }) + t("exec.skippedSuffix", { count: skipped.size }), {
          description: chosen.filter((p) => skipped.has(p.paneId)).map((p) => p.label).join(", "),
        });
      } else toast.success(t("exec.sentTo", { count: sent }));
      onRan?.(sent, "terminals");
    } catch (e) {
      toast.error(toAppError(e).message);
    } finally {
      setRunning(false);
    }
  };

  const results = Object.values(rows);
  const summary = {
    ok: results.filter((r) => r.status === "ok").length,
    failed: results.filter((r) => r.status === "failed").length,
    skipped: results.filter((r) => r.status === "skipped").length,
  };

  return (
    <div className="grid h-full min-h-0 grid-cols-[300px_1fr] gap-4">
      <Card className="flex min-h-0 flex-col">
        <div className="flex gap-1 border-b border-border p-2">
          <Button size="sm" variant={mode === "servers" ? "secondary" : "ghost"} className="flex-1" onClick={() => setMode("servers")}>
            <Server /> {t("exec.servers")}
          </Button>
          <Button size="sm" variant={mode === "terminals" ? "secondary" : "ghost"} className="flex-1" onClick={() => setMode("terminals")}>
            <SquareTerminal /> {t("exec.openTerminals")}
          </Button>
        </div>
        {mode === "servers" ? (
          <>
            <div className="relative border-b border-border p-2">
              <Search className="absolute top-1/2 left-4 size-3.5 -translate-y-1/2 text-muted" />
              <Input className="pl-7" placeholder={t("exec.filterServers")} value={filter} onChange={(e) => setFilter(e.target.value)} />
            </div>
            <div className="flex items-center justify-between px-3 py-1.5 text-[0.78rem] text-muted">
              <span>{t("exec.selected", { count: selected.size })}</span>
              <button className="hover:text-fg" onClick={() => setSelected(selected.size ? new Set() : new Set(sshSessions.map((s) => s.id)))}>
                {selected.size ? t("exec.clear") : t("exec.selectAll")}
              </button>
            </div>
            <ul className="min-h-0 flex-1 overflow-y-auto pb-2">
              {sshSessions.map((s) => (
                <li key={s.id}>
                  <label className="flex cursor-pointer items-center gap-2 px-3 py-1.5 hover:bg-hover">
                    <input type="checkbox" className="accent-[var(--color-accent)]" checked={selected.has(s.id)} onChange={() => setSelected(toggle(selected, s.id))} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-fg">{s.name}</span>
                      <span className="block truncate font-mono text-[0.75rem] text-muted">{s.host}</span>
                    </span>
                    {s.environment !== "other" && <Badge color={envColor(s.environment)}>{({ production: "PROD", staging: "STAG", development: "DEV", test: "TEST", local: "LOCAL" } as Record<string, string>)[s.environment] ?? s.environment}</Badge>}
                  </label>
                </li>
              ))}
              {sshSessions.length === 0 && <li className="px-3 py-4 text-center text-fg-2">{t("exec.noSshSessions")}</li>}
            </ul>
          </>
        ) : (
          <ul className="min-h-0 flex-1 overflow-y-auto py-2">
            {terminals.map((term) => (
              <li key={term.paneId}>
                <label className={cn("flex cursor-pointer items-center gap-2 px-3 py-1.5 hover:bg-hover", !term.connected && "opacity-60")}>
                  <input type="checkbox" className="accent-[var(--color-accent)]" checked={selectedPanes.has(term.paneId)} onChange={() => setSelectedPanes(toggle(selectedPanes, term.paneId))} />
                  <span className="min-w-0 flex-1 truncate text-fg">{term.label}</span>
                  <span className={cn("text-[0.75rem]", term.connected ? "text-success" : "text-warning")}>
                    {term.connected ? t("exec.connected") : t("exec.offline")}
                  </span>
                </label>
              </li>
            ))}
            {terminals.length === 0 && <li className="px-3 py-4 text-center text-fg-2">{t("exec.noTerminalOpen")}</li>}
          </ul>
        )}
        <div className="space-y-2 border-t border-border p-3">
          {mode === "servers" && (
            <>
              <label className="flex items-center justify-between text-fg-2">
                {t("exec.timeoutPerStep")}
                <Input type="number" min={1} max={3600} className="w-20" value={timeout} onChange={(e) => setTimeoutSecs(Math.max(1, Number(e.target.value) || 60))} />
              </label>
              <label className="flex items-center justify-between text-fg-2">
                {t("exec.stopOnFirstFail")}
                <Switch checked={stopOnError} onCheckedChange={setStopOnError} aria-label={t("exec.stopOnErrorAria")} />
              </label>
            </>
          )}
          {mode === "terminals" && hasConditions(steps) && (
            <p role="alert" className="text-[0.82rem] text-warning">
              {t("exec.conditionalMessage")}
            </p>
          )}
          <Button
            className="w-full"
            disabled={running || !targetCount || !commands.length || (mode === "terminals" && hasConditions(steps))}
            onClick={mode === "servers" ? runServers : runTerminals}
          >
            {running ? <Loader2 className="animate-spin" /> : <Play />}{" "}
            {mode === "servers" ? t("exec.runOnServers", { count: targetCount }) : t("exec.runOnTerminals", { count: targetCount })}
          </Button>
        </div>
      </Card>

      <Card className="flex min-h-0 flex-col">
        <div className="flex items-center gap-3 border-b border-border px-4 py-2">
          <span className="font-semibold text-fg">{t("exec.results")}</span>
          {results.length > 0 && (
            <span className="text-[0.82rem] text-fg-2">
              <span className="text-success">{t("exec.okCount", { count: summary.ok })}</span> ·{" "}
              <span className="text-error">{t("exec.failedCount", { count: summary.failed })}</span> ·{" "}
              <span className="text-warning">{t("exec.skippedCount", { count: summary.skipped })}</span>
            </span>
          )}
          <div className="ml-auto flex gap-1">
            <Button size="icon" variant={view === "split" ? "secondary" : "ghost"} aria-label={t("exec.perServerOutput")} onClick={() => setView("split")}>
              <Columns2 />
            </Button>
            <Button size="icon" variant={view === "combined" ? "secondary" : "ghost"} aria-label={t("exec.combinedOutput")} onClick={() => setView("combined")}>
              <Rows3 />
            </Button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {results.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-fg-2">
              <AlertTriangle className="size-6 text-muted" />
              <div>{t("exec.emptyLine1")}</div>
              <div className="max-w-md text-[0.82rem] text-muted">{t("exec.emptyLine2")}</div>
            </div>
          ) : view === "combined" ? (
            <pre className="font-mono text-[0.8rem] whitespace-pre-wrap text-fg-2" data-testid="combined-output">
              {results
                .map((r) => r.output.split("\n").filter(Boolean).map((l) => `[${r.name}] ${l}`).join("\n") || `[${r.name}] (${r.status}${r.message ? `: ${r.message}` : ""})`)
                .join("\n")}
            </pre>
          ) : (
            <div className="grid gap-3 xl:grid-cols-2">
              {results.map((r) => (
                <div key={r.sessionId} className="flex min-h-[140px] flex-col rounded-md border border-border bg-bg" data-testid="exec-result">
                  <div className="flex items-center gap-2 border-b border-border px-3 py-1.5">
                    {STATUS_ICON[r.status]}
                    <span className="font-medium text-fg">{r.name}</span>
                    <span className="truncate font-mono text-[0.75rem] text-muted">{r.host}</span>
                    <span className="ml-auto text-[0.75rem] whitespace-nowrap text-muted">
                      {r.exitCode !== null && `exit ${r.exitCode} · `}
                      {r.durationMs ? `${(r.durationMs / 1000).toFixed(1)} s` : r.status}
                    </span>
                  </div>
                  {r.message && (
                    <div className={cn("truncate px-3 pt-1.5 text-[0.8rem]", r.status === "failed" ? "text-error" : r.status === "skipped" ? "text-warning" : "font-mono text-muted")}>
                      {r.status === "running" ? `$ ${r.message}` : r.message}
                    </div>
                  )}
                  <pre
                    className="max-h-64 flex-1 cursor-text overflow-auto px-3 py-2 font-mono text-[0.78rem] whitespace-pre-wrap text-fg-2"
                    onDoubleClick={() => writeClipboard(r.output).then(() => toast.success(t("exec.outputCopied")))}
                  >
                    {r.output || " "}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
