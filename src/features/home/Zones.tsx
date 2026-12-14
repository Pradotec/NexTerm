import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Layers, Plus, Search, Star } from "lucide-react";
import type { Protocol, Session } from "@/types";
import { api } from "@/lib/ipc";
import { qk, useSessions } from "@/hooks/useData";
import { useUi } from "@/stores/ui";
import { ENVIRONMENTS, matchesQuery, protocolLabel, sessionAddress } from "@/lib/sessions";
import { protocolHue } from "@/lib/sessionIcons";
import { cn } from "@/lib/utils";
import { IconBadge, ProtocolIcon, SessionBadge } from "@/features/sessions/SessionIcon";
import { connectSession, openLocalShell } from "@/features/sessions/connect";
import { useConnectedSessionIds } from "./online";
import { useT, type MessageKey, type TFunction } from "@/lib/i18n";

function tint(hex: string, a: number) {
  return `color-mix(in srgb, ${hex} ${Math.round(a * 100)}%, transparent)`;
}

/** Quick-launch protocol tiles (matches the mockup's seven). */
const QUICK: Protocol[] = ["ssh", "local", "sftp", "ftp", "rdp", "vnc", "telnet"];

function Stat({ value, label, color }: { value: number | string; label: string; color?: string }) {
  return (
    <div className="flex-1 rounded-lg bg-black/25 px-2.5 py-2">
      <div className="text-[1.05rem] font-bold tabular-nums" style={{ color: color ?? "var(--nx-text)" }}>
        {value}
      </div>
      <div className="text-[0.6rem] font-medium tracking-wide text-muted uppercase">{label}</div>
    </div>
  );
}

function ZoneColumn({
  env,
  sessions,
  online,
  alerts,
  onAdd,
  t,
}: {
  env: (typeof ENVIRONMENTS)[number];
  sessions: Session[];
  online: Set<string>;
  alerts: number | null;
  onAdd: () => void;
  t: TFunction;
}) {
  const c = env.color;
  const envLabel = t(`env.${env.value}` as MessageKey);
  const onlineCount = sessions.filter((s) => online.has(s.id)).length;
  return (
    <div className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-border bg-secondary">
      <div className="relative overflow-hidden p-4" style={{ background: tint(c, 0.07) }}>
        <div
          className="pointer-events-none absolute inset-0 opacity-20"
          style={{ background: `radial-gradient(180px 90px at 0% 0%, ${c}, transparent)` }}
        />
        <div className="relative flex items-center gap-3">
          <IconBadge hue={c} style="duotone" size={38}>
            <Layers className="size-full" />
          </IconBadge>
          <div className="min-w-0">
            <div className="text-[0.95rem] font-bold text-fg">{envLabel}</div>
            <div className="text-[0.72rem] text-fg-2">
              {t("zones.hostsOnline", { hosts: t("zones.hostsCount", { count: sessions.length }), online: onlineCount })}
            </div>
          </div>
        </div>
        <div className="relative mt-3 flex gap-2">
          <Stat value={sessions.length} label={t("zones.hosts")} />
          <Stat value={onlineCount} label={t("zones.online")} color={onlineCount ? "var(--nx-success)" : "var(--nx-muted)"} />
          <Stat
            value={alerts === null ? "—" : alerts}
            label={t("zones.alerts")}
            color={alerts ? "var(--nx-warning)" : "var(--nx-muted)"}
          />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {sessions.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => connectSession(s)}
            title={t("zones.connectTo", { name: s.name })}
            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-panel"
          >
            <SessionBadge protocol={s.protocol} environment={s.environment} size={30} showEnv />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-[0.82rem] font-semibold text-fg">
                <span className="truncate">{s.name}</span>
                {s.favorite && <Star className="size-3 shrink-0 fill-warning text-warning" />}
              </span>
              <span className="block truncate font-mono text-[0.68rem] text-muted">
                {s.protocol === "local" ? t("protocol.local") : protocolLabel(s.protocol)} · {sessionAddress(s)}
              </span>
            </span>
            <span
              className="size-2 shrink-0 rounded-full"
              style={{ background: online.has(s.id) ? "var(--nx-success)" : "var(--nx-muted)" }}
            />
          </button>
        ))}
      </div>
      <button
        onClick={onAdd}
        className="flex items-center gap-1.5 border-t border-border px-3 py-2.5 text-[0.78rem] font-semibold hover:bg-panel"
        style={{ color: c }}
      >
        <Plus className="size-3.5" /> {t("zones.addTo", { env: envLabel })}
      </button>
    </div>
  );
}

export function Zones() {
  const t = useT();
  const sessions = useSessions();
  const openEditor = useUi((s) => s.openEditor);
  const filter = useUi((s) => s.sessionFilter);
  const setFilter = useUi((s) => s.setSessionFilter);
  const online = useConnectedSessionIds();
  // Recent failed connections — the real source for per-environment "alerts".
  const failures = useQuery({
    queryKey: qk.history({ zones: "errors" }),
    queryFn: () => api.listConnectionHistory({ event: "error", limit: 100 }),
    refetchInterval: 30_000,
  });

  const all = sessions.data ?? [];
  const visible = useMemo(() => all.filter((s) => matchesQuery(s, filter)), [all, filter]);

  // Map each recent failure to its session's environment (last 24 h), counted per env.
  const alertsByEnv = useMemo<Record<string, number> | null>(() => {
    if (!failures.isSuccess) return null;
    const byId = new Map(all.map((s) => [s.id, s]));
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const out: Record<string, number> = {};
    for (const e of failures.data ?? []) {
      if (new Date(e.createdAt).getTime() < cutoff) continue;
      const env = e.sessionId ? byId.get(e.sessionId)?.environment : undefined;
      if (env) out[env] = (out[env] ?? 0) + 1;
    }
    return out;
  }, [failures.isSuccess, failures.data, all]);

  const zones = ENVIRONMENTS.map((e) => ({ env: e, list: visible.filter((s) => s.environment === e.value) })).filter(
    (z) => z.list.length > 0,
  );

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-8 pt-6 pb-2">
        <h1 className="text-[1.35rem] font-bold text-fg">
          {t("zones.workspace")} <span className="ml-1 text-[0.95rem] font-medium text-muted">{t("zones.sessionsSuffix", { count: all.length })}</span>
        </h1>
        <div className="flex w-[340px] max-w-full items-center gap-2 rounded-xl border border-border bg-secondary px-3.5 py-2.5 text-muted">
          <Search className="size-4" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t("zones.searchPlaceholder")}
            aria-label={t("zones.searchAria")}
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-[0.9rem] text-fg outline-none placeholder:text-muted"
          />
        </div>
      </div>

      <div className="px-8 pt-3">
        <div className="mb-2.5 text-[0.7rem] font-bold tracking-wide text-muted uppercase">{t("zones.quickLaunch")}</div>
        <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 xl:grid-cols-7">
          {QUICK.map((p) => {
            const hue = protocolHue(p);
            return (
              <button
                key={p}
                onClick={() => (p === "local" ? openLocalShell() : openEditor({ mode: "new", protocol: p }))}
                className="flex flex-col items-center gap-2 rounded-2xl border border-border px-3 py-3.5 hover:border-accent/60"
                style={{ background: tint(hue, 0.07) }}
              >
                <span
                  className="grid size-11 place-items-center rounded-xl [&>svg]:size-5"
                  style={{ background: tint(hue, 0.18), color: hue }}
                >
                  <ProtocolIcon protocol={p} className="size-5" />
                </span>
                <span className="text-[0.78rem] font-semibold text-fg">{p === "local" ? t("protocol.local") : protocolLabel(p)}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="min-h-0 flex-1 px-8 pt-4 pb-6">
        {zones.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-fg-2">
            <Layers className="size-10 text-muted" />
            {t("zones.noSessions")}
          </div>
        ) : (
          <div
            className={cn("grid h-full gap-4")}
            style={{ gridTemplateColumns: `repeat(${Math.min(zones.length, 4)}, minmax(0, 1fr))` }}
          >
            {zones.map(({ env, list }) => (
              <ZoneColumn
                key={env.value}
                env={env}
                sessions={list}
                online={online}
                alerts={alertsByEnv === null ? null : (alertsByEnv[env.value] ?? 0)}
                onAdd={() => openEditor({ mode: "new" })}
                t={t}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
