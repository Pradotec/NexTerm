import { useCallback, useEffect, useRef, useState } from "react";
import { Clipboard, Expand, Keyboard, Loader2, Maximize, Minimize, MonitorX, Plug, RefreshCw, ShieldCheck, Unplug } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { readClipboard, writeClipboard } from "@/lib/clipboard";
import { runWithSshPrompts } from "@/features/connect/auth";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/misc";
import { StatusDot } from "@/components/ui/page";
import { cn } from "@/lib/utils";
import { t as tmsg, useT } from "@/lib/i18n";
import { applyFrame, canvasTarget } from "./frames";
import { CTRL_ALT_DEL, keysymFor } from "./keysym";
import type { Session, VncInfo } from "@/types";

type State = { kind: "connecting" } | { kind: "connected"; info: VncInfo } | { kind: "closed"; reason: string | null } | { kind: "cancelled" };

export function VncViewer({ session }: { session: Session }) {
  const tr = useT();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const idRef = useRef<string | null>(null);
  const buttons = useRef(0);
  const pending = useRef<{ x: number; y: number } | null>(null);
  const [state, setState] = useState<State>({ kind: "connecting" });
  const [fit, setFit] = useState(true);
  const [size, setSize] = useState<[number, number]>([0, 0]);
  const [attempt, setAttempt] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);

  const send = useCallback((input: Parameters<typeof api.vncInput>[1]) => {
    if (idRef.current) api.vncInput(idRef.current, input).catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    const canvas = canvasRef.current!;
    const target = canvasTarget(canvas);
    setState({ kind: "connecting" });
    runWithSshPrompts(session.name, (secret) =>
      api.vncConnect(
        session.id,
        secret,
        (ev) => {
          if (ev.type === "closed") {
            idRef.current = null;
            setState({ kind: "closed", reason: ev.reason });
          } else if (ev.type === "bell") {
            wrapRef.current?.animate([{ opacity: 0.7 }, { opacity: 1 }], 150);
          } else if (ev.type === "clipboard" && ev.text) {
            toast(tmsg("rd.remoteClipChanged"), {
              description: ev.text.length > 80 ? `${ev.text.slice(0, 80)}…` : ev.text,
              action: { label: tmsg("rd.copyLocally"), onClick: () => writeClipboard(ev.text) },
            });
          }
        },
        (buf) => {
          try {
            applyFrame(buf, {
              ...target,
              resize(w, h) {
                target.resize(w, h);
                setSize([w, h]);
              },
            });
          } catch (e) {
            console.warn("bad VNC frame", e);
          }
        },
      ),
    )
      .then((info) => {
        if (cancelled) {
          if (info) api.vncDisconnect(info.id);
          return;
        }
        if (!info) return setState({ kind: "cancelled" });
        idRef.current = info.id;
        canvas.width = info.width;
        canvas.height = info.height;
        setSize([info.width, info.height]);
        setState({ kind: "connected", info });
        canvas.focus();
      })
      .catch((e) => !cancelled && setState({ kind: "closed", reason: toAppError(e).message }));
    return () => {
      cancelled = true;
      if (idRef.current) api.vncDisconnect(idRef.current);
      idRef.current = null;
    };
  }, [session.id, session.name, attempt]);

  useEffect(() => {
    const onFs = () => setFullscreen(document.fullscreenElement === wrapRef.current);
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  const toFb = (e: React.PointerEvent | React.WheelEvent) => {
    const c = canvasRef.current!;
    const r = c.getBoundingClientRect();
    const x = Math.round(((e.clientX - r.left) / r.width) * c.width);
    const y = Math.round(((e.clientY - r.top) / r.height) * c.height);
    return { x: Math.max(0, Math.min(c.width - 1, x)), y: Math.max(0, Math.min(c.height - 1, y)) };
  };

  const pointer = (e: React.PointerEvent) => {
    if (!idRef.current) return;
    const mask = (e.buttons & 1 ? 1 : 0) | (e.buttons & 4 ? 2 : 0) | (e.buttons & 2 ? 4 : 0);
    const p = toFb(e);
    if (e.type === "pointermove" && mask === buttons.current) {
      // Coalesce moves to one per animation frame.
      const first = !pending.current;
      pending.current = p;
      if (first)
        requestAnimationFrame(() => {
          if (pending.current) send({ type: "pointer", ...pending.current, buttons: buttons.current });
          pending.current = null;
        });
      return;
    }
    buttons.current = mask;
    send({ type: "pointer", ...p, buttons: mask });
  };

  const wheel = (e: React.WheelEvent) => {
    const p = toFb(e);
    const bit = e.deltaY < 0 ? 8 : 16;
    send({ type: "pointer", ...p, buttons: buttons.current | bit });
    send({ type: "pointer", ...p, buttons: buttons.current });
  };

  const key = (e: React.KeyboardEvent, down: boolean) => {
    const ks = keysymFor(e.nativeEvent);
    if (ks === null) return;
    e.preventDefault();
    send({ type: "key", keysym: ks, down });
  };

  const connected = state.kind === "connected";
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-border bg-sidebar px-3 py-1.5">
        <StatusDot state={connected ? "ok" : state.kind === "connecting" ? "busy" : state.kind === "closed" && state.reason ? "error" : "idle"} />
        <span className="font-medium text-fg">{connected ? state.info.name || session.name : session.name}</span>
        <span className="text-[0.82rem] text-muted">
          VNC · {session.host}:{session.port ?? 5900}
          {connected && ` · ${size[0]}×${size[1]}`}
        </span>
        {connected && state.info.viaBastion && (
          <span className="flex items-center gap-1 text-[0.78rem] text-success">
            <ShieldCheck className="size-3.5" /> {tr("rd.viaBastion")}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          <Tooltip content={fit ? tr("rd.actualSize") : tr("rd.fitWindow")}>
            <Button size="icon" variant="ghost" aria-label={tr("rd.toggleScaling")} disabled={!connected} onClick={() => setFit(!fit)}>
              {fit ? <Expand /> : <Minimize />}
            </Button>
          </Tooltip>
          <Tooltip content={tr("rd.sendCad")}>
            <Button size="icon" variant="ghost" aria-label={tr("rd.sendCad")} disabled={!connected} onClick={() => CTRL_ALT_DEL.forEach(([k, d]) => send({ type: "key", keysym: k, down: d }))}>
              <Keyboard />
            </Button>
          </Tooltip>
          <Tooltip content={tr("rd.sendClipTip")}>
            <Button
              size="icon"
              variant="ghost"
              aria-label={tr("rd.sendClipboard")}
              disabled={!connected}
              onClick={async () => {
                const t = await readClipboard().catch(() => "");
                if (t) send({ type: "clipboard", text: t });
                toast.success(t ? tr("rd.clipSentShort") : tr("rd.clipEmpty"));
              }}
            >
              <Clipboard />
            </Button>
          </Tooltip>
          <Tooltip content={tr("rd.refreshScreen")}>
            <Button size="icon" variant="ghost" aria-label={tr("rd.refreshScreen")} disabled={!connected} onClick={() => send({ type: "refresh" })}>
              <RefreshCw />
            </Button>
          </Tooltip>
          <Tooltip content={tr("rd.fullScreen")}>
            <Button size="icon" variant="ghost" aria-label={tr("rd.fullScreen")} disabled={!connected} onClick={() => (fullscreen ? document.exitFullscreen() : wrapRef.current?.requestFullscreen())}>
              <Maximize />
            </Button>
          </Tooltip>
          {connected ? (
            <Button size="sm" variant="ghost" onClick={() => idRef.current && api.vncDisconnect(idRef.current).then(() => setState({ kind: "closed", reason: null }))}>
              <Unplug /> {tr("rd.disconnect")}
            </Button>
          ) : (
            state.kind !== "connecting" && (
              <Button size="sm" variant="secondary" onClick={() => setAttempt((a) => a + 1)}>
                <Plug /> {tr("rd.reconnect")}
              </Button>
            )
          )}
        </div>
      </div>
      <div ref={wrapRef} className={cn("relative min-h-0 flex-1 bg-black", fit ? "flex items-center justify-center overflow-hidden" : "overflow-auto")}>
        <canvas
          ref={canvasRef}
          tabIndex={0}
          data-remote-input
          data-testid="vnc-canvas"
          className={cn("cursor-default outline-none", fit && "max-h-full max-w-full object-contain", !connected && "opacity-30")}
          style={fit ? { width: size[0] ? undefined : 0 } : undefined}
          onPointerDown={(e) => {
            e.currentTarget.focus();
            e.currentTarget.setPointerCapture(e.pointerId);
            pointer(e);
          }}
          onPointerUp={pointer}
          onPointerMove={pointer}
          onWheel={wheel}
          onContextMenu={(e) => e.preventDefault()}
          onKeyDown={(e) => key(e, true)}
          onKeyUp={(e) => key(e, false)}
        />
        {!connected && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center">
            {state.kind === "connecting" ? (
              <>
                <Loader2 className="size-7 animate-spin text-accent" />
                <div className="text-fg-2">{tr("rd.connectingTo", { host: session.host })}</div>
              </>
            ) : (
              <>
                <MonitorX className="size-8 text-muted" />
                <div className="text-fg">{state.kind === "cancelled" ? tr("rd.connCancelled") : state.reason ? tr("rd.connLost") : tr("rd.disconnected")}</div>
                {state.kind === "closed" && state.reason && <div className="max-w-md text-[0.85rem] text-error">{state.reason}</div>}
                <Button variant="secondary" onClick={() => setAttempt((a) => a + 1)}>
                  <Plug /> {tr("rd.reconnect")}
                </Button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
