import { useMemo, useState } from "react";
import { Activity, Cpu, HardDrive, Play, Server, Square, Timer } from "lucide-react";
import { useSessions } from "@/hooks/useData";
import { useMonitors } from "@/stores/monitors";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/misc";
import { Card, StatusDot } from "@/components/ui/page";
import { formatBytes } from "@/features/sftp/fs";
import { TimeChart } from "./TimeChart";
import type { Tab } from "@/stores/workspace";
import type { MonitorSample } from "@/types";

export function formatUptime(secs: number) {
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

export const memPercent = (s: MonitorSample) => (s.memTotalKb ? ((s.memTotalKb - s.memAvailableKb) / s.memTotalKb) * 100 : null);
const rate = (v: number) => `${formatBytes(v)}/s`;

function Tile({ icon, label, value, sub }: { icon: React.ReactNode; label: string; value: string; sub?: string }) {
  return (
    <Card className="flex items-center gap-3 px-4 py-3">
      <div className="text-fg-2 [&_svg]:size-5">{icon}</div>
      <div className="min-w-0">
        <div className="text-[0.75rem] tracking-wide text-muted uppercase">{label}</div>
        <div className="truncate text-[1.1rem] font-semibold text-fg tabular-nums">{value}</div>
        {sub && <div className="truncate text-[0.78rem] text-fg-2">{sub}</div>}
      </div>
    </Card>
  );
}

export function MonitorView({ tab }: { tab: Tab }) {
  const sessions = useSessions();
  const session = sessions.data?.find((s) => s.id === tab.sessionId);
  const m = useMonitors((s) => (tab.sessionId ? s.monitors[tab.sessionId] : undefined));
  const start = useMonitors((s) => s.start);
  const stop = useMonitors((s) => s.stop);
  const [interval, setIntervalSecs] = useState(15);

  const samples = m?.samples ?? [];
  const last = samples[samples.length - 1];
  const times = samples.map((s) => s.at);
  const net = useMemo(
    () => ({
      rx: samples.map((s) => (s.net.some((n) => n.rxRate !== null) ? s.net.reduce((a, n) => a + (n.rxRate ?? 0), 0) : null)),
      tx: samples.map((s) => (s.net.some((n) => n.txRate !== null) ? s.net.reduce((a, n) => a + (n.txRate ?? 0), 0) : null)),
    }),
    [samples],
  );

  if (!session) return <EmptyState title="Session not found" />;
  const running = m?.status === "running" || m?.status === "starting";

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b border-border bg-sidebar px-4 py-2">
        <StatusDot state={m?.status === "running" ? "ok" : m?.status === "starting" ? "busy" : m?.status === "error" ? "error" : "idle"} />
        <span className="font-medium text-fg">{session.name}</span>
        <span className="text-[0.82rem] text-muted">
          {session.host}
          {last && ` · ${last.distro || "Linux"} · kernel ${last.kernel}`}
        </span>
        {m?.error && <span className="truncate text-[0.82rem] text-error">{m.error}</span>}
        <div className="ml-auto flex items-center gap-2">
          <label className="flex items-center gap-2 text-[0.82rem] text-fg-2">
            Every
            <Select aria-label="Refresh interval" className="w-24" value={running ? m!.intervalSecs : interval} disabled={running} onChange={(e) => setIntervalSecs(Number(e.target.value))}>
              {[5, 10, 15, 30, 60, 300].map((s) => (
                <option key={s} value={s}>
                  {s < 60 ? `${s} s` : `${s / 60} min`}
                </option>
              ))}
            </Select>
          </label>
          {running ? (
            <Button size="sm" variant="secondary" onClick={() => stop(session.id)}>
              <Square /> Stop
            </Button>
          ) : (
            <Button size="sm" onClick={() => start(session.id, session.name, interval)}>
              <Play /> Start monitoring
            </Button>
          )}
        </div>
      </div>

      {samples.length === 0 ? (
        <EmptyState
          icon={<Activity />}
          title={m?.status === "starting" ? "Collecting the first sample…" : "Monitoring is off"}
          action={!running ? <Button onClick={() => start(session.id, session.name, interval)}>Start monitoring</Button> : undefined}
        >
          NexTerm runs one fixed, read-only command per interval over SSH (/proc on Linux, sysctl and vm_stat on macOS and FreeBSD, PowerShell CIM queries on Windows OpenSSH servers). Nothing is installed on the server and nothing runs until you start it.
        </EmptyState>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
            <Tile icon={<Cpu />} label="CPU" value={last.cpuPercent === null ? "—" : `${last.cpuPercent.toFixed(1)} %`} sub={`${last.cpus} core${last.cpus === 1 ? "" : "s"} · load ${last.load.map((l) => l.toFixed(2)).join(" ")}`} />
            <Tile icon={<Server />} label="Memory" value={`${memPercent(last)?.toFixed(0) ?? "—"} %`} sub={`${formatBytes((last.memTotalKb - last.memAvailableKb) * 1024)} of ${formatBytes(last.memTotalKb * 1024)}${last.swapTotalKb ? ` · swap ${formatBytes((last.swapTotalKb - last.swapFreeKb) * 1024)}` : ""}`} />
            <Tile icon={<Timer />} label="Uptime" value={formatUptime(last.uptimeSecs)} sub={last.hostname} />
            <Tile icon={<HardDrive />} label="Root disk" value={(() => { const d = last.disks.find((x) => x.mount === "/") ?? last.disks[0]; return d ? `${Math.round((d.usedKb / d.totalKb) * 100)} %` : "—"; })()} sub={`${last.disks.length} filesystem${last.disks.length === 1 ? "" : "s"}`} />
          </div>
          <div className="grid gap-3 xl:grid-cols-3">
            <TimeChart title="CPU usage" times={times} max={100} format={(v) => `${v.toFixed(0)}%`} series={[{ label: "CPU", color: "var(--nx-chart-1)", values: samples.map((s) => s.cpuPercent) }]} />
            <TimeChart title="Memory used" times={times} max={100} format={(v) => `${v.toFixed(0)}%`} series={[{ label: "Memory", color: "var(--nx-chart-1)", values: samples.map(memPercent) }]} />
            <TimeChart
              title="Network throughput"
              times={times}
              format={rate}
              series={[
                { label: "In", color: "var(--nx-chart-1)", values: net.rx },
                { label: "Out", color: "var(--nx-chart-2)", values: net.tx },
              ]}
            />
          </div>
          <div className="mt-3 grid gap-3 xl:grid-cols-2">
            <Card className="p-3">
              <div className="mb-2 font-medium text-fg">Filesystems</div>
              <table className="w-full text-left text-[0.85rem]">
                <tbody>
                  {last.disks.map((d) => {
                    const pct = (d.usedKb / d.totalKb) * 100;
                    return (
                      <tr key={d.filesystem + d.mount} className="border-t border-border/60">
                        <td className="py-1.5 pr-3 font-mono text-fg">{d.mount}</td>
                        <td className="w-full py-1.5 pr-3">
                          <div className="h-1.5 overflow-hidden rounded-full bg-panel" title={`${pct.toFixed(1)} % used`}>
                            <div className={pct >= 90 ? "h-full rounded-full bg-error" : pct >= 75 ? "h-full rounded-full bg-warning" : "h-full rounded-full bg-[var(--nx-chart-1)]"} style={{ width: `${pct}%` }} />
                          </div>
                        </td>
                        <td className="py-1.5 pr-3 whitespace-nowrap text-fg-2 tabular-nums">{pct.toFixed(0)} %</td>
                        <td className="py-1.5 whitespace-nowrap text-muted tabular-nums">
                          {formatBytes(d.usedKb * 1024)} / {formatBytes(d.totalKb * 1024)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Card>
            <Card className="p-3">
              <div className="mb-2 font-medium text-fg">Top processes</div>
              <table className="w-full text-left text-[0.85rem]">
                <thead className="text-[0.75rem] text-muted uppercase">
                  <tr>
                    <th className="pb-1 font-medium">PID</th>
                    <th className="pb-1 font-medium">User</th>
                    <th className="pb-1 text-right font-medium">CPU</th>
                    <th className="pb-1 text-right font-medium">Mem</th>
                    <th className="pb-1 pl-3 font-medium">Command</th>
                  </tr>
                </thead>
                <tbody>
                  {last.processes.slice(0, 10).map((p) => (
                    <tr key={p.pid} className="border-t border-border/60">
                      <td className="py-1 text-fg-2 tabular-nums">{p.pid}</td>
                      <td className="py-1 text-fg-2">{p.user}</td>
                      <td className="py-1 text-right text-fg tabular-nums">{p.cpu.toFixed(1)}%</td>
                      <td className="py-1 text-right text-fg-2 tabular-nums">{p.mem.toFixed(1)}%</td>
                      <td className="max-w-[240px] truncate py-1 pl-3 font-mono text-fg">{p.command}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
