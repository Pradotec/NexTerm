import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Play, Plus, Search, SquareTerminal, Star } from "lucide-react";
import type { Protocol, Session } from "@/types";
import { api } from "@/lib/ipc";
import { qk, useSessions } from "@/hooks/useData";
import { useUi } from "@/stores/ui";
import { ENVIRONMENTS, envMeta, matchesQuery, protocolLabel, sessionAddress } from "@/lib/sessions";
import { protocolHue } from "@/lib/sessionIcons";
import { cn, formatRelative } from "@/lib/utils";
import { ProtocolIcon, SessionBadge } from "@/features/sessions/SessionIcon";
import { connectSession, openLocalShell } from "@/features/sessions/connect";
import { useConnectedSessionIds } from "./online";
import { useT, type MessageKey, type TFunction } from "@/lib/i18n";

function tint(hex: string, a: number) {
  return `color-mix(in srgb, ${hex} ${Math.round(a * 100)}%, transparent)`;
}

function greetingKey(d = new Date()): MessageKey {
  const h = d.getHours();
  if (h < 12) return "launcher.goodMorning";
  if (h < 18) return "launcher.goodAfternoon";
  return "launcher.goodEvening";
}

/** The four quick-launch protocol tiles from the mockup. */
const QUICK: { protocol: Protocol; labelKey: MessageKey; subKey: MessageKey }[] = [
  { protocol: "ssh", labelKey: "launcher.quickSsh", subKey: "launcher.quickSshSub" },
  { protocol: "local", labelKey: "launcher.quickLocal", subKey: "launcher.quickLocalSub" },
  { protocol: "sftp", labelKey: "launcher.quickSftp", subKey: "launcher.quickSftpSub" },
  { protocol: "rdp", labelKey: "launcher.quickRdp", subKey: "launcher.quickRdpSub" },
];

function SessionCard({ s, connected, primary, t }: { s: Session; connected: boolean; primary?: boolean; t: TFunction }) {
  const env = envMeta(s.environment);
  const hue = protocolHue(s.protocol);
  const status = connected
    ? t("launcher.connected")
    : s.lastConnectedAt
      ? t("launcher.lastSeen", { when: formatRelative(s.lastConnectedAt) })
      : t("launcher.notConnected");
  return (
    <button
      type="button"
      onClick={() => connectSession(s)}
      title={t("launcher.connectTo", { name: s.name })}
      className={cn(
        "nx-conn-card group flex flex-col overflow-hidden rounded-xl border border-border bg-panel text-left transition-colors hover:border-accent/60",
        primary && "nx-conn-card--primary ring-1 ring-accent/30",
      )}
    >
      <span className="h-1 w-full" style={{ background: env.color }} />
      <span className="flex flex-col p-3.5">
        <span className="flex items-start gap-3">
          <SessionBadge protocol={s.protocol} environment={s.environment} size={42} showEnv />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 text-[0.95rem] font-semibold text-fg">
              <span className="truncate">{s.name}</span>
              {s.favorite && <Star className="size-3.5 shrink-0 fill-warning text-warning" />}
            </span>
            <span className="mt-0.5 block truncate font-mono text-[0.75rem] text-muted">{sessionAddress(s)}</span>
          </span>
        </span>
        <span className="mt-3 flex items-center gap-2 text-[0.78rem] text-fg-2">
          <span
            className="size-1.5 rounded-full"
            style={{ background: connected ? "var(--nx-success)" : "var(--nx-muted)" }}
          />
          {status}
          <span className="ml-auto text-muted">{t(`env.${s.environment}` as MessageKey)}</span>
        </span>
        <span className="mt-3 flex items-center justify-between border-t border-border pt-3">
          <span
            className="rounded px-1.5 py-0.5 text-[0.62rem] font-bold tracking-wide"
            style={{ background: tint(hue, 0.16), color: hue }}
          >
            {protocolLabel(s.protocol).toUpperCase()}
          </span>
          <span className="flex items-center gap-1.5 text-[0.78rem] font-semibold text-accent">
            <Play className="size-3 fill-accent" /> {t("launcher.connect")}
          </span>
        </span>
      </span>
    </button>
  );
}

function Section({
  stripe,
  title,
  sessions,
  connected,
  highlightFirst,
  t,
}: {
  stripe: string;
  title: string;
  sessions: Session[];
  connected: Set<string>;
  highlightFirst?: boolean;
  t: TFunction;
}) {
  if (sessions.length === 0) return null;
  return (
    <div className="mt-5">
      <div className="mb-3 flex items-center gap-2.5">
        <span className="size-2 rounded-[3px]" style={{ background: stripe }} />
        <h3 className="text-[0.82rem] font-bold tracking-wide uppercase text-fg">{title}</h3>
        <span className="rounded-full border border-border bg-secondary px-2 py-0.5 text-[0.7rem] text-muted">
          {sessions.length}
        </span>
        <span className="h-px flex-1 bg-border" />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {sessions.map((s, i) => (
          <SessionCard
            key={s.id}
            s={s}
            connected={connected.has(s.id)}
            primary={!!highlightFirst && i === 0}
            t={t}
          />
        ))}
      </div>
    </div>
  );
}

export function Launcher() {
  const t = useT();
  const sessions = useSessions();
  const openEditor = useUi((s) => s.openEditor);
  const filter = useUi((s) => s.sessionFilter);
  const setFilter = useUi((s) => s.setSessionFilter);
  const connected = useConnectedSessionIds();
  const recent = useQuery({ queryKey: qk.recent, queryFn: () => api.recentSessions(8) });

  const all = sessions.data ?? [];
  const visible = useMemo(() => all.filter((s) => matchesQuery(s, filter)), [all, filter]);
  const envCount = useMemo(() => new Set(all.map((s) => s.environment)).size, [all]);

  const favAndRecent = useMemo(() => {
    const seen = new Set<string>();
    const out: Session[] = [];
    for (const s of visible)
      if (s.favorite && !seen.has(s.id)) {
        seen.add(s.id);
        out.push(s);
      }
    for (const s of recent.data ?? [])
      if (!seen.has(s.id) && visible.some((v) => v.id === s.id)) {
        seen.add(s.id);
        out.push(s);
      }
    return out.slice(0, 8);
  }, [visible, recent.data]);

  const quick = (p: Protocol) => (p === "local" ? openLocalShell() : openEditor({ mode: "new", protocol: p }));

  return (
    <div className="h-full overflow-y-auto">
      <div
        className="min-h-full"
        style={{
          background:
            "radial-gradient(1200px 500px at 20% -10%, color-mix(in srgb, var(--nx-accent) 6%, transparent), transparent)",
        }}
      >
        <div className="mx-auto max-w-[1400px] px-8 py-7">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h1 className="text-[1.5rem] font-bold tracking-tight text-fg">{t(greetingKey())}</h1>
              <p className="mt-1 text-fg-2">
                {t("launcher.summary", {
                  sessions: t("launcher.sessionsCount", { count: all.length }),
                  envs: t("launcher.envsCount", { count: envCount }),
                  connected: connected.size,
                })}
              </p>
            </div>
            <div className="flex items-center gap-3">
              <div className="flex w-[360px] max-w-full items-center gap-2 rounded-xl border border-border bg-secondary px-3.5 py-2.5 text-muted">
                <Search className="size-4" />
                <input
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder={t("launcher.jumpPlaceholder")}
                  aria-label={t("launcher.jumpAria")}
                  spellCheck={false}
                  className="min-w-0 flex-1 bg-transparent text-[0.9rem] text-fg outline-none placeholder:text-muted"
                />
              </div>
              <button
                onClick={() => openEditor({ mode: "new" })}
                className="flex items-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-[0.9rem] font-semibold text-white hover:brightness-110"
              >
                <Plus className="size-4" /> {t("launcher.newSession")}
              </button>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap gap-2.5">
            {QUICK.map((q) => {
              const hue = protocolHue(q.protocol);
              return (
                <button
                  key={q.protocol}
                  onClick={() => quick(q.protocol)}
                  className="flex items-center gap-2.5 rounded-xl border border-border bg-secondary px-3.5 py-2.5 text-left hover:border-accent/60"
                >
                  <span
                    className="grid size-8 place-items-center rounded-lg [&>svg]:size-4"
                    style={{ background: tint(hue, 0.16), color: hue }}
                  >
                    <ProtocolIcon protocol={q.protocol} className="size-4" />
                  </span>
                  <span>
                    <span className="block text-[0.8rem] font-semibold text-fg">{t(q.labelKey)}</span>
                    <span className="block text-[0.72rem] text-muted">{t(q.subKey)}</span>
                  </span>
                </button>
              );
            })}
          </div>

          {all.length === 0 ? (
            <div className="mt-10 flex flex-col items-center gap-3 text-center">
              <SquareTerminal className="size-10 text-muted" />
              <p className="text-fg-2">{t("launcher.noSessions")}</p>
            </div>
          ) : (
            <>
              <Section
                stripe="var(--nx-warning)"
                title={t("launcher.favoritesRecent")}
                sessions={favAndRecent}
                connected={connected}
                highlightFirst
                t={t}
              />
              {ENVIRONMENTS.map((e) => (
                <Section
                  key={e.value}
                  stripe={e.color}
                  title={t(`env.${e.value}` as MessageKey)}
                  sessions={visible.filter((s) => s.environment === e.value)}
                  connected={connected}
                  t={t}
                />
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
