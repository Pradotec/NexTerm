import { useQuery } from "@tanstack/react-query";
import { Activity, AlertTriangle, Clock, Plug, Plus, Server, SquareTerminal, Star } from "lucide-react";
import logo from "@/assets/logo.svg";
import { api } from "@/lib/ipc";
import { qk, useSessions } from "@/hooks/useData";
import { useTerminals } from "@/stores/terminals";
import { useUi } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";
import { envMeta, protocolLabel, sessionAddress } from "@/lib/sessions";
import { cn, formatRelative } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/misc";
import { ProtocolIcon } from "@/features/sessions/SessionIcon";
import { connectSession, openLocalShell } from "@/features/sessions/connect";
import type { Environment, Protocol, Session } from "@/types";

function Card({ title, icon, children, className, action }: { title: string; icon?: React.ReactNode; children: React.ReactNode; className?: string; action?: React.ReactNode }) {
  return (
    <section className={cn("flex min-h-0 flex-col rounded-lg border border-border bg-sidebar", className)}>
      <header className="flex h-10 items-center gap-2 border-b border-border px-4 text-[0.9rem] font-semibold text-fg [&_svg]:size-4 [&_svg]:text-fg-2">
        {icon}
        <span className="flex-1">{title}</span>
        {action}
      </header>
      <div className="min-h-0 flex-1">{children}</div>
    </section>
  );
}

function Stat({ label, value, icon, tone }: { label: string; value: number | string; icon: React.ReactNode; tone?: string }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-border bg-sidebar px-4 py-3">
      <div className="flex size-9 items-center justify-center rounded-md bg-secondary [&_svg]:size-[18px]" style={{ color: tone }}>
        {icon}
      </div>
      <div>
        <div className="text-[1.35rem] leading-tight font-semibold text-fg tabular-nums">{value}</div>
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
      <ProtocolIcon protocol={s.protocol} className="size-4" color={s.color ?? env.color} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-fg">{s.name}</div>
        <div className="truncate font-mono text-[0.8rem] text-muted">{sessionAddress(s)}</div>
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

function Bars({ rows, colorOf, labelOf }: { rows: [string, number][]; colorOf: (k: string) => string; labelOf: (k: string) => string }) {
  const max = Math.max(1, ...rows.map((r) => r[1]));
  return (
    <div className="space-y-2 px-4 py-3">
      {rows.map(([k, n]) => (
        <div key={k} className="flex items-center gap-3">
          <span className="w-24 truncate text-[0.85rem] text-fg-2">{labelOf(k)}</span>
          <div className="h-2 flex-1 overflow-hidden rounded bg-secondary">
            <div className="h-full rounded" style={{ width: `${(n / max) * 100}%`, background: colorOf(k) }} />
          </div>
          <span className="w-6 text-right text-[0.85rem] text-fg tabular-nums">{n}</span>
        </div>
      ))}
    </div>
  );
}

export function Dashboard() {
  const sessions = useSessions();
  const stats = useQuery({ queryKey: qk.stats, queryFn: api.dashboardStats, refetchInterval: 30_000 });
  const recent = useQuery({ queryKey: qk.recent, queryFn: () => api.recentSessions(8) });
  const activity = useQuery({ queryKey: qk.history({ dash: true }), queryFn: () => api.listConnectionHistory({ limit: 8 }), refetchInterval: 30_000 });
  const panes = useTerminals((s) => s.panes);
  const openEditor = useUi((s) => s.openEditor);
  const openView = useWorkspace((s) => s.openView);
  const connectedNow = Object.values(panes).filter((p) => p.status === "connected").length;
  const favorites = (sessions.data ?? []).filter((s) => s.favorite);
  const total = sessions.data?.length ?? 0;

  if (sessions.isSuccess && total === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-6 p-8">
        <img src={logo} alt="" className="size-16" />
        <div className="text-center">
          <h1 className="text-[1.6rem] font-semibold text-fg">Welcome to NexTerm</h1>
          <p className="mt-1 text-fg-2">One workspace. Every server.</p>
        </div>
        <div className="flex gap-3">
          <Button size="lg" onClick={() => openEditor({ mode: "new" })}>
            <Plus /> Add your first server
          </Button>
          <Button size="lg" variant="secondary" onClick={() => openLocalShell()}>
            <SquareTerminal /> Open a local terminal
          </Button>
        </div>
        <p className="max-w-md text-center text-[0.85rem] text-muted">
          Sessions, folders and settings are stored locally on this computer. Passwords and passphrases are kept in your
          operating system's credential vault — never in NexTerm's database.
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
            <p className="text-fg-2">Overview of your infrastructure and activity.</p>
          </div>
          <Button variant="secondary" onClick={() => openLocalShell()}>
            <SquareTerminal /> Local terminal
          </Button>
          <Button onClick={() => openEditor({ mode: "new" })}>
            <Plus /> New session
          </Button>
        </div>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Stat label="Configured servers" value={stats.data?.totalSessions ?? "—"} icon={<Server />} tone="var(--nx-accent)" />
          <Stat label="Open connections" value={connectedNow} icon={<Plug />} tone="var(--nx-success)" />
          <Stat label="Favorites" value={stats.data?.favoriteSessions ?? "—"} icon={<Star />} tone="var(--nx-warning)" />
          <Stat label="Connections (24 h)" value={stats.data?.connections24h ?? "—"} icon={<Activity />} tone="var(--nx-accent)" />
          <Stat label="Failures (24 h)" value={stats.data?.failures24h ?? "—"} icon={<AlertTriangle />} tone={stats.data?.failures24h ? "var(--nx-error)" : "var(--nx-muted)"} />
        </div>

        <div className="grid gap-4 lg:grid-cols-3">
          <Card title="Favorites" icon={<Star />} className="lg:col-span-1">
            {favorites.length === 0 ? (
              <EmptyState title="No favorites yet">Star a session from its context menu to pin it here.</EmptyState>
            ) : (
              <div className="py-1">{favorites.slice(0, 8).map((s) => <SessionRow key={s.id} s={s} />)}</div>
            )}
          </Card>
          <Card title="Recently used" icon={<Clock />}>
            {(recent.data ?? []).length === 0 ? (
              <EmptyState title="Nothing yet">Sessions you open appear here.</EmptyState>
            ) : (
              <div className="py-1">
                {(recent.data ?? []).map((s) => (
                  <SessionRow key={s.id} s={s} meta={formatRelative(s.lastConnectedAt)} />
                ))}
              </div>
            )}
          </Card>
          <Card
            title="Recent activity"
            icon={<Activity />}
            action={
              <button className="text-[0.8rem] font-normal text-accent hover:underline" onClick={() => openView("history")}>
                View all
              </button>
            }
          >
            {(activity.data ?? []).length === 0 ? (
              <EmptyState title="No activity recorded">Connection attempts, successes and failures are logged here.</EmptyState>
            ) : (
              <ul className="py-1">
                {(activity.data ?? []).map((e) => (
                  <li key={e.id} className="flex items-center gap-3 px-4 py-1.5">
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
                        {e.sessionName} <span className="text-fg-2">— {e.event}</span>
                      </div>
                      {e.message && <div className="truncate text-[0.8rem] text-muted">{e.message}</div>}
                    </div>
                    <span className="shrink-0 text-[0.78rem] text-muted">{formatRelative(e.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Servers by environment">
            <Bars
              rows={stats.data?.byEnvironment ?? []}
              colorOf={(k) => envMeta(k as Environment).color}
              labelOf={(k) => envMeta(k as Environment).label}
            />
          </Card>
          <Card title="Servers by protocol">
            <Bars rows={stats.data?.byProtocol ?? []} colorOf={() => "var(--nx-accent)"} labelOf={(k) => protocolLabel(k as Protocol)} />
          </Card>
        </div>
        <p className="text-[0.8rem] text-muted">
          Active tunnels, transfers and server monitoring widgets appear here once those modules are enabled (see the roadmap).
        </p>
      </div>
    </div>
  );
}
