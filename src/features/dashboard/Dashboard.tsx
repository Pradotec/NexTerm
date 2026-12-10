import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { DropdownMenu as DM } from "radix-ui";
import {
  Activity,
  AlertTriangle,
  ArrowDownUp,
  Check,
  Clock,
  Cpu,
  LayoutGrid,
  Plug,
  Plus,
  Server,
  SquareTerminal,
  Star,
  Waypoints,
} from "lucide-react";
import logo from "@/assets/logo.svg";
import { api } from "@/lib/ipc";
import { qk, useSessions } from "@/hooks/useData";
import { useTerminals } from "@/stores/terminals";
import { useUi } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";
import { useSettings } from "@/stores/settings";
import { useTunnelStatus } from "@/stores/tunnels";
import { useTransfers } from "@/stores/transfers";
import { useMonitors } from "@/stores/monitors";
import { useTunnels } from "@/hooks/useData";
import { formatBytes } from "@/features/sftp/fs";
import { memPercent, formatUptime } from "@/features/monitoring/MonitorView";
import { openMonitor } from "@/features/sessions/connect";
import { envMeta, protocolLabel, sessionAddress } from "@/lib/sessions";
import { cn, formatRelative } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/misc";
import { ProtocolIcon } from "@/features/sessions/SessionIcon";
import { connectSession, openLocalShell } from "@/features/sessions/connect";
import { StatusDot } from "@/components/ui/page";
import type { Environment, Protocol, Session } from "@/types";

function Card({
  title,
  icon,
  children,
  className,
  action,
}: {
  title: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  action?: React.ReactNode;
}) {
  return (
    <section
      className={cn(
        "flex min-h-0 flex-col rounded-lg border border-border bg-sidebar",
        className,
      )}
    >
      <header className="flex h-10 items-center gap-2 border-b border-border px-4 text-[0.9rem] font-semibold text-fg [&_svg]:size-4 [&_svg]:text-fg-2">
        {icon}
        <span className="flex-1">{title}</span>
        {action}
      </header>
      <div className="min-h-0 flex-1">{children}</div>
    </section>
  );
}

function Stat({
  label,
  value,
  icon,
  tone,
}: {
  label: string;
  value: number | string;
  icon: React.ReactNode;
  tone?: string;
}) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-border bg-sidebar px-4 py-3">
      <div
        className="flex size-9 items-center justify-center rounded-md bg-secondary [&_svg]:size-[18px]"
        style={{ color: tone }}
      >
        {icon}
      </div>
      <div>
        <div className="text-[1.35rem] leading-tight font-semibold text-fg tabular-nums">
          {value}
        </div>
        <div className="text-[0.82rem] text-fg-2">{label}</div>
      </div>
    </div>
  );
}

function SessionRow({ s, meta }: { s: Session; meta?: string }) {
  const env = envMeta(s.environment);
  return (
    <button
      onDoubleClick={() => connectSession(s)}
      onClick={(e) => e.detail === 1 && undefined}
      className="group flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-hover"
      title="Double-click to connect"
    >
      <ProtocolIcon
        protocol={s.protocol}
        className="size-4"
        color={s.color ?? env.color}
      />
      <div className="min-w-0 flex-1">
        <div className="truncate text-fg">{s.name}</div>
        <div className="truncate font-mono text-[0.8rem] text-muted">
          {sessionAddress(s)}
        </div>
      </div>
      {meta && <span className="text-[0.8rem] text-muted">{meta}</span>}
      <span
        role="button"
        tabIndex={0}
        aria-label={`Connect to ${s.name}`}
        onClick={(e) => {
          e.stopPropagation();
          connectSession(s);
        }}
        className="rounded p-1 text-fg-2 opacity-0 group-hover:opacity-100 hover:bg-hover hover:text-accent"
      >
        <Plug className="size-4" />
      </span>
    </button>
  );
}

function Bars({
  rows,
  colorOf,
  labelOf,
}: {
  rows: [string, number][];
  colorOf: (k: string) => string;
  labelOf: (k: string) => string;
}) {
  const max = Math.max(1, ...rows.map((r) => r[1]));
  return (
    <div className="space-y-2 px-4 py-3">
      {rows.map(([k, n]) => (
        <div key={k} className="flex items-center gap-3">
          <span className="w-24 truncate text-[0.85rem] text-fg-2">
            {labelOf(k)}
          </span>
          <div className="h-2 flex-1 overflow-hidden rounded bg-secondary">
            <div
              className="h-full rounded"
              style={{ width: `${(n / max) * 100}%`, background: colorOf(k) }}
            />
          </div>
          <span className="w-6 text-right text-[0.85rem] text-fg tabular-nums">
            {n}
          </span>
        </div>
      ))}
    </div>
  );
}

const WIDGETS = [
  ["favorites", "Favorites"],
  ["recent", "Recently used"],
  ["activity", "Recent activity"],
  ["monitoring", "Server monitoring"],
  ["tunnels", "Active tunnels"],
  ["transfers", "Transfers"],
  ["failures", "Connection failures"],
  ["environments", "Servers by environment"],
  ["protocols", "Servers by protocol"],
] as const;
type WidgetId = (typeof WIDGETS)[number][0];

function CustomizeMenu({
  hidden,
  onChange,
}: {
  hidden: string[];
  onChange: (h: string[]) => void;
}) {
  return (
    <DM.Root>
      <DM.Trigger asChild>
        <Button variant="ghost" aria-label="Customize dashboard">
          <LayoutGrid /> Customize
        </Button>
      </DM.Trigger>
      <DM.Portal>
        <DM.Content
          align="end"
          className="z-50 min-w-[220px] rounded-md border border-border bg-panel p-1 text-[0.92rem] text-fg shadow-xl"
        >
          <DM.Label className="px-2 py-1 text-[0.78rem] text-muted">
            Widgets
          </DM.Label>
          {WIDGETS.map(([id, label]) => (
            <DM.CheckboxItem
              key={id}
              checked={!hidden.includes(id)}
              onSelect={(e) => e.preventDefault()}
              onCheckedChange={(v) =>
                onChange(v ? hidden.filter((h) => h !== id) : [...hidden, id])
              }
              className="relative flex h-7 items-center gap-2 rounded pr-2 pl-7 outline-none select-none data-[highlighted]:bg-selected"
            >
              <DM.ItemIndicator className="absolute left-2">
                <Check className="size-3.5 text-accent" />
              </DM.ItemIndicator>
              {label}
            </DM.CheckboxItem>
          ))}
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}

function TunnelsWidget() {
  const tunnels = useTunnels();
  const statuses = useTunnelStatus((s) => s.statuses);
  const subscribe = useTunnelStatus((s) => s.subscribe);
  const openView = useWorkspace((s) => s.openView);
  useEffect(() => void subscribe(), [subscribe]);
  const rows = (tunnels.data ?? []).filter(
    (t) => statuses[t.id] && statuses[t.id].state !== "stopped",
  );
  return (
    <Card
      title="Active tunnels"
      icon={<Waypoints />}
      action={
        <LinkButton onClick={() => openView("tunnels")}>Manage</LinkButton>
      }
    >
      {rows.length === 0 ? (
        <EmptyState title="No tunnel running">
          Start a tunnel from the Tunnels page.
        </EmptyState>
      ) : (
        <ul className="py-1">
          {rows.map((t) => {
            const st = statuses[t.id];
            return (
              <li key={t.id} className="flex items-center gap-3 px-4 py-1.5">
                <StatusDot
                  state={
                    st.state === "running"
                      ? "ok"
                      : st.state === "error"
                        ? "error"
                        : "busy"
                  }
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-fg">{t.name}</div>
                  <div className="truncate font-mono text-[0.8rem] text-muted">
                    {t.kind === "dynamic"
                      ? `SOCKS ${t.bindAddress}:${st.boundPort ?? t.bindPort}`
                      : `${t.bindAddress}:${st.boundPort ?? t.bindPort} → ${t.targetHost}:${t.targetPort}`}
                  </div>
                  {st.error && (
                    <div className="truncate text-[0.8rem] text-error">
                      {st.error}
                    </div>
                  )}
                </div>
                {st.state === "running" && (
                  <span className="text-[0.8rem] text-fg-2 tabular-nums">
                    {st.activeConnections} conn.
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function TransfersWidget() {
  const items = useTransfers((s) => s.items);
  const order = useTransfers((s) => s.order);
  const subscribe = useTransfers((s) => s.subscribe);
  useEffect(() => void subscribe().catch(() => {}), [subscribe]);
  const list = order
    .map((id) => items[id])
    .filter(Boolean)
    .reverse()
    .slice(0, 6);
  return (
    <Card title="Transfers" icon={<ArrowDownUp />}>
      {list.length === 0 ? (
        <EmptyState title="No transfers">
          Uploads and downloads from the SFTP explorer show here.
        </EmptyState>
      ) : (
        <ul className="py-1">
          {list.map((t) => {
            const pct = t.totalBytes
              ? Math.min(100, (t.transferredBytes / t.totalBytes) * 100)
              : t.status === "completed"
                ? 100
                : 0;
            return (
              <li key={t.id} className="px-4 py-1.5">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-fg">
                    {t.name}
                  </span>
                  <span
                    className={cn(
                      "text-[0.78rem]",
                      t.status === "failed"
                        ? "text-error"
                        : t.status === "completed"
                          ? "text-success"
                          : "text-fg-2",
                    )}
                  >
                    {t.status === "running"
                      ? `${formatBytes(t.speed)}/s`
                      : t.status}
                  </span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded bg-secondary">
                  <div
                    className={cn(
                      "h-full rounded",
                      t.status === "failed" ? "bg-error" : "bg-accent",
                    )}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function MonitoringWidget({ sessions }: { sessions: Session[] }) {
  const monitors = useMonitors((s) => s.monitors);
  const list = Object.values(monitors).filter(
    (m) => m.status !== "stopped" || m.samples.length,
  );
  const byId = new Map(sessions.map((s) => [s.id, s]));
  return (
    <Card title="Server monitoring" icon={<Cpu />} className="lg:col-span-2">
      {list.length === 0 ? (
        <EmptyState title="Monitoring is off">
          Monitoring is disabled by default. Right-click an SSH session and
          choose "Monitor server" to start it.
        </EmptyState>
      ) : (
        <table className="w-full text-left text-[0.85rem]">
          <thead className="text-[0.78rem] text-muted">
            <tr>
              <th className="px-4 py-1.5 font-normal">Server</th>
              <th className="font-normal">CPU</th>
              <th className="font-normal">Memory</th>
              <th className="font-normal">Load</th>
              <th className="font-normal">Fullest disk</th>
              <th className="pr-4 font-normal">Uptime</th>
            </tr>
          </thead>
          <tbody>
            {list.map((m) => {
              const s = byId.get(m.sessionId);
              const last = m.samples[m.samples.length - 1];
              const disk = last?.disks.reduce<{
                mount: string;
                p: number;
              } | null>((best, d) => {
                const p = d.totalKb ? (d.usedKb / d.totalKb) * 100 : 0;
                return !best || p > best.p ? { mount: d.mount, p } : best;
              }, null);
              const pctCell = (v: number | null | undefined) => (
                <span
                  className={cn(
                    "tabular-nums",
                    v != null && v >= 90
                      ? "text-error"
                      : v != null && v >= 75
                        ? "text-warning"
                        : "text-fg",
                  )}
                >
                  {v == null ? "—" : `${v.toFixed(0)} %`}
                </span>
              );
              return (
                <tr
                  key={m.sessionId}
                  className="cursor-pointer border-t border-border/60 hover:bg-hover"
                  onClick={() => s && openMonitor(s)}
                >
                  <td className="px-4 py-1.5">
                    <span className="flex items-center gap-2">
                      <StatusDot
                        state={
                          m.status === "running"
                            ? "ok"
                            : m.status === "error"
                              ? "error"
                              : m.status === "starting"
                                ? "busy"
                                : "idle"
                        }
                      />
                      <span className="text-fg">
                        {s?.name ?? "Unknown session"}
                      </span>
                    </span>
                  </td>
                  <td>{pctCell(last?.cpuPercent)}</td>
                  <td>{pctCell(last ? memPercent(last) : null)}</td>
                  <td className="text-fg tabular-nums">
                    {last ? last.load[0].toFixed(2) : "—"}
                  </td>
                  <td>
                    {disk ? (
                      <>
                        {pctCell(disk.p)}{" "}
                        <span className="font-mono text-[0.78rem] text-muted">
                          {disk.mount}
                        </span>
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="pr-4 text-fg-2">
                    {last ? formatUptime(last.uptimeSecs) : (m.error ?? "—")}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Card>
  );
}

function FailuresWidget() {
  const failures = useQuery({
    queryKey: qk.history({ dash: "errors" }),
    queryFn: () => api.listConnectionHistory({ limit: 6, event: "error" }),
    refetchInterval: 30_000,
  });
  return (
    <Card title="Connection failures" icon={<AlertTriangle />}>
      {(failures.data ?? []).length === 0 ? (
        <EmptyState title="No failures recorded">
          Failed connection attempts are listed here with their error.
        </EmptyState>
      ) : (
        <ul className="py-1">
          {(failures.data ?? []).map((e) => (
            <li key={e.id} className="px-4 py-1.5">
              <div className="flex items-center gap-2">
                <span className="size-2 shrink-0 rounded-full bg-error" />
                <span className="min-w-0 flex-1 truncate text-fg">
                  {e.sessionName}
                </span>
                <span className="text-[0.78rem] text-muted">
                  {formatRelative(e.createdAt)}
                </span>
              </div>
              {e.message && (
                <div className="truncate pl-4 text-[0.8rem] text-fg-2">
                  {e.message}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function LinkButton({
  onClick,
  children,
}: {
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      className="text-[0.8rem] font-normal text-accent hover:underline"
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function Dashboard() {
  const sessions = useSessions();
  const stats = useQuery({
    queryKey: qk.stats,
    queryFn: api.dashboardStats,
    refetchInterval: 30_000,
  });
  const recent = useQuery({
    queryKey: qk.recent,
    queryFn: () => api.recentSessions(8),
  });
  const activity = useQuery({
    queryKey: qk.history({ dash: true }),
    queryFn: () => api.listConnectionHistory({ limit: 8 }),
    refetchInterval: 30_000,
  });
  const panes = useTerminals((s) => s.panes);
  const openEditor = useUi((s) => s.openEditor);
  const openView = useWorkspace((s) => s.openView);
  const connectedNow = Object.values(panes).filter(
    (p) => p.status === "connected",
  ).length;
  const favorites = (sessions.data ?? []).filter((s) => s.favorite);
  const total = sessions.data?.length ?? 0;
  const hidden = useSettings((s) => s.values["dashboard.hiddenWidgets"]) ?? [];
  const updateSettings = useSettings((s) => s.update);
  const show = (id: WidgetId) => !hidden.includes(id);

  if (sessions.isSuccess && total === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-6 p-8">
        <img src={logo} alt="" className="size-16" />
        <div className="text-center">
          <h1 className="text-[1.6rem] font-semibold text-fg">
            Welcome to NexTerm
          </h1>
          <p className="mt-1 text-fg-2">One workspace. Every server.</p>
        </div>
        <div className="flex gap-3">
          <Button size="lg" onClick={() => openEditor({ mode: "new" })}>
            <Plus /> Add your first server
          </Button>
          <Button
            size="lg"
            variant="secondary"
            onClick={() => openLocalShell()}
          >
            <SquareTerminal /> Open a local terminal
          </Button>
        </div>
        <p className="max-w-md text-center text-[0.85rem] text-muted">
          Sessions, folders and settings are stored locally on this computer.
          Passwords and passphrases are kept in your operating system's
          credential vault — never in NexTerm's database.
        </p>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[1400px] space-y-4 p-6">
        <div className="flex items-center gap-3">
          <div className="flex-1">
            <h1 className="text-[1.35rem] font-semibold text-fg">Dashboard</h1>
            <p className="text-fg-2">
              Overview of your infrastructure and activity.
            </p>
          </div>
          <CustomizeMenu
            hidden={hidden}
            onChange={(h) =>
              updateSettings({ "dashboard.hiddenWidgets": h }).catch(() => {})
            }
          />
          <Button variant="secondary" onClick={() => openLocalShell()}>
            <SquareTerminal /> Local terminal
          </Button>
          <Button onClick={() => openEditor({ mode: "new" })}>
            <Plus /> New session
          </Button>
        </div>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Stat
            label="Configured servers"
            value={stats.data?.totalSessions ?? "—"}
            icon={<Server />}
            tone="var(--nx-accent)"
          />
          <Stat
            label="Open connections"
            value={connectedNow}
            icon={<Plug />}
            tone="var(--nx-success)"
          />
          <Stat
            label="Favorites"
            value={stats.data?.favoriteSessions ?? "—"}
            icon={<Star />}
            tone="var(--nx-warning)"
          />
          <Stat
            label="Connections (24 h)"
            value={stats.data?.connections24h ?? "—"}
            icon={<Activity />}
            tone="var(--nx-accent)"
          />
          <Stat
            label="Failures (24 h)"
            value={stats.data?.failures24h ?? "—"}
            icon={<AlertTriangle />}
            tone={
              stats.data?.failures24h ? "var(--nx-error)" : "var(--nx-muted)"
            }
          />
        </div>

        <div className="grid gap-4 lg:grid-cols-3">
          {show("monitoring") && (
            <MonitoringWidget sessions={sessions.data ?? []} />
          )}
          {show("tunnels") && <TunnelsWidget />}
          {show("favorites") && (
            <Card title="Favorites" icon={<Star />} className="lg:col-span-1">
              {favorites.length === 0 ? (
                <EmptyState title="No favorites yet">
                  Star a session from its context menu to pin it here.
                </EmptyState>
              ) : (
                <div className="py-1">
                  {favorites.slice(0, 8).map((s) => (
                    <SessionRow key={s.id} s={s} />
                  ))}
                </div>
              )}
            </Card>
          )}
          {show("recent") && (
            <Card title="Recently used" icon={<Clock />}>
              {(recent.data ?? []).length === 0 ? (
                <EmptyState title="Nothing yet">
                  Sessions you open appear here.
                </EmptyState>
              ) : (
                <div className="py-1">
                  {(recent.data ?? []).map((s) => (
                    <SessionRow
                      key={s.id}
                      s={s}
                      meta={formatRelative(s.lastConnectedAt)}
                    />
                  ))}
                </div>
              )}
            </Card>
          )}
          {show("activity") && (
            <Card
              title="Recent activity"
              icon={<Activity />}
              action={
                <LinkButton onClick={() => openView("history")}>
                  View all
                </LinkButton>
              }
            >
              {(activity.data ?? []).length === 0 ? (
                <EmptyState title="No activity recorded">
                  Connection attempts, successes and failures are logged here.
                </EmptyState>
              ) : (
                <ul className="py-1">
                  {(activity.data ?? []).map((e) => (
                    <li
                      key={e.id}
                      className="flex items-center gap-3 px-4 py-1.5"
                    >
                      <span
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          e.event === "connected" && "bg-success",
                          e.event === "error" && "bg-error",
                          e.event === "disconnected" && "bg-muted",
                          e.event === "attempt" && "bg-warning",
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-fg">
                          {e.sessionName}{" "}
                          <span className="text-fg-2">— {e.event}</span>
                        </div>
                        {e.message && (
                          <div className="truncate text-[0.8rem] text-muted">
                            {e.message}
                          </div>
                        )}
                      </div>
                      <span className="shrink-0 text-[0.78rem] text-muted">
                        {formatRelative(e.createdAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
          {show("transfers") && <TransfersWidget />}
          {show("failures") && <FailuresWidget />}
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          {show("environments") && (
            <Card title="Servers by environment">
              <Bars
                rows={stats.data?.byEnvironment ?? []}
                colorOf={(k) => envMeta(k as Environment).color}
                labelOf={(k) => envMeta(k as Environment).label}
              />
            </Card>
          )}
          {show("protocols") && (
            <Card title="Servers by protocol">
              <Bars
                rows={stats.data?.byProtocol ?? []}
                colorOf={() => "var(--nx-accent)"}
                labelOf={(k) => protocolLabel(k as Protocol)}
              />
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
