import { useEffect, useRef, useState } from "react";
import { AppWindow, Loader2, MonitorPlay, MonitorX, Play, ShieldCheck, Square } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { runWithSshPrompts } from "@/features/connect/auth";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/page";
import { StatusDot } from "@/components/ui/page";
import { useT } from "@/lib/i18n";
import type { RdpLaunch, Session } from "@/types";

type State =
  | { kind: "idle" }
  | { kind: "launching" }
  | { kind: "running"; launch: RdpLaunch; pid: number | null }
  | { kind: "exited"; code: number | null; message: string | null }
  | { kind: "error"; message: string };

/**
 * RDP runs in the native client's own window (FreeRDP or Windows' Remote
 * Desktop Connection). This tab tracks and controls that process.
 */
export function RdpPanel({ session, onEmbedded }: { session: Session; onEmbedded?: () => void }) {
  const t = useT();
  const client = useQuery({ queryKey: ["rdp-client"], queryFn: api.rdpClientInfo, staleTime: 60_000 });
  const [state, setState] = useState<State>({ kind: "idle" });
  const [output, setOutput] = useState<string[]>([]);
  const idRef = useRef<string | null>(null);
  const started = useRef(false);

  const launch = async () => {
    setState({ kind: "launching" });
    setOutput([]);
    try {
      const r = await runWithSshPrompts(session.name, (secret) =>
        api.rdpLaunch(session.id, secret, (ev) => {
          if (ev.state === "running") setState((s) => (s.kind === "running" ? { ...s, pid: ev.pid } : s));
          else if (ev.state === "output") setOutput((o) => [...o.slice(-40), ev.line]);
          else {
            idRef.current = null;
            setState({ kind: "exited", code: ev.code, message: ev.message });
          }
        }),
      );
      if (!r) return setState({ kind: "idle" });
      idRef.current = r.id;
      setState((s) => (s.kind === "exited" ? s : { kind: "running", launch: r, pid: null }));
    } catch (e) {
      setState({ kind: "error", message: toAppError(e).message });
    }
  };

  useEffect(() => {
    if (!started.current && client.data) {
      started.current = true;
      launch();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client.data]);

  // Closing the tab ends the remote session.
  useEffect(() => () => void (idRef.current && api.rdpStop(idRef.current)), []);

  const res = session.options.resolution || "dynamic";
  return (
    <div className="flex h-full items-center justify-center overflow-y-auto p-8">
      <Card className="w-full max-w-xl p-6">
        <div className="flex items-center gap-3">
          <div className="rounded-md bg-panel p-2.5 text-accent">
            <MonitorPlay className="size-6" />
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="text-[1.15rem] font-semibold text-fg">{session.name}</h1>
            <div className="truncate text-fg-2">
              RDP · {session.options.domain ? `${session.options.domain}\\` : ""}
              {session.username ?? "—"}@{session.host}:{session.port ?? 3389} · {res}
            </div>
          </div>
          <StatusDot
            state={state.kind === "running" ? "ok" : state.kind === "launching" ? "busy" : state.kind === "error" || (state.kind === "exited" && state.message) ? "error" : "idle"}
          />
        </div>

        <div className="mt-5 rounded-md border border-border bg-bg p-4">
          {client.isLoading ? (
            <Loader2 className="size-5 animate-spin text-muted" />
          ) : !client.data ? (
            <div className="space-y-2 text-fg-2">
              <div className="flex items-center gap-2 text-warning">
                <MonitorX className="size-4" /> {t("rd.noClientTitle")}
              </div>
              <p className="text-[0.88rem]">
                {t("rd.installPre")}
                <code className="font-mono">sdl-freerdp3</code>
                {t("rd.installOr")}
                <code className="font-mono">xfreerdp</code>
                {t("rd.installPost")}
              </p>
            </div>
          ) : state.kind === "running" ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-success">
                <AppWindow className="size-4" /> {t("rd.runningIn", { client: state.launch.client.name })}
                {state.pid ? <span className="text-[0.8rem] text-muted">{t("rd.pid", { pid: state.pid })}</span> : null}
              </div>
              {state.launch.tunnelPort && (
                <div className="flex items-center gap-2 text-[0.85rem] text-fg-2">
                  <ShieldCheck className="size-4 text-success" /> {t("rd.tunnelled", { port: state.launch.tunnelPort })}
                </div>
              )}
              {state.launch.client.kind === "mstsc" && <p className="text-[0.85rem] text-fg-2">{t("rd.mstscPassword")}</p>}
              <p className="text-[0.82rem] text-muted">{t("rd.closingEnds")}</p>
            </div>
          ) : state.kind === "launching" ? (
            <div className="flex items-center gap-2 text-fg-2">
              <Loader2 className="size-4 animate-spin" /> {t("rd.starting", { client: client.data.name })}
            </div>
          ) : state.kind === "exited" ? (
            <div className={state.message ? "text-error" : "text-fg-2"}>{state.message ?? t("rd.sessionEnded")}</div>
          ) : state.kind === "error" ? (
            <div className="text-error">{state.message}</div>
          ) : (
            <div className="text-fg-2">{t("rd.client", { client: client.data.name })}</div>
          )}
        </div>

        {output.length > 0 && (
          <pre className="mt-3 max-h-40 overflow-auto rounded bg-bg p-2 font-mono text-[0.72rem] text-muted">{output.join("\n")}</pre>
        )}

        <div className="mt-4 flex justify-end gap-2">
          {onEmbedded && state.kind !== "running" && (
            <Button variant="ghost" onClick={onEmbedded}>
              <MonitorPlay /> {t("rd.showInTab")}
            </Button>
          )}
          {state.kind === "running" ? (
            <Button variant="secondary" onClick={() => idRef.current && api.rdpStop(idRef.current)}>
              <Square /> {t("rd.endSession")}
            </Button>
          ) : (
            <Button disabled={!client.data || state.kind === "launching"} onClick={launch}>
              <Play /> {state.kind === "idle" ? t("rd.connect") : t("rd.reconnect")}
            </Button>
          )}
        </div>
      </Card>
    </div>
  );
}
