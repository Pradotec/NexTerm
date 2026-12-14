import { useEffect, useMemo, useState } from "react";
import { FolderOpen, Plus, Plug, Trash2 } from "lucide-react";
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
import type { AuthMethod, SessionInput } from "@/types";

const AUTH_METHODS: { value: AuthMethod; label: string }[] = [
  { value: "password", label: "Password" },
  { value: "key", label: "Private key" },
  { value: "agent", label: "SSH agent" },
  { value: "keyboard_interactive", label: "Keyboard-interactive" },
  { value: "none", label: "None" },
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
  if (!v.name.trim()) errors.name = "Name is required";
  if (v.protocol !== "local" && v.protocol !== "serial") {
    if (!v.host.trim()) errors.host = "Host is required";
    else if (!/^[A-Za-z0-9._:\-[\]]+$/.test(v.host.trim())) errors.host = "Invalid host name or IP address";
  }
  if (v.port !== null && (v.port < 1 || v.port > 65535)) errors.port = "Port must be 1–65535";
  if (v.protocol === "ssh" && v.authMethod === "key" && !v.privateKeyPath?.trim() && !v.sshKeyId) errors.privateKeyPath = "Select a managed key or a private key file";
  if (v.protocol === "serial" && !v.options.serialPort?.trim()) errors.serialPort = "Select a serial port";
  if (v.username && /\s/.test(v.username)) errors.username = "Username cannot contain spaces";
  return errors;
}

export function SessionEditor() {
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
  const isNet = v.protocol !== "local" && v.protocol !== "serial";
  const isSsh = v.protocol === "ssh" || v.protocol === "sftp";
  const protoMeta = PROTOCOLS.find((p) => p.value === v.protocol);
  const env = v.options.env ?? [];

  const buildInput = (): SessionInput => ({
    ...v,
    tags: tagText.split(",").map((t) => t.trim()).filter(Boolean),
    port: v.port === defaultPort(v.protocol) ? null : v.port,
  });

  const save = async () => {
    const input = buildInput();
    const errs = validateSessionInput(input);
    setErrors(errs);
    if (Object.keys(errs).length) return;
    try {
      if (editing) await update.mutateAsync({ id: editing.id, input });
      else await create.mutateAsync(input);
      toast.success(editing ? "Session updated" : "Session created");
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
      toast.success(`Connected in ${r.elapsedMs} ms`, { description: r.remoteInfo ?? undefined });
    } catch (e) {
      const err = toAppError(e);
      toast.error(
        err.kind === "host_key_unknown"
          ? "Host key not yet trusted — open the session once to verify the fingerprint."
          : err.kind === "auth_required"
            ? "No saved password: attach a vault credential to test without prompting."
            : errorMessage(e),
      );
    } finally {
      setTesting(false);
    }
  };

  const jumpCandidates = (sessions.data ?? []).filter((s) => s.protocol === "ssh" && s.id !== editing?.id);

  return (
    <Dialog open={!!editor} onOpenChange={(o) => !o && close()}>
      <DialogContent
        title={editing ? `Edit session — ${editing.name}` : "New session"}
        description={editing ? undefined : "Saved sessions are stored locally. Secrets live in the OS credential vault."}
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
            <Section title="Connection">
              <div className="grid grid-cols-[1fr_180px] gap-3">
                <Field label="Name" htmlFor="s-name" error={errors.name}>
                  <Input id="s-name" autoFocus value={v.name} onChange={(e) => set("name", e.target.value)} placeholder="web-01 (production)" />
                </Field>
                <Field label="Type" htmlFor="s-proto" hint={protoMeta && !protoMeta.available ? "Engine not available yet — saved for later" : undefined}>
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
                        {p.label}
                        {p.available ? "" : " (coming soon)"}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>

              {isNet && (
                <div className="grid grid-cols-[1fr_100px_1fr] gap-3">
                  <Field label="Host" htmlFor="s-host" error={errors.host}>
                    <Input id="s-host" value={v.host} onChange={(e) => set("host", e.target.value)} placeholder="server.example.com or 10.0.0.12" />
                  </Field>
                  <Field label="Port" htmlFor="s-port" error={errors.port}>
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
                  <Field label="Username" htmlFor="s-user" error={errors.username}>
                    <Input id="s-user" value={v.username ?? ""} onChange={(e) => set("username", e.target.value)} placeholder="root" />
                  </Field>
                </div>
              )}

              {v.protocol === "local" && (
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Shell" htmlFor="s-shell" hint="Default uses the system's preferred shell">
                    <Select id="s-shell" value={v.options.shell ?? ""} onChange={(e) => setOpt({ shell: e.target.value || null })}>
                      <option value="">Default</option>
                      {(shells.data ?? []).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Working directory" htmlFor="s-cwd">
                    <Input id="s-cwd" value={v.options.workingDirectory ?? ""} onChange={(e) => setOpt({ workingDirectory: e.target.value || null })} placeholder="Home directory" />
                  </Field>
                </div>
              )}
            </Section>

            {isSsh && (
              <Section title="Authentication">
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Method" htmlFor="s-auth">
                    <Select id="s-auth" value={v.authMethod} onChange={(e) => set("authMethod", e.target.value as AuthMethod)}>
                      {AUTH_METHODS.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  {(v.authMethod === "password" || v.authMethod === "keyboard_interactive" || v.authMethod === "key") && (
                    <Field
                      label={v.authMethod === "key" ? "Passphrase (vault)" : "Password (vault)"}
                      htmlFor="s-cred"
                      hint="Without a saved credential NexTerm asks at connect time"
                    >
                      <Select id="s-cred" value={v.credentialId ?? ""} onChange={(e) => set("credentialId", e.target.value || null)}>
                        <option value="">Ask when connecting</option>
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
                  <Field label="SSH key (key manager)" htmlFor="s-keyid" hint="A managed key overrides the file path below">
                    <Select id="s-keyid" value={v.sshKeyId ?? ""} onChange={(e) => set("sshKeyId", e.target.value || null)}>
                      <option value="">Use a key file path</option>
                      {(sshKeys.data ?? []).map((k) => (
                        <option key={k.id} value={k.id}>
                          {k.name} ({k.keyType})
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
                {v.authMethod === "key" && !v.sshKeyId && (
                  <Field label="Private key file" htmlFor="s-key" error={errors.privateKeyPath}>
                    <div className="flex gap-2">
                      <Input id="s-key" value={v.privateKeyPath ?? ""} onChange={(e) => set("privateKeyPath", e.target.value || null)} placeholder="~/.ssh/id_ed25519" />
                      <Button
                        variant="secondary"
                        onClick={async () => {
                          const p = await pickFile("Select private key");
                          if (p) set("privateKeyPath", p);
                        }}
                      >
                        <FolderOpen /> Browse
                      </Button>
                    </div>
                  </Field>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Jump host / bastion" htmlFor="s-jump" hint="Connect through another saved SSH session">
                    <Select
                      id="s-jump"
                      value={v.options.jumpHost?.sessionId ?? ""}
                      onChange={(e) => setOpt({ jumpHost: e.target.value ? { sessionId: e.target.value } : null })}
                    >
                      <option value="">Direct connection</option>
                      {jumpCandidates.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Terminal type" htmlFor="s-term">
                    <Input
                      id="s-term"
                      value={v.options.terminalType ?? ""}
                      placeholder={settings["terminal.defaultTerminalType"]}
                      onChange={(e) => setOpt({ terminalType: e.target.value || null })}
                    />
                  </Field>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Connection timeout (s)" htmlFor="s-timeout">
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
                  <Field label="Keepalive interval (s, 0 = off)" htmlFor="s-keepalive">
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
                <Field label="Startup command" htmlFor="s-startup" hint="Sent once after the shell opens. Never replayed automatically.">
                  <Input id="s-startup" className="font-mono" value={v.options.startupCommand ?? ""} onChange={(e) => setOpt({ startupCommand: e.target.value || null })} placeholder="cd /var/www && git status" />
                </Field>
                <label className="flex items-start gap-3 py-1">
                  <Switch
                    checked={!!v.options.agentForwarding}
                    onCheckedChange={(x) => setOpt({ agentForwarding: x })}
                    aria-label="Forward SSH agent"
                  />
                  <span>
                    <span className="text-fg">Forward SSH agent</span>
                    <span className="block text-[0.82rem] text-muted">
                      Lets this server use your local agent's keys (e.g. git pull from it). Only enable on servers you trust: their
                      administrators can use your keys while you are connected. Never forwarded to the bastion.
                    </span>
                  </span>
                </label>
                {v.protocol === "ssh" && (
                  <>
                    <label className="flex items-start gap-3 py-1">
                      <Switch
                        checked={!!v.options.x11Forwarding}
                        onCheckedChange={(x) => setOpt({ x11Forwarding: x })}
                        aria-label="X11 forwarding"
                        disabled={!!v.options.mosh}
                      />
                      <span>
                        <span className="text-fg">X11 forwarding</span>
                        <span className="block text-[0.82rem] text-muted">
                          Shows the server's graphical programs (xclock, gedit…) on this computer. Needs a local X server: VcXsrv, X410 or
                          Xming on Windows, XQuartz on macOS. The server only gets a random cookie, never your real one.
                        </span>
                      </span>
                    </label>
                    {v.options.x11Forwarding && !v.options.mosh && (
                      <Field label="Local X display" htmlFor="s-x11-display" hint="Empty: $DISPLAY, or localhost:0.0 on Windows.">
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
                      <Switch checked={!!v.options.mosh} onCheckedChange={(x) => setOpt({ mosh: x })} aria-label="Use Mosh" />
                      <span>
                        <span className="text-fg">Use Mosh</span>
                        <span className="block text-[0.82rem] text-muted">
                          Logs in over SSH, then keeps the session alive over UDP through network changes and sleep. Needs mosh-server on the
                          server and mosh-client on this computer (no official Windows build). No bastion, no X11 or agent forwarding.
                        </span>
                      </span>
                    </label>
                  </>
                )}
              </Section>
            )}

            {v.protocol === "serial" && (
              <Section title="Serial line">
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Port" htmlFor="s-serial" error={errors.serialPort} hint={serialPorts.data?.length ? undefined : "No port detected — type its name (COM3, /dev/ttyUSB0)"}>
                    <Input id="s-serial" list="nx-serial-ports" value={v.options.serialPort ?? ""} onChange={(e) => setOpt({ serialPort: e.target.value || null })} placeholder={navigator.platform.startsWith("Win") ? "COM3" : "/dev/ttyUSB0"} />
                    <datalist id="nx-serial-ports">
                      {(serialPorts.data ?? []).map((p) => (
                        <option key={p.name} value={p.name}>
                          {p.description ?? ""}
                        </option>
                      ))}
                    </datalist>
                  </Field>
                  <Field label="Baud rate" htmlFor="s-baud">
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
              <Section title="Telnet">
                <p className="rounded border border-warning/40 bg-warning/10 px-3 py-2 text-[0.85rem] text-warning">
                  Telnet sends everything in clear text, passwords included. Route it through an SSH bastion when the device sits on another network.
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Through SSH bastion" htmlFor="s-tn-jump">
                    <Select id="s-tn-jump" value={v.options.jumpHost?.sessionId ?? ""} onChange={(e) => setOpt({ jumpHost: e.target.value ? { sessionId: e.target.value } : null })}>
                      <option value="">Direct connection</option>
                      {jumpCandidates.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Terminal type" htmlFor="s-tn-term">
                    <Input id="s-tn-term" value={v.options.terminalType ?? ""} placeholder="xterm-256color" onChange={(e) => setOpt({ terminalType: e.target.value || null })} />
                  </Field>
                </div>
              </Section>
            )}

            {v.protocol === "ftp" && (
              <Section title="FTP">
                {!v.options.ftps && (
                  <p className="rounded border border-warning/40 bg-warning/10 px-3 py-2 text-[0.85rem] text-warning">
                    Plain FTP sends everything, passwords included, in clear text. Turn on FTPS below, or use SFTP, whenever the server supports it.
                  </p>
                )}
                <label className="flex items-start gap-3 py-1">
                  <Switch
                    checked={!!v.options.ftps}
                    onCheckedChange={(x) => setOpt({ ftps: x })}
                    aria-label="Use FTPS (explicit TLS)"
                  />
                  <span>
                    <span className="text-fg">Use FTPS (explicit TLS)</span>
                    <span className="block text-[0.82rem] text-muted">
                      Secures the connection with AUTH TLS before logging in. The server's certificate is verified against your system's trust store.
                    </span>
                  </span>
                </label>
                <Field
                  label="Password (vault)"
                  htmlFor="s-ftp-cred"
                  hint="Leave the username empty for anonymous FTP. Without a saved credential NexTerm asks at connect time."
                >
                  <Select id="s-ftp-cred" value={v.credentialId ?? ""} onChange={(e) => set("credentialId", e.target.value || null)}>
                    <option value="">Ask when connecting</option>
                    {(credentials.data ?? []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                        {c.username ? ` (${c.username})` : ""}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Connection timeout (s)" htmlFor="s-ftp-timeout">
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

            {(v.protocol === "rdp" || v.protocol === "vnc") && (
              <Section title="Remote desktop">
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Password (vault)" htmlFor="s-rd-cred" hint="Without a saved credential NexTerm asks at connect time">
                    <Select id="s-rd-cred" value={v.credentialId ?? ""} onChange={(e) => set("credentialId", e.target.value || null)}>
                      <option value="">Ask when connecting</option>
                      {(credentials.data ?? []).map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                          {c.username ? ` (${c.username})` : ""}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Through SSH bastion" htmlFor="s-rd-jump" hint="Tunnels the connection over SSH">
                    <Select
                      id="s-rd-jump"
                      value={v.options.jumpHost?.sessionId ?? ""}
                      onChange={(e) => setOpt({ jumpHost: e.target.value ? { sessionId: e.target.value } : null })}
                    >
                      <option value="">Direct connection</option>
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
                    <Field label="Domain" htmlFor="s-domain">
                      <Input id="s-domain" value={v.options.domain ?? ""} onChange={(e) => setOpt({ domain: e.target.value || null })} placeholder="CORP" />
                    </Field>
                    <Field label="Resolution" htmlFor="s-res" hint="WIDTHxHEIGHT, fullscreen, or empty for dynamic">
                      <Input id="s-res" value={v.options.resolution ?? ""} onChange={(e) => setOpt({ resolution: e.target.value || null })} placeholder="1920x1080" />
                    </Field>
                  </div>
                )}
                <Field label="Connection timeout (s)" htmlFor="s-rd-timeout">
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

            {(isSsh || v.protocol === "local") && (
              <Section title="Environment variables">
                {env.map((ev, i) => (
                  <div key={i} className="flex gap-2">
                    <Input
                      aria-label="Variable name"
                      className="w-48 font-mono"
                      value={ev.name}
                      placeholder="NAME"
                      onChange={(e) => setOpt({ env: env.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })}
                    />
                    <Input
                      aria-label="Variable value"
                      className="font-mono"
                      value={ev.value}
                      placeholder="value"
                      onChange={(e) => setOpt({ env: env.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })}
                    />
                    <Button variant="ghost" size="icon" aria-label="Remove variable" onClick={() => setOpt({ env: env.filter((_, j) => j !== i) })}>
                      <Trash2 />
                    </Button>
                  </div>
                ))}
                <Button variant="secondary" size="sm" onClick={() => setOpt({ env: [...env, { name: "", value: "" }] })}>
                  <Plus /> Add variable
                </Button>
                {isSsh && <p className="text-[0.8rem] text-muted">Remote servers only accept variables allowed by their AcceptEnv setting.</p>}
              </Section>
            )}

            <Section title="Organization">
              <div className="grid grid-cols-2 gap-3">
                <Field label="Folder" htmlFor="s-folder">
                  <Select id="s-folder" value={v.folderId ?? ""} onChange={(e) => set("folderId", e.target.value || null)}>
                    <option value="">(root)</option>
                    {(folders.data ?? []).map((f) => (
                      <option key={f.id} value={f.id}>
                        {folderPath(folders.data ?? [], f.id)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Environment" htmlFor="s-env">
                  <Select id="s-env" value={v.environment} onChange={(e) => set("environment", e.target.value as SessionInput["environment"])}>
                    {ENVIRONMENTS.map((x) => (
                      <option key={x.value} value={x.value}>
                        {x.label}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <Field label="Tags" htmlFor="s-tags" hint="Comma-separated, e.g. web, nginx, eu-west">
                <Input id="s-tags" value={tagText} onChange={(e) => setTagText(e.target.value)} />
              </Field>
              <div className="flex items-center gap-6">
                <div>
                  <div className="mb-1 text-[0.85rem] font-medium text-fg-2">Color</div>
                  <div className="flex items-center gap-1.5">
                    <button
                      aria-label="No color"
                      onClick={() => set("color", null)}
                      className={cn("size-5 rounded-full border border-border", !v.color && "ring-2 ring-accent ring-offset-1 ring-offset-sidebar")}
                    />
                    {SWATCHES.map((c) => (
                      <button
                        key={c}
                        aria-label={`Color ${c}`}
                        onClick={() => set("color", c)}
                        className={cn("size-5 rounded-full", v.color === c && "ring-2 ring-accent ring-offset-1 ring-offset-sidebar")}
                        style={{ background: c }}
                      />
                    ))}
                  </div>
                </div>
                <label className="flex items-center gap-2 text-fg-2">
                  <Switch checked={v.favorite} onCheckedChange={(x) => set("favorite", x)} aria-label="Favorite" />
                  Favorite
                </label>
              </div>
              <Field label="Notes" htmlFor="s-desc">
                <Textarea id="s-desc" rows={2} value={v.description ?? ""} onChange={(e) => set("description", e.target.value || null)} />
              </Field>
            </Section>
          </DialogBody>
          <DialogFooter>
            {editing && isSsh && (
              <Button variant="secondary" className="mr-auto" disabled={testing} onClick={testConnection}>
                <Plug /> {testing ? "Testing…" : "Test connection"}
              </Button>
            )}
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending || update.isPending}>
              {editing ? "Save changes" : "Create session"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
