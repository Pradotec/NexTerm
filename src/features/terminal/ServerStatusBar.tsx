import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Clock, Cpu, HardDrive, MemoryStick, Server, User, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { cn } from "@/lib/utils";
import { useSettings } from "@/stores/settings";
import type { MonitorSample } from "@/types";

const HISTORY = 40;

/** Brand-ish colors for the distribution marker; unknown ones use the accent. */
const DISTRO_COLORS: Record<string, string> = {
  debian: "#D70A53",
  ubuntu: "#E95420",
  centos: "#9CCD2A",
  rhel: "#EE0000",
  rocky: "#10B981",
  almalinux: "#0F4266",
  fedora: "#51A2DA",
  alpine: "#0D597F",
  arch: "#1793D1",
  opensuse: "#73BA25",
  "opensuse-leap": "#73BA25",
  amzn: "#FF9900",
  raspbian: "#C51A4A",
};

export function formatBytes(kb: number): string {
  const gb = kb / 1024 / 1024;
  return gb >= 1 ? `${gb.toFixed(2)} GB` : `${(kb / 1024).toFixed(0)} MB`;
}

export function formatRate(bytesPerSec: number | null): string {
  if (bytesPerSec == null) return "—";
  if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / 1024 / 1024).toFixed(2)} MB/s`;
  if (bytesPerSec >= 1024) return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
  return `${Math.round(bytesPerSec)} B/s`;
}

export function formatUptime(secs: number): string {
  const days = Math.floor(secs / 86400);
  if (days >= 1) return `${days} day${days === 1 ? "" : "s"}`;
  const h = Math.floor(secs / 3600);
  return h >= 1 ? `${h} h` : `${Math.max(1, Math.floor(secs / 60))} min`;
}

const level = (pct: number) => (pct >= 90 ? "text-error" : pct >= 80 ? "text-warning" : "text-fg-2");

function sumRate(s: MonitorSample, key: "rxRate" | "txRate"): number | null {
  const rates = s.net.map((n) => n[key]).filter((r): r is number => r != null);
  return rates.length ? rates.reduce((a, b) => a + b, 0) : null;
}

/** Tiny CPU history line; 0–100 % mapped to the box height. */
function Sparkline({ values }: { values: number[] }) {
  const w = 56;
  const h = 14;
  if (values.length < 2) return <span className="inline-block h-[14px] w-[56px] rounded-sm bg-bg" />;
  const step = w / (HISTORY - 1);
  const offset = w - (values.length - 1) * step;
  const pts = values.map((v, i) => `${(offset + i * step).toFixed(1)},${(h - 1 - (Math.min(100, v) / 100) * (h - 2)).toFixed(1)}`);
  return (
    <svg width={w} height={h} className="rounded-sm bg-bg" aria-hidden>
      <polyline points={pts.join(" ")} fill="none" stroke="var(--nx-accent)" strokeWidth={1.5} strokeLinejoin="round" />
    </svg>
  );
}

function Item({ title, children, className }: { title?: string; children: React.ReactNode; className?: string }) {
  return (
    <div title={title} className={cn("flex shrink-0 items-center gap-1.5 border-r border-border px-2.5 [&_svg.lucide]:size-3.5", className)}>
      {children}
    </div>
  );
}

/**
 * MobaXterm-style bar under a connected SSH terminal: CPU, memory, network,
 * uptime, user and disks of the server, sampled over the terminal's own SSH
 * connection with one fixed read-only command per refresh.
 */
export function ServerStatusBar({ terminalId }: { terminalId: string }) {
  const interval = useSettings((s) => s.values["terminal.serverStatusIntervalSecs"]);
  const update = useSettings((s) => s.update);
  const [sample, setSample] = useState<MonitorSample | null>(null);
  const [cpu, setCpu] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let id: string | null = null;
    let cancelled = false;
    setSample(null);
    setCpu([]);
    setError(null);
    api
      .terminalMonitorStart(terminalId, interval, (e) => {
        if (cancelled) return;
        if (e.type === "sample") {
          setError(null);
          setSample(e.sample);
          const pct = e.sample.cpuPercent;
          if (pct != null) setCpu((c) => [...c, pct].slice(-HISTORY));
        } else if (e.type === "error") {
          setError(e.message);
        }
      })
      .then((mid) => {
        if (cancelled) void api.monitorStop(mid).catch(() => {});
        else id = mid;
      })
      .catch((e) => !cancelled && setError(String(e?.message ?? e)));
    return () => {
      cancelled = true;
      if (id) void api.monitorStop(id).catch(() => {});
    };
  }, [terminalId, interval]);

  const hide = () => {
    void update({ "terminal.serverStatusBar": false });
    toast("Server status bar hidden", { description: "Turn it back on in Settings → Terminal." });
  };

  const close = (
    <button
      type="button"
      aria-label="Hide server status bar"
      title="Hide server status bar"
      onClick={hide}
      className="ml-auto flex h-full items-center px-2 text-muted hover:text-fg [&_svg]:size-3.5"
    >
      <X />
    </button>
  );

  if (!sample) {
    return (
      <div role="status" aria-label="Server status" className="flex h-6 shrink-0 items-center border-t border-border bg-sidebar text-[0.78rem] text-muted">
        <span className="px-2.5">
          {error
            ? error.includes("repeated failures")
              ? "Server statistics unavailable (Linux servers only)"
              : `Server statistics unavailable: ${error}`
            : "Reading server statistics…"}
        </span>
        {close}
      </div>
    );
  }

  const memUsed = sample.memTotalKb - sample.memAvailableKb;
  const memPct = sample.memTotalKb ? (memUsed / sample.memTotalKb) * 100 : 0;
  const swapUsed = sample.swapTotalKb - sample.swapFreeKb;
  const tx = sumRate(sample, "txRate");
  const rx = sumRate(sample, "rxRate");
  const color = DISTRO_COLORS[sample.distroId] ?? "var(--nx-accent)";
  const disks = sample.disks.slice(0, 8);

  return (
    <div
      role="status"
      aria-label="Server status"
      className="flex h-6 shrink-0 items-stretch overflow-hidden border-t border-border bg-sidebar font-mono text-[0.78rem] whitespace-nowrap text-fg-2"
    >
      <Item title={[sample.distro, `kernel ${sample.kernel}`].filter(Boolean).join(" · ")}>
        <Server style={{ color }} />
        <span className="font-sans text-fg">{sample.hostname}</span>
      </Item>
      <Item
        title={`${sample.cpus} CPU${sample.cpus === 1 ? "" : "s"} · load ${sample.load.join(" ")}`}
        className={level(sample.cpuPercent ?? 0)}
      >
        <Cpu />
        <span className="w-9 text-right">{sample.cpuPercent == null ? "—" : `${Math.round(sample.cpuPercent)}%`}</span>
        <Sparkline values={cpu} />
      </Item>
      <Item
        title={`Memory ${memPct.toFixed(0)}% used${sample.swapTotalKb ? ` · swap ${formatBytes(swapUsed)} / ${formatBytes(sample.swapTotalKb)}` : ""}`}
        className={level(memPct)}
      >
        <MemoryStick />
        {formatBytes(memUsed)} / {formatBytes(sample.memTotalKb)}
      </Item>
      <Item title="Upload (all interfaces)">
        <ArrowUp className="text-success" />
        {formatRate(tx)}
      </Item>
      <Item title="Download (all interfaces)">
        <ArrowDown className="text-accent" />
        {formatRate(rx)}
      </Item>
      <Item title="Uptime">
        <Clock />
        {formatUptime(sample.uptimeSecs)}
      </Item>
      {sample.user && (
        <Item title="Logged in as">
          <User />
          {sample.user}
        </Item>
      )}
      {disks.length > 0 && (
        <Item className="gap-3" title="Disk usage">
          <HardDrive className="shrink-0" />
          {disks.map((d) => {
            const pct = d.totalKb ? (d.usedKb / d.totalKb) * 100 : 0;
            return (
              <span
                key={d.mount}
                className={level(pct)}
                title={`${d.mount} (${d.filesystem}): ${formatBytes(d.usedKb)} / ${formatBytes(d.totalKb)}`}
              >
                {d.mount}: {Math.round(pct)}%
              </span>
            );
          })}
        </Item>
      )}
      {close}
    </div>
  );
}
