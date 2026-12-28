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
import { t as tt, useT, type MessageKey } from "@/lib/i18n";
import type { Tunnel, TunnelInput, TunnelKind, TunnelStatus } from "@/types";

// "dynamic" shows the protocol token "SOCKS5" verbatim (not translated).
const KIND_LABEL: Record<Exclude<TunnelKind, "dynamic">, MessageKey> = {
  local: "tunnels.kindLocal",
  remote: "tunnels.kindRemote",
};

const STATE_LABEL: Record<string, MessageKey> = {
  running: "tunnels.stateRunning",
  starting: "tunnels.stateStarting",
  reconnecting: "tunnels.stateReconnecting",
  error: "tunnels.stateError",
  stopped: "tunnels.stateStopped",
};

export function validateTunnel(t: TunnelInput): string | null {
  if (!t.name.trim()) return tt("tunnels.errName");
  if (!t.sessionId) return tt("tunnels.errSession");
  if (!t.bindAddress.trim()) return tt("tunnels.errBindAddr");
  if (!Number.isInteger(t.bindPort) || t.bindPort < 0 || t.bindPort > 65535) return tt("tunnels.errBindPort");
  if (t.kind !== "remote" && t.bindPort === 0) return tt("tunnels.errLocalPort");
  if (t.kind !== "dynamic") {
    if (!t.targetHost?.trim()) return tt("tunnels.errTargetHost");
    if (!t.targetPort || t.targetPort < 1 || t.targetPort > 65535) return tt("tunnels.errTargetPort");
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
  const t = useT();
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
      toast.success(editing ? t("tunnels.updated") : t("tunnels.created"));
      onClose();
    } catch (e) {
      toast.error(toAppError(e).message);
    }
  };

  const hint =
    form.kind === "local" ? t("tunnels.hintLocal") : form.kind === "remote" ? t("tunnels.hintRemote") : t("tunnels.hintDynamic");

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={editing ? t("tunnels.editTitle") : t("tunnels.newTitle")} description={hint} className="w-[520px]">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <DialogBody className="space-y-3">
            <div className="grid grid-cols-[1fr_140px] gap-3">
              <Field label={t("tunnels.name")} htmlFor="t-name">
                <Input id="t-name" autoFocus value={form.name} onChange={(e) => set("name", e.target.value)} placeholder={t("tunnels.namePlaceholder")} />
              </Field>
              <Field label={t("tunnels.type")} htmlFor="t-kind">
                <Select id="t-kind" value={form.kind} onChange={(e) => set("kind", e.target.value as TunnelKind)}>
                  <option value="local">{t("tunnels.typeLocal")}</option>
                  <option value="remote">{t("tunnels.typeRemote")}</option>
                  <option value="dynamic">{t("tunnels.typeDynamic")}</option>
                </Select>
              </Field>
            </div>
            <Field label={t("tunnels.throughSession")} htmlFor="t-session">
              <Select id="t-session" value={form.sessionId} onChange={(e) => set("sessionId", e.target.value)}>
                <option value="">{t("tunnels.selectPlaceholder")}</option>
                {ssh.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.username ? `${s.username}@` : ""}
                    {s.host})
                  </option>
                ))}
              </Select>
            </Field>
            <div className="grid grid-cols-[1fr_110px] gap-3">
              <Field label={form.kind === "remote" ? t("tunnels.remoteBind") : t("tunnels.localBind")} htmlFor="t-bind">
                <Input id="t-bind" value={form.bindAddress} onChange={(e) => set("bindAddress", e.target.value)} />
              </Field>
              <Field label={t("tunnels.port")} htmlFor="t-port">
                <Input id="t-port" type="number" min={0} max={65535} value={form.bindPort || ""} onChange={(e) => set("bindPort", Number(e.target.value) || 0)} />
              </Field>
            </div>
            {form.kind !== "dynamic" && (
              <div className="grid grid-cols-[1fr_110px] gap-3">
                <Field label={form.kind === "remote" ? t("tunnels.forwardTo") : t("tunnels.destination")} htmlFor="t-target">
                  <Input id="t-target" value={form.targetHost ?? ""} onChange={(e) => set("targetHost", e.target.value)} />
                </Field>
                <Field label={t("tunnels.port")} htmlFor="t-tport">
                  <Input id="t-tport" type="number" min={1} max={65535} value={form.targetPort ?? ""} onChange={(e) => set("targetPort", Number(e.target.value) || null)} />
                </Field>
              </div>
            )}
            {form.bindAddress.trim() !== "127.0.0.1" && form.bindAddress.trim() !== "localhost" && form.kind !== "remote" && (
              <p className="rounded border border-warning/40 bg-warning/10 px-3 py-2 text-[0.85rem] text-warning">
                {t("tunnels.bindWarning", { addr: form.bindAddress || t("tunnels.thisAddress") })}
              </p>
            )}
            <label className="flex items-center gap-2 text-fg-2">
              <Switch checked={form.autoStart} onCheckedChange={(v) => set("autoStart", v)} aria-label={t("tunnels.autoStartAria")} />
              {t("tunnels.autoStartLabel")}
            </label>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="submit">{editing ? t("common.save") : t("tunnels.createBtn")}</Button>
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
    case "reconnecting":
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
    toast.error(tt("tunnels.failed", { name: t.name }), { description: toAppError(e).message });
  }
}

export function TunnelsView() {
  const tr = useT();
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
    if (!(await confirmDialog({ title: tr("tunnels.deleteConfirmTitle", { name: t.name }), message: tr("tunnels.deleteConfirmMsg"), confirmLabel: tr("files.delete"), danger: true }))) return;
    await api.deleteTunnel(t.id).catch((e) => toast.error(toAppError(e).message));
    qc.invalidateQueries({ queryKey: qk.tunnels });
  };

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        icon={<Cable />}
        title={tr("tunnels.title")}
        description={tr("tunnels.summary", { configured: list.length, running })}
        actions={
          <Button onClick={() => setDialog({ open: true, editing: null })}>
            <Plus /> {tr("tunnels.newTunnel")}
          </Button>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <Card className="mx-auto max-w-6xl overflow-hidden">
          {list.length === 0 ? (
            <EmptyState icon={<Cable />} title={tr("tunnels.emptyTitle")} action={<Button onClick={() => setDialog({ open: true, editing: null })}>{tr("tunnels.createOne")}</Button>}>
              {tr("tunnels.emptyDesc")}
            </EmptyState>
          ) : (
            <table className="w-full text-left">
              <thead className="border-b border-border text-[0.78rem] tracking-wide text-muted uppercase">
                <tr>
                  <th className="px-4 py-2 font-medium">{tr("tunnels.colTunnel")}</th>
                  <th className="px-2 py-2 font-medium">{tr("tunnels.colType")}</th>
                  <th className="px-2 py-2 font-medium">{tr("tunnels.colRoute")}</th>
                  <th className="px-2 py-2 font-medium">{tr("tunnels.colServer")}</th>
                  <th className="px-2 py-2 font-medium">{tr("tunnels.colStatus")}</th>
                  <th className="w-[150px]" />
                </tr>
              </thead>
              <tbody>
                {list.map((t) => {
                  const st = statuses[t.id];
                  const active = st?.state === "running" || st?.state === "starting" || st?.state === "reconnecting";
                  return (
                    <tr key={t.id} className="border-b border-border/60 last:border-0 hover:bg-hover" data-testid="tunnel-row">
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-fg">{t.name}</div>
                        <div className="text-[0.78rem] text-muted">
                          {tr("tunnels.createdRel", { rel: formatRelative(t.createdAt) })}
                          {t.autoStart && tr("tunnels.autoStartTag")}
                        </div>
                      </td>
                      <td className="px-2">
                        <Badge color={t.kind === "dynamic" ? "var(--color-warning)" : t.kind === "remote" ? "var(--color-success)" : "var(--color-accent)"}>
                          {t.kind === "dynamic" ? "SOCKS5" : tr(KIND_LABEL[t.kind])}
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
                          <span className="text-fg-2">{tr(STATE_LABEL[st?.state ?? "stopped"] ?? "tunnels.stateStopped")}</span>
                          {st?.state === "running" && <span className="text-[0.78rem] text-muted">{tr("tunnels.activeConns", { count: st.activeConnections })}</span>}
                        </div>
                        {st?.state === "reconnecting" && st.error && (
                          <div className="max-w-[260px] truncate text-[0.78rem] text-warning" title={st.error}>{st.error}</div>
                        )}
                        {st?.state === "error" && st.error && <div className="max-w-[260px] truncate text-[0.78rem] text-error" title={st.error}>{st.error}</div>}
                      </td>
                      <td className="px-3 text-right whitespace-nowrap">
                        {active ? (
                          <>
                            <Button size="icon" variant="ghost" aria-label={tr("tunnels.restart", { name: t.name })} onClick={async () => { await api.stopTunnel(t.id); await startTunnel(t); }}>
                              <RotateCcw />
                            </Button>
                            <Button size="icon" variant="ghost" aria-label={tr("tunnels.stop", { name: t.name })} onClick={() => api.stopTunnel(t.id)}>
                              <Square />
                            </Button>
                          </>
                        ) : (
                          <Button size="icon" variant="ghost" aria-label={tr("tunnels.start", { name: t.name })} onClick={() => startTunnel(t)}>
                            <Play className="text-success" />
                          </Button>
                        )}
                        <Button size="icon" variant="ghost" aria-label={tr("tunnels.edit", { name: t.name })} onClick={() => setDialog({ open: true, editing: t })}>
                          <Pencil />
                        </Button>
                        <Button size="icon" variant="ghost" aria-label={tr("tunnels.deleteAria", { name: t.name })} onClick={() => remove(t)}>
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
