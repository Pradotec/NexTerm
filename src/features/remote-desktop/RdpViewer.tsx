import { useCallback, useEffect, useRef, useState } from "react";
import { AppWindow, ClipboardCheck, ClipboardPaste, ClipboardX, Expand, Keyboard, Loader2, Maximize, Minimize, MonitorX, Plug, ShieldCheck, TextCursorInput, Unplug } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { readClipboard, writeClipboard } from "@/lib/clipboard";
import { useSetting } from "@/stores/settings";
import { runWithSshPrompts } from "@/features/connect/auth";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/misc";
import { StatusDot } from "@/components/ui/page";
import { cn } from "@/lib/utils";
import { applyFrame, canvasTarget } from "./frames";
import type { RdpInput, RdpViewInfo, Session } from "@/types";

type State =
  | { kind: "connecting" }
  | { kind: "connected"; info: RdpViewInfo }
  | { kind: "closed"; reason: string | null }
  | { kind: "cancelled" };

const CTRL_ALT_DEL: RdpInput[] = [
  { type: "key", code: "ControlLeft", down: true },
  { type: "key", code: "AltLeft", down: true },
  { type: "key", code: "Delete", down: true },
  { type: "key", code: "Delete", down: false },
  { type: "key", code: "AltLeft", down: false },
  { type: "key", code: "ControlLeft", down: false },
];

/**
 * RDP drawn in the tab by NexTerm's own client (IronRDP). The desktop size
 * follows the tab at connection time, unless the session fixes a resolution.
 */
export function RdpViewer({ session, onExternal }: { session: Session; onExternal: () => void }) {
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
  const [clipSync, setClipSync] = useSetting("remoteDesktop.clipboardSync");
  const syncRef = useRef(clipSync);
  syncRef.current = clipSync;
  /** Last text exchanged either way, so a change is not sent back to where it came from. */
  const lastClip = useRef<string | null>(null);

  const send = useCallback((input: RdpInput) => {
    if (idRef.current) api.rdpViewInput(idRef.current, input).catch(() => {});
  }, []);

  /** Offers the local clipboard to the server when it changed. */
  const pushClipboard = useCallback(async (force = false) => {
    if (!idRef.current || (!force && !syncRef.current)) return false;
    const text = await readClipboard().catch(() => "");
    if (!text || (!force && text === lastClip.current)) return false;
    lastClip.current = text;
    send({ type: "clipboard", text });
    return true;
  }, [send]);

  const onRemoteClipboard = useCallback((text: string) => {
    if (!text || text === lastClip.current) return;
    lastClip.current = text;
    if (syncRef.current) {
      writeClipboard(text).catch(() => {});
    } else {
      toast("Remote clipboard changed", {
        description: text.length > 80 ? `${text.slice(0, 80)}…` : text,
        action: { label: "Copy locally", onClick: () => writeClipboard(text) },
      });
    }
  }, []);

  // Coming back to the window or the desktop is when the local clipboard may have changed.
  useEffect(() => {
    const onFocus = () => void pushClipboard();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [pushClipboard]);

  useEffect(() => {
    let cancelled = false;
    const canvas = canvasRef.current!;
    const target = canvasTarget(canvas);
    const box = wrapRef.current?.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const want = { width: Math.round((box?.width || 1280) * dpr), height: Math.round((box?.height || 720) * dpr) };
    setState({ kind: "connecting" });
    runWithSshPrompts(session.name, (secret) =>
      api.rdpViewConnect(
        session.id,
        want,
        secret,
        (ev) => {
          if (ev.type === "closed") {
            idRef.current = null;
            setState({ kind: "closed", reason: ev.reason });
          } else if (ev.type === "clipboard") {
            onRemoteClipboard(ev.text);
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
            console.warn("bad RDP frame", e);
          }
        },
      ),
    )
      .then((info) => {
        if (cancelled) {
          if (info) api.rdpViewDisconnect(info.id);
          return;
        }
        if (!info) return setState({ kind: "cancelled" });
        idRef.current = info.id;
        if (canvas.width !== info.width || canvas.height !== info.height) {
          canvas.width = info.width;
          canvas.height = info.height;
        }
        setSize([info.width, info.height]);
        setState({ kind: "connected", info });
        lastClip.current = null;
        void pushClipboard();
        canvas.focus();
      })
      .catch((e) => !cancelled && setState({ kind: "closed", reason: toAppError(e).message }));
    return () => {
      cancelled = true;
      if (idRef.current) api.rdpViewDisconnect(idRef.current);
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

  const key = (e: React.KeyboardEvent, down: boolean) => {
    if (!e.nativeEvent.code || e.nativeEvent.code === "Unidentified") return;
    e.preventDefault();
    send({ type: "key", code: e.nativeEvent.code, down });
  };

  const connected = state.kind === "connected";
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-border bg-sidebar px-3 py-1.5">
        <StatusDot state={connected ? "ok" : state.kind === "connecting" ? "busy" : state.kind === "closed" && state.reason ? "error" : "idle"} />
        <span className="font-medium text-fg">{session.name}</span>
        <span className="text-[0.82rem] text-muted">
          RDP · {session.options.domain ? `${session.options.domain}\\` : ""}
          {session.username ?? "—"}@{session.host}:{session.port ?? 3389}
          {connected && ` · ${size[0]}×${size[1]}`}
        </span>
        {connected && state.info.viaBastion && (
          <span className="flex items-center gap-1 text-[0.78rem] text-success">
            <ShieldCheck className="size-3.5" /> via SSH bastion
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          <Tooltip content={fit ? "Actual size" : "Fit to window"}>
            <Button size="icon" variant="ghost" aria-label="Toggle scaling" disabled={!connected} onClick={() => setFit(!fit)}>
              {fit ? <Expand /> : <Minimize />}
            </Button>
          </Tooltip>
          <Tooltip content="Send Ctrl+Alt+Del">
            <Button size="icon" variant="ghost" aria-label="Send Ctrl+Alt+Del" disabled={!connected} onClick={() => CTRL_ALT_DEL.forEach(send)}>
              <Keyboard />
            </Button>
          </Tooltip>
          <Tooltip content={clipSync ? "Clipboard shared with the remote desktop (click to stop)" : "Clipboard not shared (click to share)"}>
            <Button
              size="icon"
              variant="ghost"
              aria-label="Share clipboard"
              aria-pressed={clipSync}
              className={cn(clipSync && "text-accent")}
              onClick={() => {
                const next = !clipSync;
                setClipSync(next);
                syncRef.current = next;
                if (next) void pushClipboard();
                toast(next ? "Clipboard shared with remote desktops" : "Clipboard no longer shared");
              }}
            >
              {clipSync ? <ClipboardCheck /> : <ClipboardX />}
            </Button>
          </Tooltip>
          {!clipSync && (
            <Tooltip content="Send the local clipboard once">
              <Button
                size="icon"
                variant="ghost"
                aria-label="Send clipboard"
                disabled={!connected}
                onClick={async () => {
                  const sent = await pushClipboard(true);
                  toast(sent ? "Clipboard sent — paste it on the remote desktop" : "The clipboard is empty");
                  canvasRef.current?.focus();
                }}
              >
                <ClipboardPaste />
              </Button>
            </Tooltip>
          )}
          <Tooltip content="Type the local clipboard into the remote desktop (for fields that refuse paste)">
            <Button
              size="icon"
              variant="ghost"
              aria-label="Type clipboard"
              disabled={!connected}
              onClick={async () => {
                const t = await readClipboard().catch(() => "");
                if (t) send({ type: "text", text: t });
                toast(t ? "Clipboard typed into the remote desktop" : "The clipboard is empty");
                canvasRef.current?.focus();
              }}
            >
              <TextCursorInput />
            </Button>
          </Tooltip>
          <Tooltip content="Full screen">
            <Button size="icon" variant="ghost" aria-label="Full screen" disabled={!connected} onClick={() => (fullscreen ? document.exitFullscreen() : wrapRef.current?.requestFullscreen())}>
              <Maximize />
            </Button>
          </Tooltip>
          <Tooltip content="Open in the system's RDP client instead (multi-monitor, drive and printer redirection)">
            <Button size="icon" variant="ghost" aria-label="Open in external client" onClick={onExternal}>
              <AppWindow />
            </Button>
          </Tooltip>
          {connected ? (
            <Button size="sm" variant="ghost" onClick={() => idRef.current && api.rdpViewDisconnect(idRef.current).then(() => setState({ kind: "closed", reason: null }))}>
              <Unplug /> Disconnect
            </Button>
          ) : (
            state.kind !== "connecting" && (
              <Button size="sm" variant="secondary" onClick={() => setAttempt((a) => a + 1)}>
                <Plug /> Reconnect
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
          data-testid="rdp-canvas"
          onFocus={() => void pushClipboard()}
          className={cn("cursor-default outline-none", fit && "max-h-full max-w-full object-contain", !connected && "opacity-30")}
          style={fit ? { width: size[0] ? undefined : 0 } : undefined}
          onPointerDown={(e) => {
            e.currentTarget.focus();
            e.currentTarget.setPointerCapture(e.pointerId);
            pointer(e);
          }}
          onPointerUp={pointer}
          onPointerMove={pointer}
          onWheel={(e) => send({ type: "wheel", ...toFb(e), delta: e.deltaY < 0 ? 1 : -1 })}
          onContextMenu={(e) => e.preventDefault()}
          onKeyDown={(e) => key(e, true)}
          onKeyUp={(e) => key(e, false)}
          onBlur={() => send({ type: "releaseAll" })}
        />
        {!connected && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center">
            {state.kind === "connecting" ? (
              <>
                <Loader2 className="size-7 animate-spin text-accent" />
                <div className="text-fg-2">Connecting to {session.host}…</div>
              </>
            ) : (
              <>
                <MonitorX className="size-8 text-muted" />
                <div className="text-fg">{state.kind === "cancelled" ? "Connection cancelled" : state.reason ? "Connection lost" : "Disconnected"}</div>
                {state.kind === "closed" && state.reason && <div className="max-w-md text-[0.85rem] text-error">{state.reason}</div>}
                <div className="flex gap-2">
                  <Button variant="secondary" onClick={() => setAttempt((a) => a + 1)}>
                    <Plug /> Reconnect
                  </Button>
                  <Button variant="ghost" onClick={onExternal}>
                    <AppWindow /> Use the system's RDP client
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
