import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Cpu, HardDrive, MemoryStick, Monitor, Server, UserRound, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { cn } from "@/lib/utils";
import { useSettings } from "@/stores/settings";
import { t, useT } from "@/lib/i18n";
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
  macos: "#A2AAAD",
  freebsd: "#AB2B28",
  windows: "#0078D4",
};

const nf = (digits: number, locale?: string) =>
  new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });

export function formatBytes(kb: number, locale?: string): string {
  const gb = kb / 1024 / 1024;
  return gb >= 1 ? `${nf(2, locale).format(gb)} GB` : `${nf(0, locale).format(kb / 1024)} MB`;
}

export function formatRate(bytesPerSec: number | null, locale?: string): string {
  if (bytesPerSec == null) return "—";
  if (bytesPerSec >= 1024 * 1024) return `${nf(2, locale).format(bytesPerSec / 1024 / 1024)} MB/s`;
  return `${nf(2, locale).format(bytesPerSec / 1024)} KB/s`;
}

export function formatUptime(secs: number): string {
  const days = Math.floor(secs / 86400);
  if (days >= 1) return t("srvbar.days", { count: days });
  const h = Math.floor(secs / 3600);
  return h >= 1 ? t("srvbar.hours", { count: h }) : t("srvbar.minutes", { count: Math.max(1, Math.floor(secs / 60)) });
}

const level = (pct: number) => (pct >= 90 ? "text-error" : pct >= 80 ? "text-warning" : "text-fg");

function sumRate(s: MonitorSample, key: "rxRate" | "txRate"): number | null {
  const rates = s.net.map((n) => n[key]).filter((r): r is number => r != null);
  return rates.length ? rates.reduce((a, b) => a + b, 0) : null;
}

/** MobaXterm-style CPU history: black box, green filled area. */
function CpuGraph({ values }: { values: number[] }) {
  const w = 44;
  const h = 14;
  const step = w / (HISTORY - 1);
  const offset = w - (values.length - 1) * step;
  const y = (v: number) => (h - (Math.min(100, Math.max(0, v)) / 100) * h).toFixed(1);
  const line = values.map((v, i) => `${(offset + i * step).toFixed(1)},${y(v)}`);
  return (
    <svg width={w} height={h} className="block bg-black" aria-label={t("srvbar.cpuHistory")} role="img">
      {values.length >= 2 && (
        <>
          <polygon points={`${offset.toFixed(1)},${h} ${line.join(" ")} ${w},${h}`} fill="#2FB24C" fillOpacity={0.55} />
          <polyline points={line.join(" ")} fill="none" stroke="#5CF27A" strokeWidth={1} />
        </>
      )}
    </svg>
  );
}

/** One "cell" of the bar, like MobaXterm's bordered segments. */
function Cell({ title, children, className }: { title?: string; children: React.ReactNode; className?: string }) {
  return (
    <div
      title={title}
      className={cn(
        "flex h-[20px] shrink-0 items-center gap-1.5 rounded-[2px] border border-border bg-bg px-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] [&_svg.lucide]:size-[15px]",
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * MobaXterm-style bar under a connected SSH terminal: CPU, memory, network,
 * uptime, user and disks of the server, sampled over the terminal's own SSH
 * connection with one fixed read-only command per refresh.
 */
export function ServerStatusBar({ terminalId, accent }: { terminalId: string; accent?: string | null }) {
  const tr = useT();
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
    toast(tr("srvbar.hidden"), { description: tr("srvbar.hiddenDesc") });
  };

  const close = (
    <button
      type="button"
      aria-label={tr("srvbar.hide")}
      title={tr("srvbar.hide")}
      onClick={hide}
      className="ml-auto flex h-[20px] shrink-0 items-center px-1.5 text-muted hover:text-fg [&_svg]:size-3.5"
    >
      <X />
    </button>
  );

  const bar = "flex h-[26px] shrink-0 items-center gap-[3px] overflow-hidden border-t border-border bg-sidebar px-[3px] text-[12px] whitespace-nowrap text-fg";
  // Tint the bar with the session's environment / custom colour, matching the
  // accent strip on the terminal above it, so the bar reads as part of the
  // same connection.
  const barStyle = accent
    ? { borderLeft: `3px solid ${accent}`, background: `color-mix(in srgb, ${accent} 10%, var(--nx-sidebar))` }
    : undefined;

  if (!sample) {
    return (
      <div role="status" aria-label={tr("srvbar.status")} className={bar} style={barStyle}>
        <Cell className="text-muted">
          <Server />
          {error
            ? error.includes("repeated failures")
              ? tr("srvbar.unavailableGeneric")
              : tr("srvbar.unavailable", { error })
            : tr("srvbar.reading")}
        </Cell>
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
    <div role="status" aria-label={tr("srvbar.status")} className={bar}>
      <Cell title={[sample.distro, tr("srvbar.kernel", { version: sample.kernel })].filter(Boolean).join(" · ")}>
        <Server style={{ color }} strokeWidth={2.25} />
        <span>{sample.hostname}</span>
      </Cell>
      <Cell
        title={tr("srvbar.cpuTip", { cores: tr("srvbar.cores", { count: sample.cpus }), load: sample.load.join(" ") })}
        className={level(sample.cpuPercent ?? 0)}
      >
        <Cpu className="text-[#A6CE39]" strokeWidth={2.25} />
        <span className="min-w-[2.2em] text-right tabular-nums">
          {sample.cpuPercent == null ? "—" : `${Math.round(sample.cpuPercent)}%`}
        </span>
      </Cell>
      <Cell title={tr("srvbar.cpuHistoryTip")} className="px-[2px]">
        <CpuGraph values={cpu} />
      </Cell>
      <Cell
        title={
          tr("srvbar.memTip", { pct: memPct.toFixed(0) }) +
          (sample.swapTotalKb
            ? tr("srvbar.memSwap", { used: formatBytes(swapUsed), total: formatBytes(sample.swapTotalKb) })
            : "")
        }
        className={level(memPct)}
      >
        <MemoryStick className="text-[#36B879]" strokeWidth={2.25} />
        <span className="tabular-nums">
          {formatBytes(memUsed)} / {formatBytes(sample.memTotalKb)}
        </span>
      </Cell>
      <Cell title={tr("srvbar.uploadTip")}>
        <ArrowUp className="text-[#36B879]" strokeWidth={3} />
        <span className="tabular-nums">{formatRate(tx)}</span>
      </Cell>
      <Cell title={tr("srvbar.downloadTip")}>
        <ArrowDown className="text-[#4A8FF0]" strokeWidth={3} />
        <span className="tabular-nums">{formatRate(rx)}</span>
      </Cell>
      <Cell title={tr("srvbar.uptimeTip")}>
        <Monitor className="text-[#4CC2D1]" strokeWidth={2.25} />
        {formatUptime(sample.uptimeSecs)}
      </Cell>
      {sample.user && (
        <Cell title={tr("srvbar.loggedInAs")}>
          <UserRound className="text-[#E5AD4E]" strokeWidth={2.25} />
          {sample.user}
        </Cell>
      )}
      {disks.length > 0 && (
        <Cell title={tr("srvbar.diskUsage")} className="px-1.5">
          <HardDrive className="text-[#9BA7B5]" strokeWidth={2.25} />
        </Cell>
      )}
      {disks.map((d) => {
        const pct = d.totalKb ? (d.usedKb / d.totalKb) * 100 : 0;
        return (
          <Cell
            key={d.mount}
            className={level(pct)}
            title={`${d.mount} (${d.filesystem}): ${formatBytes(d.usedKb)} / ${formatBytes(d.totalKb)}`}
          >
            <span className="tabular-nums">
              {d.mount}: {Math.round(pct)}%
            </span>
          </Cell>
        );
      })}
      {close}
    </div>
  );
}
