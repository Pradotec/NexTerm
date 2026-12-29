import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronUp, FolderOpen, Plus, Plug, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { Switch } from "@/components/ui/misc";
import { useUi } from "@/stores/ui";
import { useSettings } from "@/stores/settings";
import { useCreateSession, useCredentials, useSshKeys, useFolders, useSessions, useShells, useUpdateSession } from "@/hooks/useData";
import { ENVIRONMENTS, PROTOCOLS, defaultPort, emptySessionInput, folderPath, sessionToInput } from "@/lib/sessions";
import { pickFile } from "@/lib/dialogs";
import { api } from "@/lib/ipc";
import { errorMessage, toAppError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { TriggersEditor } from "@/features/terminal/TriggersEditor";
import type { AuthMethod, JumpHop, Session, SessionInput } from "@/types";
import { t as tt, useT, type MessageKey } from "@/lib/i18n";

const INLINE = "__inline__";

/** Ordered ProxyJump chain editor: each hop is a saved SSH session or inline
 *  host/user/port. Hops can be added, removed and reordered. */
function JumpChainEditor({
  hops,
  candidates,
  onChange,
  t,
}: {
  hops: JumpHop[];
  candidates: Session[];
  onChange: (hops: JumpHop[]) => void;
  t: (key: MessageKey, vars?: Record<string, string | number>) => string;
}) {
  const update = (i: number, patch: Partial<JumpHop>) =>
    onChange(hops.map((h, j) => (j === i ? { ...h, ...patch } : h)));
  const remove = (i: number) => onChange(hops.filter((_, j) => j !== i));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= hops.length) return;
    const next = hops.slice();
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };
  const add = () => onChange([...hops, { sessionId: candidates[0]?.id ?? "" }]);

  return (
    <Field label={t("editor.jumpChain")} hint={t("editor.jumpChainHint")}>
      <div className="space-y-2">
        {hops.map((hop, i) => {
          const inline = !hop.sessionId;
          return (
            <div key={i} className="rounded-md border border-border bg-bg2/40 p-2 space-y-2">
              <div className="flex items-center gap-2">
                <span className="w-5 shrink-0 text-center text-[0.8rem] text-muted" aria-hidden>
                  {i + 1}
                </span>
                <Select
                  aria-label={t("editor.jumpHopKind", { n: i + 1 })}
                  className="flex-1"
                  value={inline ? INLINE : (hop.sessionId ?? "")}
                  onChange={(e) =>
                    e.target.value === INLINE
                      ? update(i, { sessionId: null })
                      : update(i, { sessionId: e.target.value, host: null, port: null, username: null })
                  }
                >
                  {candidates.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                  <option value={INLINE}>{t("editor.jumpInline")}</option>
                </Select>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t("editor.jumpHopUp")}
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                >
                  <ChevronUp />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t("editor.jumpHopDown")}
                  disabled={i === hops.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ChevronDown />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t("editor.jumpHopRemove")}
                  onClick={() => remove(i)}
                >
                  <Trash2 />
                </Button>
              </div>
              {inline && (
                <div className="grid grid-cols-[1fr_5rem_1fr] gap-2 pl-7">
                  <Input
                    aria-label={t("editor.jumpHopHost")}
                    placeholder={t("editor.jumpHopHost")}
                    value={hop.host ?? ""}
                    onChange={(e) => update(i, { host: e.target.value || null })}
                  />
                  <Input
                    aria-label={t("editor.jumpHopPort")}
                    type="number"
                    min={1}
                    max={65535}
                    placeholder="22"
                    value={hop.port ?? ""}
                    onChange={(e) => update(i, { port: e.target.value ? Number(e.target.value) : null })}
                  />
                  <Input
                    aria-label={t("editor.jumpHopUser")}
                    placeholder={t("editor.jumpHopUser")}
                    value={hop.username ?? ""}
                    onChange={(e) => update(i, { username: e.target.value || null })}
                  />
                </div>
              )}
            </div>
          );
        })}
        <Button type="button" variant="outline" size="sm" onClick={add}>
          <Plus /> {t("editor.jumpAddHop")}
        </Button>
      </div>
    </Field>
  );
}

const AUTH_METHODS: { value: AuthMethod; labelKey: MessageKey }[] = [
  { value: "password", labelKey: "editor.auth.password" },
  { value: "key", labelKey: "editor.auth.key" },
  { value: "agent", labelKey: "editor.auth.agent" },
  { value: "keyboard_interactive", labelKey: "editor.auth.keyboard" },
  { value: "none", labelKey: "editor.auth.none" },
];

const SWATCHES = ["#5B9CF5", "#36B879", "#E5AD4E", "#E45C68", "#A57CF0", "#4CC2D1", "#F08A5D"];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="text-[0.78rem] font-semibold tracking-wider text-muted uppercase">{title}</h3>
      {children}
    </section>
  );
}

export function validateSessionInput(v: SessionInput): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!v.name.trim()) errors.name = tt("editor.err.nameRequired");
  if (v.protocol !== "local" && v.protocol !== "serial") {
    if (!v.host.trim()) errors.host = tt("editor.err.hostRequired");
    else if (!/^[A-Za-z0-9._:\-[\]]+$/.test(v.host.trim())) errors.host = tt("editor.err.hostInvalid");
  }
  if (v.port !== null && (v.port < 1 || v.port > 65535)) errors.port = tt("editor.err.portRange");
  if (v.protocol === "ssh" && v.authMethod === "key" && !v.privateKeyPath?.trim() && !v.sshKeyId) errors.privateKeyPath = tt("editor.err.keyRequired");
  if (v.protocol === "serial" && !v.options.serialPort?.trim()) errors.serialPort = tt("editor.err.serialRequired");
  if (v.username && /\s/.test(v.username)) errors.username = tt("editor.err.usernameSpaces");
  return errors;
}

export function SessionEditor() {
  const t = useT();
  const editor = useUi((s) => s.editor);
  const close = () => useUi.getState().openEditor(null);
  const sessions = useSessions();
  const folders = useFolders();
  const credentials = useCredentials();
  const sshKeys = useSshKeys();
  const shells = useShells();
  const settings = useSettings((s) => s.values);
  const create = useCreateSession();
  const update = useUpdateSession();
  const editing = editor?.mode === "edit" ? sessions.data?.find((s) => s.id === editor.id) : undefined;

  const initial = useMemo<SessionInput>(() => {
    if (editing) return sessionToInput(editing);
    const proto = (editor?.mode === "new" && (editor.protocol as SessionInput["protocol"])) || "ssh";
    return emptySessionInput({
      protocol: proto,
      folderId: editor?.mode === "new" ? (editor.folderId ?? null) : null,
      authMethod: settings["connections.defaultAuth"],
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, editing?.id]);

  const [v, setV] = useState<SessionInput>(initial);
  const [tagText, setTagText] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    setV(initial);
    setTagText(initial.tags.join(", "));
    setErrors({});
  }, [initial]);

  const set = <K extends keyof SessionInput>(k: K, val: SessionInput[K]) => setV((p) => ({ ...p, [k]: val }));
  const setOpt = (patch: Partial<SessionInput["options"]>) => setV((p) => ({ ...p, options: { ...p.options, ...patch } }));

  const serialPorts = useQuery({ queryKey: ["serial-ports"], queryFn: api.listSerialPorts, enabled: v.protocol === "serial", staleTime: 10_000 });
  const isNet = v.protocol !== "local" && v.protocol !== "serial" && v.protocol !== "s3";
  const isSsh = v.protocol === "ssh" || v.protocol === "sftp";
  // Sessions that can be mounted as a real OS drive (rclone-backed).
  const isMountable = v.protocol === "ssh" || v.protocol === "sftp" || v.protocol === "s3";
  const isWindows = typeof navigator !== "undefined" && navigator.platform.startsWith("Win");
  // Protocols that open an interactive terminal whose output can be logged.
  const isTerminal = v.protocol === "ssh" || v.protocol === "local" || v.protocol === "telnet" || v.protocol === "rlogin" || v.protocol === "serial";
  const protoMeta = PROTOCOLS.find((p) => p.value === v.protocol);
  const env = v.options.env ?? [];

  const buildInput = (): SessionInput => {
    const input: SessionInput = {
      ...v,
      tags: tagText.split(",").map((t) => t.trim()).filter(Boolean),
      port: v.port === defaultPort(v.protocol) ? null : v.port,
    };
    // Path-style addressing defaults ON for S3 (needed by most non-AWS providers);
    // persist that default so a saved session matches what the editor shows.
    if (input.protocol === "s3" && input.options.pathStyle === undefined) {
      input.options = { ...input.options, pathStyle: true };
    }
    return input;
  };

  const save = async () => {
    const input = buildInput();
    const errs = validateSessionInput(input);
    setErrors(errs);
    if (Object.keys(errs).length) return;
    try {
      if (editing) await update.mutateAsync({ id: editing.id, input });
      else await create.mutateAsync(input);
      toast.success(editing ? t("editor.toast.updated") : t("editor.toast.created"));
      close();
    } catch {
      /* toast already shown */
    }
  };

  const testConnection = async () => {
    if (!editing) return;
    setTesting(true);
    try {
      const r = await api.testSshConnection(editing.id, null);
      toast.success(t("editor.toast.connectedIn", { ms: r.elapsedMs }), { description: r.remoteInfo ?? undefined });
    } catch (e) {
      const err = toAppError(e);
      toast.error(
        err.kind === "host_key_unknown"
          ? t("editor.toast.hostKeyUnknown")
          : err.kind === "auth_required"
            ? t("editor.toast.authRequired")
            : errorMessage(e),
      );
    } finally {
      setTesting(false);
    }
  };

  const jumpCandidates = (sessions.data ?? []).filter((s) => s.protocol === "ssh" && s.id !== editing?.id);

  // Display the legacy single bastion as a one-hop chain; editing migrates it
  // to `jumpChain` (the backend still reads both, so nothing regresses).
  const jumpChain: JumpHop[] =
    v.options.jumpChain && v.options.jumpChain.length
      ? v.options.jumpChain
      : v.options.jumpHost?.sessionId
        ? [{ sessionId: v.options.jumpHost.sessionId }]
        : [];
  const setChain = (hops: JumpHop[]) => setOpt({ jumpChain: hops.length ? hops : null, jumpHost: null });

  return (
    <Dialog open={!!editor} onOpenChange={(o) => !o && close()}>
      <DialogContent
        title={editing ? t("editor.editTitle", { name: editing.name }) : t("editor.newTitle")}
        description={editing ? undefined : t("editor.newDescription")}
        className="w-[680px]"
      >
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <DialogBody className="space-y-6">
            <Section title={t("editor.sectionConnection")}>
              <div className="grid grid-cols-[1fr_180px] gap-3">
                <Field label={t("editor.name")} htmlFor="s-name" error={errors.name}>
                  <Input id="s-name" autoFocus value={v.name} onChange={(e) => set("name", e.target.value)} placeholder={t("editor.namePlaceholder")} />
                </Field>
                <Field label={t("editor.type")} htmlFor="s-proto" hint={protoMeta && !protoMeta.available ? t("editor.typeUnavailable") : undefined}>
                  <Select
                    id="s-proto"
                    value={v.protocol}
                    onChange={(e) => {
                      const p = e.target.value as SessionInput["protocol"];
                      setV((prev) => ({ ...prev, protocol: p, port: null, authMethod: p === "local" ? "none" : prev.authMethod === "none" ? "password" : prev.authMethod }));
                    }}
                  >
                    {PROTOCOLS.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.value === "local" ? t("protocol.local") : p.label}
                        {p.available ? "" : t("editor.comingSoon")}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>

              {isNet && (
                <div className="grid grid-cols-[1fr_100px_1fr] gap-3">
                  <Field label={t("editor.host")} htmlFor="s-host" error={errors.host}>
                    <Input id="s-host" value={v.host} onChange={(e) => set("host", e.target.value)} placeholder={t("editor.hostPlaceholder")} />
                  </Field>
                  <Field label={t("editor.port")} htmlFor="s-port" error={errors.port}>
                    <Input
                      id="s-port"
                      type="number"
                      min={1}
                      max={65535}
                      value={v.port ?? ""}
                      placeholder={String(defaultPort(v.protocol) ?? "")}
                      onChange={(e) => set("port", e.target.value ? Number(e.target.value) : null)}
                    />
                  </Field>
                  <Field label={t("editor.username")} htmlFor="s-user" error={errors.username}>
                    <Input id="s-user" value={v.username ?? ""} onChange={(e) => set("username", e.target.value)} placeholder="root" />
                  </Field>
                </div>
              )}

              {v.protocol === "local" && (
                <div className="grid grid-cols-2 gap-3">
                  <Field label={t("editor.shell")} htmlFor="s-shell" hint={t("editor.shellHint")}>
                    <Select id="s-shell" value={v.options.shell ?? ""} onChange={(e) => setOpt({ shell: e.target.value || null })}>
                      <option value="">{t("common.default")}</option>
                      {(shells.data ?? []).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={t("editor.workingDirectory")} htmlFor="s-cwd">
                    <Input id="s-cwd" value={v.options.workingDirectory ?? ""} onChange={(e) => setOpt({ workingDirectory: e.target.value || null })} placeholder={t("editor.workingDirectoryPlaceholder")} />
                  </Field>
                </div>
              )}
            </Section>

            {isSsh && (
              <Section title={t("editor.sectionAuth")}>
                <div className="grid grid-cols-2 gap-3">
                  <Field label={t("editor.method")} htmlFor="s-auth">
                    <Select id="s-auth" value={v.authMethod} onChange={(e) => set("authMethod", e.target.value as AuthMethod)}>
                      {AUTH_METHODS.map((m) => (
                        <option key={m.value} value={m.value}>
                          {t(m.labelKey)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  {(v.authMethod === "password" || v.authMethod === "keyboard_interactive" || v.authMethod === "key") && (
                    <Field
                      label={v.authMethod === "key" ? t("editor.passphraseVault") : t("editor.passwordVault")}
                      htmlFor="s-cred"
                      hint={t("editor.credHint")}
                    >
                      <Select id="s-cred" value={v.credentialId ?? ""} onChange={(e) => set("credentialId", e.target.value || null)}>
                        <option value="">{t("editor.askWhenConnecting")}</option>
                        {(credentials.data ?? []).map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                            {c.username ? ` (${c.username})` : ""}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  )}
                </div>
                {v.authMethod === "key" && (
                  <Field label={t("editor.sshKey")} htmlFor="s-keyid" hint={t("editor.sshKeyHint")}>
                    <Select id="s-keyid" value={v.sshKeyId ?? ""} onChange={(e) => set("sshKeyId", e.target.value || null)}>
                      <option value="">{t("editor.useKeyFilePath")}</option>
                      {(sshKeys.data ?? []).map((k) => (
                        <option key={k.id} value={k.id}>
                          {k.name} ({k.keyType})
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
                {v.authMethod === "key" && !v.sshKeyId && (
                  <Field label={t("editor.privateKeyFile")} htmlFor="s-key" error={errors.privateKeyPath}>
                    <div className="flex gap-2">
                      <Input id="s-key" value={v.privateKeyPath ?? ""} onChange={(e) => set("privateKeyPath", e.target.value || null)} placeholder="~/.ssh/id_ed25519" />
                      <Button
                        variant="secondary"
                        onClick={async () => {
                          const p = await pickFile(t("editor.selectPrivateKey"));
                          if (p) set("privateKeyPath", p);
                        }}
                      >
                        <FolderOpen /> {t("common.browse")}
                      </Button>
                    </div>
                  </Field>
                )}
                <JumpChainEditor t={t} hops={jumpChain} candidates={jumpCandidates} onChange={setChain} />
                <Field label={t("editor.terminalType")} htmlFor="s-term">
                  <Input
                    id="s-term"
                    value={v.options.terminalType ?? ""}
                    placeholder={settings["terminal.defaultTerminalType"]}
                    onChange={(e) => setOpt({ terminalType: e.target.value || null })}
                  />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label={t("editor.connectTimeout")} htmlFor="s-timeout">
                    <Input
                      id="s-timeout"
                      type="number"
                      min={1}
                      max={600}
                      value={v.options.connectTimeoutSecs ?? ""}
                      placeholder={String(settings["connections.timeoutSecs"])}
                      onChange={(e) => setOpt({ connectTimeoutSecs: e.target.value ? Number(e.target.value) : null })}
                    />
                  </Field>
                  <Field label={t("editor.keepalive")} htmlFor="s-keepalive">
                    <Input
                      id="s-keepalive"
                      type="number"
                      min={0}
                      max={3600}
                      value={v.options.keepaliveSecs ?? ""}
                      placeholder={String(settings["connections.keepaliveSecs"])}
                      onChange={(e) => setOpt({ keepaliveSecs: e.target.value === "" ? null : Number(e.target.value) })}
                    />
                  </Field>
                </div>
                <Field label={t("editor.startupCommand")} htmlFor="s-startup" hint={t("editor.startupCommandHint")}>
                  <Input id="s-startup" className="font-mono" value={v.options.startupCommand ?? ""} onChange={(e) => setOpt({ startupCommand: e.target.value || null })} placeholder={t("editor.startupCommandPlaceholder")} />
                </Field>
                <label className="flex items-start gap-3 py-1">
                  <Switch
                    checked={!!v.options.agentForwarding}
                    onCheckedChange={(x) => setOpt({ agentForwarding: x })}
                    aria-label={t("editor.agentForwarding")}
                  />
                  <span>
                    <span className="text-fg">{t("editor.agentForwarding")}</span>
                    <span className="block text-[0.82rem] text-muted">
                      {t("editor.agentForwardingDesc")}
                    </span>
                  </span>
                </label>
                <label className="flex items-start gap-3 py-1">
                  <Switch
                    checked={!!v.options.compression}
                    onCheckedChange={(x) => setOpt({ compression: x })}
                    aria-label={t("editor.compression")}
                  />
                  <span>
                    <span className="text-fg">{t("editor.compression")}</span>
                    <span className="block text-[0.82rem] text-muted">{t("editor.compressionDesc")}</span>
                  </span>
                </label>
                {v.protocol === "ssh" && (
                  <>
                    <label className="flex items-start gap-3 py-1">
                      <Switch
                        checked={!!v.options.x11Forwarding}
                        onCheckedChange={(x) => setOpt({ x11Forwarding: x })}
                        aria-label={t("editor.x11")}
                        disabled={!!v.options.mosh}
                      />
                      <span>
                        <span className="text-fg">{t("editor.x11")}</span>
                        <span className="block text-[0.82rem] text-muted">
                          {t("editor.x11Desc")}
                        </span>
                      </span>
                    </label>
                    {v.options.x11Forwarding && !v.options.mosh && (
                      <Field label={t("editor.x11Display")} htmlFor="s-x11-display" hint={t("editor.x11DisplayHint")}>
                        <Input
                          id="s-x11-display"
                          className="font-mono"
                          value={v.options.x11Display ?? ""}
                          onChange={(e) => setOpt({ x11Display: e.target.value || null })}
                          placeholder="localhost:0.0"
                        />
                      </Field>
                    )}
                    <label className="flex items-start gap-3 py-1">
                      <Switch checked={!!v.options.mosh} onCheckedChange={(x) => setOpt({ mosh: x })} aria-label={t("editor.mosh")} />
                      <span>
                        <span className="text-fg">{t("editor.mosh")}</span>
                        <span className="block text-[0.82rem] text-muted">
                          {t("editor.moshDesc")}
                        </span>
                      </span>
                    </label>
                  </>
                )}
              </Section>
            )}

            {v.protocol === "serial" && (
              <Section title={t("editor.sectionSerial")}>
                <div className="grid grid-cols-2 gap-3">
                  <Field label={t("editor.serialPort")} htmlFor="s-serial" error={errors.serialPort} hint={serialPorts.data?.length ? undefined : t("editor.serialPortHint")}>
                    <Input id="s-serial" list="nx-serial-ports" value={v.options.serialPort ?? ""} onChange={(e) => setOpt({ serialPort: e.target.value || null })} placeholder={navigator.platform.startsWith("Win") ? "COM3" : "/dev/ttyUSB0"} />
                    <datalist id="nx-serial-ports">
                      {(serialPorts.data ?? []).map((p) => (
                        <option key={p.name} value={p.name}>
                          {p.description ?? ""}
                        </option>
                      ))}
                    </datalist>
                  </Field>
                  <Field label={t("editor.baudRate")} htmlFor="s-baud">
                    <Select id="s-baud" value={v.options.baudRate ?? 115200} onChange={(e) => setOpt({ baudRate: Number(e.target.value) })}>
                      {[300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600].map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
              </Section>
            )}

            {v.protocol === "telnet" && (
              <Section title={t("editor.sectionTelnet")}>
                <p className="rounded border border-warning/40 bg-warning/10 px-3 py-2 text-[0.85rem] text-warning">
                  {t("editor.telnetWarning")}
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <Field label={t("editor.throughBastion")} htmlFor="s-tn-jump">
                    <Select id="s-tn-jump" value={v.options.jumpHost?.sessionId ?? ""} onChange={(e) => setOpt({ jumpHost: e.target.value ? { sessionId: e.target.value } : null })}>
                      <option value="">{t("editor.directConnection")}</option>
                      {jumpCandidates.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={t("editor.terminalType")} htmlFor="s-tn-term">
                    <Input id="s-tn-term" value={v.options.terminalType ?? ""} placeholder="xterm-256color" onChange={(e) => setOpt({ terminalType: e.target.value || null })} />
                  </Field>
                </div>
              </Section>
            )}

            {v.protocol === "rlogin" && (
              <Section title={t("editor.sectionRlogin")}>
                <p className="rounded border border-warning/40 bg-warning/10 px-3 py-2 text-[0.85rem] text-warning">
                  {t("editor.rloginWarning")}
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <Field label={t("editor.throughBastion")} htmlFor="s-rl-jump">
                    <Select id="s-rl-jump" value={v.options.jumpHost?.sessionId ?? ""} onChange={(e) => setOpt({ jumpHost: e.target.value ? { sessionId: e.target.value } : null })}>
                      <option value="">{t("editor.directConnection")}</option>
                      {jumpCandidates.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={t("editor.terminalType")} htmlFor="s-rl-term">
                    <Input id="s-rl-term" value={v.options.terminalType ?? ""} placeholder="xterm-256color" onChange={(e) => setOpt({ terminalType: e.target.value || null })} />
                  </Field>
                </div>
              </Section>
            )}

            {v.protocol === "ftp" && (
              <Section title={t("editor.sectionFtp")}>
                {!v.options.ftps && (
                  <p className="rounded border border-warning/40 bg-warning/10 px-3 py-2 text-[0.85rem] text-warning">
                    {t("editor.ftpWarning")}
                  </p>
                )}
                <label className="flex items-start gap-3 py-1">
                  <Switch
                    checked={!!v.options.ftps}
                    onCheckedChange={(x) => setOpt({ ftps: x })}
                    aria-label={t("editor.ftps")}
                  />
                  <span>
                    <span className="text-fg">{t("editor.ftps")}</span>
                    <span className="block text-[0.82rem] text-muted">
                      {t("editor.ftpsDesc")}
                    </span>
                  </span>
                </label>
                <Field
                  label={t("editor.passwordVault")}
                  htmlFor="s-ftp-cred"
                  hint={t("editor.ftpCredHint")}
                >
                  <Select id="s-ftp-cred" value={v.credentialId ?? ""} onChange={(e) => set("credentialId", e.target.value || null)}>
                    <option value="">{t("editor.askWhenConnecting")}</option>
                    {(credentials.data ?? []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                        {c.username ? ` (${c.username})` : ""}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label={t("editor.connectTimeout")} htmlFor="s-ftp-timeout">
                  <Input
                    id="s-ftp-timeout"
                    type="number"
                    min={1}
                    max={600}
                    className="max-w-[160px]"
                    value={v.options.connectTimeoutSecs ?? ""}
                    placeholder="15"
                    onChange={(e) => setOpt({ connectTimeoutSecs: e.target.value ? Number(e.target.value) : null })}
                  />
                </Field>
              </Section>
            )}

            {v.protocol === "s3" && (
              <Section title={t("editor.sectionS3")}>
                <div className="grid grid-cols-[1fr_180px] gap-3">
                  <Field label={t("editor.s3Endpoint")} htmlFor="s-s3-endpoint" hint={t("editor.s3EndpointHint")}>
                    <Input
                      id="s-s3-endpoint"
                      value={v.options.endpoint ?? ""}
                      onChange={(e) => setOpt({ endpoint: e.target.value || null })}
                      placeholder="https://s3.amazonaws.com or your provider"
                    />
                  </Field>
                  <Field label={t("editor.s3Region")} htmlFor="s-s3-region">
                    <Input
                      id="s-s3-region"
                      value={v.options.region ?? ""}
                      onChange={(e) => setOpt({ region: e.target.value || null })}
                      placeholder="us-east-1"
                    />
                  </Field>
                </div>
                <Field label={t("editor.s3Bucket")} htmlFor="s-s3-bucket" hint={t("editor.s3BucketHint")}>
                  <Input
                    id="s-s3-bucket"
                    value={v.options.bucket ?? ""}
                    onChange={(e) => setOpt({ bucket: e.target.value || null })}
                    placeholder={t("editor.s3BucketPlaceholder")}
                  />
                </Field>
                <label className="flex items-start gap-3 py-1">
                  <Switch
                    checked={v.options.pathStyle ?? true}
                    onCheckedChange={(x) => setOpt({ pathStyle: x })}
                    aria-label={t("editor.s3PathStyle")}
                  />
                  <span>
                    <span className="text-fg">{t("editor.s3PathStyle")}</span>
                    <span className="block text-[0.82rem] text-muted">{t("editor.s3PathStyleDesc")}</span>
                  </span>
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <Field label={t("editor.s3AccessKey")} htmlFor="s-s3-user" error={errors.username}>
                    <Input
                      id="s-s3-user"
                      className="font-mono"
                      value={v.username ?? ""}
                      onChange={(e) => set("username", e.target.value)}
                      placeholder="AKIA…"
                    />
                  </Field>
                  <Field label={t("editor.s3SecretKey")} htmlFor="s-s3-cred" hint={t("editor.s3SecretHint")}>
                    <Select id="s-s3-cred" value={v.credentialId ?? ""} onChange={(e) => set("credentialId", e.target.value || null)}>
                      <option value="">{t("editor.askWhenConnecting")}</option>
                      {(credentials.data ?? []).map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                          {c.username ? ` (${c.username})` : ""}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
                <Field label={t("editor.connectTimeout")} htmlFor="s-s3-timeout">
                  <Input
                    id="s-s3-timeout"
                    type="number"
                    min={1}
                    max={600}
                    className="max-w-[160px]"
                    value={v.options.connectTimeoutSecs ?? ""}
                    placeholder="15"
                    onChange={(e) => setOpt({ connectTimeoutSecs: e.target.value ? Number(e.target.value) : null })}
                  />
                </Field>
              </Section>
            )}

            {(v.protocol === "rdp" || v.protocol === "vnc") && (
              <Section title={t("editor.sectionRemoteDesktop")}>
                <div className="grid grid-cols-2 gap-3">
                  <Field label={t("editor.passwordVault")} htmlFor="s-rd-cred" hint={t("editor.credHint")}>
                    <Select id="s-rd-cred" value={v.credentialId ?? ""} onChange={(e) => set("credentialId", e.target.value || null)}>
                      <option value="">{t("editor.askWhenConnecting")}</option>
                      {(credentials.data ?? []).map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                          {c.username ? ` (${c.username})` : ""}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={t("editor.throughBastion")} htmlFor="s-rd-jump" hint={t("editor.rdpBastionHint")}>
                    <Select
                      id="s-rd-jump"
                      value={v.options.jumpHost?.sessionId ?? ""}
                      onChange={(e) => setOpt({ jumpHost: e.target.value ? { sessionId: e.target.value } : null })}
                    >
                      <option value="">{t("editor.directConnection")}</option>
                      {jumpCandidates.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
                {v.protocol === "rdp" && (
                  <div className="grid grid-cols-2 gap-3">
                    <Field label={t("editor.domain")} htmlFor="s-domain">
                      <Input id="s-domain" value={v.options.domain ?? ""} onChange={(e) => setOpt({ domain: e.target.value || null })} placeholder="CORP" />
                    </Field>
                    <Field label={t("editor.resolution")} htmlFor="s-res" hint={t("editor.resolutionHint")}>
                      <Input id="s-res" value={v.options.resolution ?? ""} onChange={(e) => setOpt({ resolution: e.target.value || null })} placeholder="1920x1080" />
                    </Field>
                  </div>
                )}
                <Field label={t("editor.connectTimeout")} htmlFor="s-rd-timeout">
                  <Input
                    id="s-rd-timeout"
                    type="number"
                    min={1}
                    max={600}
                    className="max-w-[160px]"
                    value={v.options.connectTimeoutSecs ?? ""}
                    placeholder="15"
                    onChange={(e) => setOpt({ connectTimeoutSecs: e.target.value ? Number(e.target.value) : null })}
                  />
                </Field>
              </Section>
            )}

            {isMountable && (
              <Section title={t("editor.sectionMount")}>
                <p className="text-[0.82rem] text-muted">{t("editor.mountHint")}</p>
                {isWindows ? (
                  <Field label={t("editor.mountDriveLetter")} htmlFor="s-mnt-letter" hint={t("editor.mountDriveLetterHint")}>
                    <Select
                      id="s-mnt-letter"
                      value={v.options.mountDriveLetter ?? ""}
                      onChange={(e) => setOpt({ mountDriveLetter: e.target.value || null })}
                    >
                      <option value="">{t("editor.mountAuto")}</option>
                      {"DEFGHIJKLMNOPQRSTUVWXYZ".split("").map((c) => (
                        <option key={c} value={c}>
                          {c}:
                        </option>
                      ))}
                    </Select>
                  </Field>
                ) : (
                  <Field label={t("editor.mountPath")} htmlFor="s-mnt-path" hint={t("editor.mountPathHint")}>
                    <Input
                      id="s-mnt-path"
                      className="font-mono"
                      value={v.options.mountPath ?? ""}
                      onChange={(e) => setOpt({ mountPath: e.target.value || null })}
                      placeholder={t("editor.mountPathPlaceholder")}
                    />
                  </Field>
                )}
                {isSsh && (
                  <>
                    <Field label={t("editor.mountRemotePath")} htmlFor="s-mnt-remote" hint={t("editor.mountRemotePathHint")}>
                      <Input
                        id="s-mnt-remote"
                        className="font-mono"
                        value={v.options.mountRemotePath ?? ""}
                        onChange={(e) => setOpt({ mountRemotePath: e.target.value || null })}
                        placeholder="/home/deploy"
                      />
                    </Field>
                    <div className="grid grid-cols-2 gap-3">
                      <Field label={t("editor.mountUser")} htmlFor="s-mnt-user" hint={t("editor.mountUserHint")}>
                        <Input
                          id="s-mnt-user"
                          className="font-mono"
                          value={v.options.mountUser ?? ""}
                          onChange={(e) => setOpt({ mountUser: e.target.value || null })}
                          placeholder={v.username ?? "deploy"}
                        />
                      </Field>
                      <Field label={t("editor.mountKey")} htmlFor="s-mnt-key" hint={t("editor.mountKeyHint")}>
                        <Select
                          id="s-mnt-key"
                          value={v.options.mountSshKeyId ?? ""}
                          onChange={(e) => setOpt({ mountSshKeyId: e.target.value || null })}
                        >
                          <option value="">{t("editor.mountKeyPassword")}</option>
                          {(sshKeys.data ?? []).map((k) => (
                            <option key={k.id} value={k.id}>
                              {k.name} ({k.keyType})
                            </option>
                          ))}
                        </Select>
                      </Field>
                    </div>
                  </>
                )}
                <label className="flex items-start gap-3 py-1">
                  <Switch
                    checked={!!v.options.mountAtStartup}
                    onCheckedChange={(x) => setOpt({ mountAtStartup: x })}
                    aria-label={t("editor.mountAtStartup")}
                  />
                  <span>
                    <span className="text-fg">{t("editor.mountAtStartup")}</span>
                    <span className="block text-[0.82rem] text-muted">{t("editor.mountAtStartupDesc")}</span>
                  </span>
                </label>
              </Section>
            )}

            {(isSsh || v.protocol === "local") && (
              <Section title={t("editor.sectionEnv")}>
                {env.map((ev, i) => (
                  <div key={i} className="flex gap-2">
                    <Input
                      aria-label={t("editor.varName")}
                      className="w-48 font-mono"
                      value={ev.name}
                      placeholder="NAME"
                      onChange={(e) => setOpt({ env: env.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })}
                    />
                    <Input
                      aria-label={t("editor.varValue")}
                      className="font-mono"
                      value={ev.value}
                      placeholder="value"
                      onChange={(e) => setOpt({ env: env.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })}
                    />
                    <Button variant="ghost" size="icon" aria-label={t("editor.removeVariable")} onClick={() => setOpt({ env: env.filter((_, j) => j !== i) })}>
                      <Trash2 />
                    </Button>
                  </div>
                ))}
                <Button variant="secondary" size="sm" onClick={() => setOpt({ env: [...env, { name: "", value: "" }] })}>
                  <Plus /> {t("editor.addVariable")}
                </Button>
                {isSsh && <p className="text-[0.8rem] text-muted">{t("editor.acceptEnvNote")}</p>}
              </Section>
            )}

            {isTerminal && (
              <Section title={t("editor.sectionLogging")}>
                <Field label={t("editor.logging")} htmlFor="s-logging" hint={t("editor.loggingHint")}>
                  <Select
                    id="s-logging"
                    value={v.options.logging ?? ""}
                    onChange={(e) => setOpt({ logging: (e.target.value || null) as SessionInput["options"]["logging"] })}
                  >
                    <option value="">{t("editor.loggingDefault")}</option>
                    <option value="off">{t("editor.loggingOff")}</option>
                    <option value="raw">{t("editor.loggingRaw")}</option>
                    <option value="clean">{t("editor.loggingClean")}</option>
                  </Select>
                </Field>
              </Section>
            )}

            {isTerminal && (
              <Section title={t("editor.sectionTriggers")}>
                <p className="text-[0.82rem] text-muted">{t("editor.triggersHint")}</p>
                <TriggersEditor
                  value={v.options.triggers ?? []}
                  onChange={(triggers) => setOpt({ triggers })}
                  idPrefix="session-trigger"
                />
              </Section>
            )}

            <Section title={t("editor.sectionOrg")}>
              <div className="grid grid-cols-2 gap-3">
                <Field label={t("editor.folder")} htmlFor="s-folder">
                  <Select id="s-folder" value={v.folderId ?? ""} onChange={(e) => set("folderId", e.target.value || null)}>
                    <option value="">{t("common.root")}</option>
                    {(folders.data ?? []).map((f) => (
                      <option key={f.id} value={f.id}>
                        {folderPath(folders.data ?? [], f.id)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label={t("editor.environment")} htmlFor="s-env">
                  <Select id="s-env" value={v.environment} onChange={(e) => set("environment", e.target.value as SessionInput["environment"])}>
                    {ENVIRONMENTS.map((x) => (
                      <option key={x.value} value={x.value}>
                        {t(`env.${x.value}` as MessageKey)}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <Field label={t("editor.tags")} htmlFor="s-tags" hint={t("editor.tagsHint")}>
                <Input id="s-tags" value={tagText} onChange={(e) => setTagText(e.target.value)} />
              </Field>
              <div className="flex items-center gap-6">
                <div>
                  <div className="mb-1 text-[0.85rem] font-medium text-fg-2">{t("editor.color")}</div>
                  <div className="flex items-center gap-1.5">
                    <button
                      aria-label={t("editor.noColor")}
                      onClick={() => set("color", null)}
                      className={cn("size-5 rounded-full border border-border", !v.color && "ring-2 ring-accent ring-offset-1 ring-offset-sidebar")}
                    />
                    {SWATCHES.map((c) => (
                      <button
                        key={c}
                        aria-label={t("editor.colorSwatch", { color: c })}
                        onClick={() => set("color", c)}
                        className={cn("size-5 rounded-full", v.color === c && "ring-2 ring-accent ring-offset-1 ring-offset-sidebar")}
                        style={{ background: c }}
                      />
                    ))}
                  </div>
                </div>
                <label className="flex items-center gap-2 text-fg-2">
                  <Switch checked={v.favorite} onCheckedChange={(x) => set("favorite", x)} aria-label={t("editor.favorite")} />
                  {t("editor.favorite")}
                </label>
              </div>
              <Field label={t("editor.description")} htmlFor="s-desc">
                <Textarea id="s-desc" rows={2} value={v.description ?? ""} onChange={(e) => set("description", e.target.value || null)} />
              </Field>
              <Field label={t("editor.notes")} htmlFor="s-notes" hint={t("editor.notesHint")}>
                <Textarea
                  id="s-notes"
                  rows={5}
                  value={v.options.notes ?? ""}
                  onChange={(e) => setOpt({ notes: e.target.value || null })}
                  placeholder={t("editor.notesPlaceholder")}
                />
              </Field>
            </Section>
          </DialogBody>
          <DialogFooter>
            {editing && isSsh && (
              <Button variant="secondary" className="mr-auto" disabled={testing} onClick={testConnection}>
                <Plug /> {testing ? t("editor.testing") : t("editor.testConnection")}
              </Button>
            )}
            <Button variant="ghost" onClick={close}>
              {t("editor.cancel")}
            </Button>
            <Button type="submit" disabled={create.isPending || update.isPending}>
              {editing ? t("editor.saveChanges") : t("editor.createSession")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
