import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Cable, Pencil, Play, Plus, RotateCcw, Square, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { qk, useSessions, useTunnels } from "@/hooks/useData";
import { useTunnelStatus } from "@/stores/tunnels";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/input";
import { Badge, EmptyState, Switch } from "@/components/ui/misc";
import { Card, PageHeader, StatusDot } from "@/components/ui/page";
import { confirmDialog } from "@/components/ui/prompt";
import { runWithSshPrompts } from "@/features/connect/auth";
import { formatRelative } from "@/lib/utils";
import type { Tunnel, TunnelInput, TunnelKind, TunnelStatus } from "@/types";

const KIND_LABEL: Record<TunnelKind, string> = {
  local: "Local",
  remote: "Remote",
  dynamic: "SOCKS5",
};

export function validateTunnel(t: TunnelInput): string | null {
  if (!t.name.trim()) return "Name is required";
  if (!t.sessionId) return "Select an SSH session";
  if (!t.bindAddress.trim()) return "Bind address is required";
  if (!Number.isInteger(t.bindPort) || t.bindPort < 0 || t.bindPort > 65535) return "Bind port must be 0–65535";
  if (t.kind !== "remote" && t.bindPort === 0) return "Choose a local port";
  if (t.kind !== "dynamic") {
    if (!t.targetHost?.trim()) return "Target host is required";
    if (!t.targetPort || t.targetPort < 1 || t.targetPort > 65535) return "Target port must be 1–65535";
  }
  return null;
}

const empty = (sessionId = ""): TunnelInput => ({
  name: "",
  sessionId,
  kind: "local",
  bindAddress: "127.0.0.1",
  bindPort: 0,
  targetHost: "127.0.0.1",
  targetPort: null,
  autoStart: false,
});

function TunnelDialog({ open, editing, onClose }: { open: boolean; editing: Tunnel | null; onClose: () => void }) {
  const qc = useQueryClient();
  const sessions = useSessions();
  const ssh = (sessions.data ?? []).filter((s) => s.protocol === "ssh");
  const [form, setForm] = useState<TunnelInput>(empty());
  const [key, setKey] = useState<string | null>(null);
  const k = `${open}-${editing?.id ?? "new"}`;
  if (k !== key) {
    setKey(k);
    setForm(editing ? { ...editing } : empty(ssh[0]?.id));
  }
  const set = <K extends keyof TunnelInput>(f: K, v: TunnelInput[K]) => setForm((s) => ({ ...s, [f]: v }));
  const error = validateTunnel(form);

  const submit = async () => {
    if (error) return toast.error(error);
    try {
      await api.saveTunnel(editing?.id ?? null, {
        ...form,
        targetHost: form.kind === "dynamic" ? null : form.targetHost,
        targetPort: form.kind === "dynamic" ? null : form.targetPort,
      });
      qc.invalidateQueries({ queryKey: qk.tunnels });
      toast.success(editing ? "Tunnel updated" : "Tunnel created");
      onClose();
    } catch (e) {
      toast.error(toAppError(e).message);
    }
  };

  const hint =
    form.kind === "local"
      ? "A port on this computer forwards to a host reachable from the server."
      : form.kind === "remote"
        ? "A port on the server forwards back to a host reachable from this computer."
        : "A SOCKS5 proxy on this computer; applications choose their destination.";

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={editing ? "Edit tunnel" : "New tunnel"} description={hint} className="w-[520px]">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <DialogBody className="space-y-3">
            <div className="grid grid-cols-[1fr_140px] gap-3">
              <Field label="Name" htmlFor="t-name">
                <Input id="t-name" autoFocus value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="MySQL prod" />
              </Field>
              <Field label="Type" htmlFor="t-kind">
                <Select id="t-kind" value={form.kind} onChange={(e) => set("kind", e.target.value as TunnelKind)}>
                  <option value="local">Local (-L)</option>
                  <option value="remote">Remote (-R)</option>
                  <option value="dynamic">SOCKS5 (-D)</option>
                </Select>
              </Field>
            </div>
            <Field label="Through SSH session" htmlFor="t-session">
              <Select id="t-session" value={form.sessionId} onChange={(e) => set("sessionId", e.target.value)}>
                <option value="">Select…</option>
                {ssh.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.username ? `${s.username}@` : ""}
                    {s.host})
                  </option>
                ))}
              </Select>
            </Field>
            <div className="grid grid-cols-[1fr_110px] gap-3">
              <Field label={form.kind === "remote" ? "Remote bind address" : "Local bind address"} htmlFor="t-bind">
                <Input id="t-bind" value={form.bindAddress} onChange={(e) => set("bindAddress", e.target.value)} />
              </Field>
              <Field label="Port" htmlFor="t-port">
                <Input id="t-port" type="number" min={0} max={65535} value={form.bindPort || ""} onChange={(e) => set("bindPort", Number(e.target.value) || 0)} />
              </Field>
            </div>
            {form.kind !== "dynamic" && (
              <div className="grid grid-cols-[1fr_110px] gap-3">
                <Field label={form.kind === "remote" ? "Forward to (from this computer)" : "Destination (from the server)"} htmlFor="t-target">
                  <Input id="t-target" value={form.targetHost ?? ""} onChange={(e) => set("targetHost", e.target.value)} />
                </Field>
                <Field label="Port" htmlFor="t-tport">
                  <Input id="t-tport" type="number" min={1} max={65535} value={form.targetPort ?? ""} onChange={(e) => set("targetPort", Number(e.target.value) || null)} />
                </Field>
              </div>
            )}
            {form.bindAddress.trim() !== "127.0.0.1" && form.bindAddress.trim() !== "localhost" && form.kind !== "remote" && (
              <p className="rounded border border-warning/40 bg-warning/10 px-3 py-2 text-[0.85rem] text-warning">
                Binding to {form.bindAddress || "this address"} makes the tunnel reachable from other machines on your network.
              </p>
            )}
            <label className="flex items-center gap-2 text-fg-2">
              <Switch checked={form.autoStart} onCheckedChange={(v) => set("autoStart", v)} aria-label="Start automatically" />
              Start automatically when this session's terminal connects
            </label>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit">{editing ? "Save" : "Create tunnel"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function stateDot(s?: TunnelStatus) {
  switch (s?.state) {
    case "running":
      return "ok" as const;
    case "starting":
      return "busy" as const;
    case "error":
      return "error" as const;
    default:
      return "idle" as const;
  }
}

export async function startTunnel(t: Tunnel) {
  try {
    await runWithSshPrompts(`Tunnel ${t.name}`, (secret) => api.startTunnel(t.id, secret));
  } catch (e) {
    toast.error(`Tunnel "${t.name}" failed`, { description: toAppError(e).message });
  }
}

export function TunnelsView() {
  const tunnels = useTunnels();
  const sessions = useSessions();
  const statuses = useTunnelStatus((s) => s.statuses);
  const subscribe = useTunnelStatus((s) => s.subscribe);
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<{ open: boolean; editing: Tunnel | null }>({ open: false, editing: null });

  useEffect(() => {
    subscribe();
  }, [subscribe]);

  const sessionName = useMemo(() => new Map((sessions.data ?? []).map((s) => [s.id, s.name])), [sessions.data]);
  const list = tunnels.data ?? [];
  const running = list.filter((t) => statuses[t.id]?.state === "running").length;

  const remove = async (t: Tunnel) => {
    if (!(await confirmDialog({ title: `Delete tunnel "${t.name}"?`, message: "A running tunnel is stopped first.", confirmLabel: "Delete", danger: true }))) return;
    await api.deleteTunnel(t.id).catch((e) => toast.error(toAppError(e).message));
    qc.invalidateQueries({ queryKey: qk.tunnels });
  };

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        icon={<Cable />}
        title="SSH tunnels"
        description={`${list.length} configured · ${running} running`}
        actions={
          <Button onClick={() => setDialog({ open: true, editing: null })}>
            <Plus /> New tunnel
          </Button>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <Card className="mx-auto max-w-6xl overflow-hidden">
          {list.length === 0 ? (
            <EmptyState icon={<Cable />} title="No tunnels" action={<Button onClick={() => setDialog({ open: true, editing: null })}>Create a tunnel</Button>}>
              Forward a database port, expose a local service on a server, or start a SOCKS proxy through any saved SSH session.
            </EmptyState>
          ) : (
            <table className="w-full text-left">
              <thead className="border-b border-border text-[0.78rem] tracking-wide text-muted uppercase">
                <tr>
                  <th className="px-4 py-2 font-medium">Tunnel</th>
                  <th className="px-2 py-2 font-medium">Type</th>
                  <th className="px-2 py-2 font-medium">Route</th>
                  <th className="px-2 py-2 font-medium">Server</th>
                  <th className="px-2 py-2 font-medium">Status</th>
                  <th className="w-[150px]" />
                </tr>
              </thead>
              <tbody>
                {list.map((t) => {
                  const st = statuses[t.id];
                  const active = st?.state === "running" || st?.state === "starting";
                  return (
                    <tr key={t.id} className="border-b border-border/60 last:border-0 hover:bg-hover" data-testid="tunnel-row">
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-fg">{t.name}</div>
                        <div className="text-[0.78rem] text-muted">
                          created {formatRelative(t.createdAt)}
                          {t.autoStart && " · auto-start"}
                        </div>
                      </td>
                      <td className="px-2">
                        <Badge color={t.kind === "dynamic" ? "var(--color-warning)" : t.kind === "remote" ? "var(--color-success)" : "var(--color-accent)"}>
                          {KIND_LABEL[t.kind]}
                        </Badge>
                      </td>
                      <td className="px-2 font-mono text-[0.82rem] text-fg-2">
                        <span className="inline-flex items-center gap-1.5">
                          {t.kind === "remote" ? "server" : "local"}:{t.bindAddress}:{st?.boundPort ?? t.bindPort}
                          {t.kind !== "dynamic" && (
                            <>
                              <ArrowRight className="size-3.5 text-muted" />
                              {t.targetHost}:{t.targetPort}
                            </>
                          )}
                        </span>
                      </td>
                      <td className="px-2 text-fg-2">{sessionName.get(t.sessionId) ?? "—"}</td>
                      <td className="px-2">
                        <div className="flex items-center gap-2">
                          <StatusDot state={stateDot(st)} />
                          <span className="text-fg-2 capitalize">{st?.state ?? "stopped"}</span>
                          {st?.state === "running" && <span className="text-[0.78rem] text-muted">{st.activeConnections} active</span>}
                        </div>
                        {st?.state === "error" && st.error && <div className="max-w-[260px] truncate text-[0.78rem] text-error" title={st.error}>{st.error}</div>}
                      </td>
                      <td className="px-3 text-right whitespace-nowrap">
                        {active ? (
                          <>
                            <Button size="icon" variant="ghost" aria-label={`Restart ${t.name}`} onClick={async () => { await api.stopTunnel(t.id); await startTunnel(t); }}>
                              <RotateCcw />
                            </Button>
                            <Button size="icon" variant="ghost" aria-label={`Stop ${t.name}`} onClick={() => api.stopTunnel(t.id)}>
                              <Square />
                            </Button>
                          </>
                        ) : (
                          <Button size="icon" variant="ghost" aria-label={`Start ${t.name}`} onClick={() => startTunnel(t)}>
                            <Play className="text-success" />
                          </Button>
                        )}
                        <Button size="icon" variant="ghost" aria-label={`Edit ${t.name}`} onClick={() => setDialog({ open: true, editing: t })}>
                          <Pencil />
                        </Button>
                        <Button size="icon" variant="ghost" aria-label={`Delete ${t.name}`} onClick={() => remove(t)}>
                          <Trash2 />
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Card>
      </div>
      <TunnelDialog open={dialog.open} editing={dialog.editing} onClose={() => setDialog({ open: false, editing: null })} />
    </div>
  );
}
