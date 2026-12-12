import { useState } from "react";
import { openVaultUnlock } from "./VaultUnlock";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Pencil, Plus, ShieldCheck, ShieldAlert, Trash2, Fingerprint, Lock, LockKeyhole } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { qk, useCredentialMutations, useCredentials, useVaultInfo } from "@/hooks/useData";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/misc";
import { formatRelative } from "@/lib/utils";
import type { Credential, CredentialInput, CredentialKind } from "@/types";

const KINDS: { value: CredentialKind; label: string }[] = [
  { value: "password", label: "Password" },
  { value: "passphrase", label: "Key passphrase" },
  { value: "token", label: "API token" },
  { value: "rdp", label: "RDP credential" },
  { value: "other", label: "Other secret" },
];

function CredentialDialog({ editing, open, onClose }: { editing: Credential | null; open: boolean; onClose: () => void }) {
  const { create, update } = useCredentialMutations();
  const [form, setForm] = useState<CredentialInput>({ name: "", kind: "password" });
  const [secret, setSecret] = useState("");
  const [touchedSecret, setTouchedSecret] = useState(false);
  const [lastKey, setLastKey] = useState<string | null>(null);
  const key = `${open}-${editing?.id ?? "new"}`;
  if (key !== lastKey) {
    setLastKey(key);
    setForm(editing ? { name: editing.name, kind: editing.kind, username: editing.username, description: editing.description } : { name: "", kind: "password" });
    setSecret("");
    setTouchedSecret(false);
  }

  const submit = async () => {
    if (!form.name.trim()) return toast.error("Name is required");
    // The secret is only sent when typed; it is write-only and never read back.
    const input: CredentialInput = { ...form, secret: touchedSecret ? secret : editing ? undefined : secret || undefined };
    if (editing) await update.mutateAsync({ id: editing.id, input });
    else await create.mutateAsync(input);
    toast.success(editing ? "Credential updated" : "Credential saved to the vault");
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={editing ? "Edit credential" : "New credential"} description="The secret is stored in the operating system vault only." className="w-[460px]">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit().catch(() => {});
          }}
        >
          <DialogBody className="space-y-3">
            <Field label="Name" htmlFor="c-name">
              <Input id="c-name" autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Production root" />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Type" htmlFor="c-kind">
                <Select id="c-kind" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as CredentialKind })}>
                  {KINDS.map((k) => (
                    <option key={k.value} value={k.value}>
                      {k.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Username (optional)" htmlFor="c-user">
                <Input id="c-user" value={form.username ?? ""} onChange={(e) => setForm({ ...form, username: e.target.value })} />
              </Field>
            </div>
            <Field label="Secret" htmlFor="c-secret" hint={editing ? (editing.hasSecret ? "Leave empty to keep the stored secret" : "No secret stored yet") : undefined}>
              <Input
                id="c-secret"
                type="password"
                value={secret}
                placeholder={editing?.hasSecret ? "••••••••" : ""}
                onChange={(e) => {
                  setSecret(e.target.value);
                  setTouchedSecret(e.target.value.length > 0);
                }}
              />
            </Field>
            <Field label="Description" htmlFor="c-desc">
              <Textarea id="c-desc" rows={2} value={form.description ?? ""} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit">{editing ? "Save" : "Save to vault"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function VaultView() {
  const credentials = useCredentials();
  const vault = useVaultInfo();
  const knownHosts = useQuery({ queryKey: qk.knownHosts, queryFn: api.listKnownHosts });
  const { remove } = useCredentialMutations();
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<{ open: boolean; editing: Credential | null }>({ open: false, editing: null });

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl space-y-6 p-6">
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <h1 className="text-[1.25rem] font-semibold text-fg">Credential vault</h1>
            <p className="text-fg-2">Passwords, passphrases and tokens referenced by your sessions.</p>
          </div>
          <Button onClick={() => setDialog({ open: true, editing: null })}>
            <Plus /> New credential
          </Button>
        </div>

        <div className="flex items-center gap-3 rounded-lg border border-border bg-sidebar px-4 py-3">
          {vault.data?.persistent === false ? <ShieldAlert className="size-5 text-warning" /> : <ShieldCheck className="size-5 text-success" />}
          <div className="text-fg-2">
            Backend: <span className="font-medium text-fg">{vault.data?.backend ?? "…"}</span>
            {vault.data?.persistent === false && <span className="ml-2 text-warning">— no OS vault available: secrets are kept in memory only and lost on exit.</span>}
            {vault.data?.kind === "file" && (
              <span className="ml-2">
                — encrypted with your master password (Argon2id + XChaCha20-Poly1305),{" "}
                {vault.data.locked ? <span className="text-warning">locked</span> : <span className="text-success">unlocked</span>}
              </span>
            )}
          </div>
          {vault.data?.kind === "file" && (
            <div className="ml-auto">
              {vault.data.locked ? (
                <Button size="sm" onClick={openVaultUnlock}>
                  <LockKeyhole /> {vault.data.initialized ? "Unlock" : "Create vault"}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={async () => {
                    await api.vaultLock();
                    await qc.invalidateQueries({ queryKey: qk.vault });
                  }}
                >
                  <Lock /> Lock
                </Button>
              )}
            </div>
          )}
        </div>

        <section className="rounded-lg border border-border bg-sidebar">
          <header className="border-b border-border px-4 py-2.5 font-semibold text-fg">Credentials</header>
          {(credentials.data ?? []).length === 0 ? (
            <EmptyState icon={<KeyRound />} title="No credentials">
              Save a password once and reuse it across sessions. NexTerm's database only stores a reference to it.
            </EmptyState>
          ) : (
            <ul>
              {(credentials.data ?? []).map((c) => (
                <li key={c.id} className="flex items-center gap-3 border-b border-border/60 px-4 py-2.5 last:border-0">
                  <KeyRound className="size-4 text-fg-2" />
                  <div className="min-w-0 flex-1">
                    <div className="text-fg">
                      {c.name} {c.username && <span className="text-fg-2">· {c.username}</span>}
                    </div>
                    <div className="text-[0.8rem] text-muted">
                      {KINDS.find((k) => k.value === c.kind)?.label} · {c.hasSecret ? "secret stored" : "no secret stored"} · updated {formatRelative(c.updatedAt)}
                    </div>
                  </div>
                  <Button size="icon" variant="ghost" aria-label={`Edit ${c.name}`} onClick={() => setDialog({ open: true, editing: c })}>
                    <Pencil />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`Delete ${c.name}`}
                    onClick={() => window.confirm(`Delete credential "${c.name}"? Sessions using it will ask for a password.`) && remove.mutate(c.id)}
                  >
                    <Trash2 />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-lg border border-border bg-sidebar">
          <header className="border-b border-border px-4 py-2.5 font-semibold text-fg">Trusted host keys</header>
          {(knownHosts.data ?? []).length === 0 ? (
            <EmptyState icon={<Fingerprint />} title="No trusted hosts">Host keys you explicitly trust when connecting appear here.</EmptyState>
          ) : (
            <ul data-selectable>
              {(knownHosts.data ?? []).map((h) => (
                <li key={h.id} className="flex items-center gap-3 border-b border-border/60 px-4 py-2 last:border-0">
                  <Fingerprint className="size-4 text-fg-2" />
                  <div className="min-w-0 flex-1">
                    <div className="text-fg">
                      {h.host}:{h.port} <span className="text-[0.8rem] text-muted">{h.keyType}</span>
                    </div>
                    <div className="truncate font-mono text-[0.8rem] text-muted">{h.fingerprint}</div>
                  </div>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`Forget ${h.host}`}
                    onClick={async () => {
                      if (!window.confirm(`Forget the host key of ${h.host}:${h.port}? You will be asked to verify it again.`)) return;
                      await api.removeKnownHost(h.id);
                      qc.invalidateQueries({ queryKey: qk.knownHosts });
                    }}
                  >
                    <Trash2 />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      <CredentialDialog open={dialog.open} editing={dialog.editing} onClose={() => setDialog({ open: false, editing: null })} />
    </div>
  );
}
