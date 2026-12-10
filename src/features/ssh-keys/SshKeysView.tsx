import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Copy, Download, FileKey2, Fingerprint, KeyRound, Lock, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { qk, useCredentials, useSshKeys } from "@/hooks/useData";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/input";
import { Badge, EmptyState, Switch } from "@/components/ui/misc";
import { Card, PageHeader } from "@/components/ui/page";
import { confirmDialog, promptText } from "@/components/ui/prompt";
import { pickFile, pickSavePath } from "@/lib/dialogs";
import { writeClipboard } from "@/lib/clipboard";
import { formatRelative } from "@/lib/utils";
import type { SshKey } from "@/types";

export const KEY_KINDS = [
  { value: "ed25519", label: "Ed25519 (recommended)" },
  { value: "ecdsa-p256", label: "ECDSA P-256" },
  { value: "ecdsa-p384", label: "ECDSA P-384" },
  { value: "ecdsa-p521", label: "ECDSA P-521" },
  { value: "rsa", label: "RSA" },
] as const;

function GenerateDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [kind, setKind] = useState("ed25519");
  const [bits, setBits] = useState(4096);
  const [comment, setComment] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [confirm, setConfirm] = useState("");
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setName("");
    setPassphrase("");
    setConfirm("");
    setComment("");
    setRemember(false);
  };

  const submit = async () => {
    if (!name.trim()) return toast.error("Name is required");
    if (passphrase !== confirm) return toast.error("Passphrases do not match");
    setBusy(true);
    try {
      const key = await api.generateSshKey({
        name: name.trim(),
        kind,
        bits: kind === "rsa" ? bits : null,
        comment: comment.trim() || null,
        passphrase: passphrase || null,
        rememberPassphrase: remember && !!passphrase,
      });
      toast.success(`Key "${key.name}" generated`, { description: key.fingerprint ?? undefined });
      qc.invalidateQueries({ queryKey: qk.sshKeys });
      qc.invalidateQueries({ queryKey: qk.credentials });
      reset();
      onClose();
    } catch (e) {
      toast.error(toAppError(e).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Generate SSH key" description="The private key never leaves this computer and is never sent to the interface." className="w-[480px]">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <DialogBody className="space-y-3">
            <Field label="Name" htmlFor="k-name">
              <Input id="k-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="deploy-2026" />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Algorithm" htmlFor="k-kind">
                <Select id="k-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
                  {KEY_KINDS.map((k) => (
                    <option key={k.value} value={k.value}>
                      {k.label}
                    </option>
                  ))}
                </Select>
              </Field>
              {kind === "rsa" ? (
                <Field label="Key size" htmlFor="k-bits">
                  <Select id="k-bits" value={bits} onChange={(e) => setBits(Number(e.target.value))}>
                    {[2048, 3072, 4096].map((b) => (
                      <option key={b} value={b}>
                        {b} bits
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : (
                <Field label="Comment" htmlFor="k-comment">
                  <Input id="k-comment" value={comment} onChange={(e) => setComment(e.target.value)} placeholder="me@workstation" />
                </Field>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Passphrase (optional)" htmlFor="k-pass">
                <Input id="k-pass" type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} />
              </Field>
              <Field label="Confirm passphrase" htmlFor="k-pass2">
                <Input id="k-pass2" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
              </Field>
            </div>
            <label className="flex items-center gap-2 text-fg-2">
              <Switch checked={remember} onCheckedChange={setRemember} disabled={!passphrase} aria-label="Remember passphrase" />
              Store the passphrase in the OS vault
            </label>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Generating…" : "Generate"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditDialog({ editing, onClose }: { editing: SshKey | null; onClose: () => void }) {
  const qc = useQueryClient();
  const credentials = useCredentials();
  const [name, setName] = useState("");
  const [cred, setCred] = useState<string>("");
  const [last, setLast] = useState<string | null>(null);
  if ((editing?.id ?? null) !== last) {
    setLast(editing?.id ?? null);
    setName(editing?.name ?? "");
    setCred(editing?.passphraseCredentialId ?? "");
  }
  const save = async () => {
    if (!editing) return;
    try {
      await api.updateSshKey(editing.id, name.trim(), cred || null);
      qc.invalidateQueries({ queryKey: qk.sshKeys });
      onClose();
    } catch (e) {
      toast.error(toAppError(e).message);
    }
  };
  return (
    <Dialog open={!!editing} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Edit key" className="w-[440px]">
        <DialogBody className="space-y-3">
          <Field label="Name" htmlFor="ke-name">
            <Input id="ke-name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Passphrase credential" htmlFor="ke-cred" hint="Used when the key is encrypted; otherwise NexTerm asks at connect time">
            <Select id="ke-cred" value={cred} onChange={(e) => setCred(e.target.value)}>
              <option value="">Ask when connecting</option>
              {(credentials.data ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SshKeysView() {
  const keys = useSshKeys();
  const qc = useQueryClient();
  const [generating, setGenerating] = useState(false);
  const [editing, setEditing] = useState<SshKey | null>(null);

  const importKey = async () => {
    const path = await pickFile("Import a private key");
    if (!path) return;
    const base = path.split(/[\\/]/).pop() ?? "key";
    const name = await promptText({ title: "Import key", label: "Name", initial: base });
    if (!name) return;
    try {
      const key = await api.importSshKey(name, path);
      toast.success(`Key "${key.name}" imported`);
      qc.invalidateQueries({ queryKey: qk.sshKeys });
    } catch (e) {
      toast.error(toAppError(e).message);
    }
  };

  const remove = async (k: SshKey) => {
    const usage = await api.sshKeyUsage(k.id).catch(() => []);
    const used = usage.length ? `\n\nUsed by: ${usage.map(([, n]) => n).join(", ")} (they will fall back to their key file path).` : "";
    const ok = await confirmDialog({
      title: `Delete "${k.name}"?`,
      message: k.managed
        ? `The key file generated by NexTerm will be deleted permanently.${used}`
        : `The key is removed from NexTerm; the file on disk is kept.${used}`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    await api.deleteSshKey(k.id, k.managed).catch((e) => toast.error(toAppError(e).message));
    qc.invalidateQueries({ queryKey: qk.sshKeys });
  };

  const exportPub = async (k: SshKey) => {
    const path = await pickSavePath(`${k.name}.pub`, "Export public key");
    if (!path) return;
    await api
      .exportPublicKey(k.id, path)
      .then(() => toast.success("Public key exported"))
      .catch((e) => toast.error(toAppError(e).message));
  };

  const list = keys.data ?? [];
  return (
    <div className="flex h-full flex-col">
      <PageHeader
        icon={<KeyRound />}
        title="SSH keys"
        description="Generate, import and assign keys. Private keys stay on disk; only public parts are shown."
        actions={
          <>
            <Button variant="secondary" onClick={importKey}>
              <Upload /> Import
            </Button>
            <Button onClick={() => setGenerating(true)}>
              <Plus /> Generate key
            </Button>
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-5xl space-y-3">
          {list.length === 0 ? (
            <Card>
              <EmptyState icon={<FileKey2 />} title="No SSH keys yet" action={<Button onClick={() => setGenerating(true)}>Generate an Ed25519 key</Button>}>
                Keys you generate or import here can be selected in any SSH session.
              </EmptyState>
            </Card>
          ) : (
            list.map((k) => (
              <Card key={k.id} className="p-4" data-testid="ssh-key">
                <div className="flex items-start gap-3">
                  <div className="rounded-md bg-panel p-2 text-accent">
                    <KeyRound className="size-5" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-fg">{k.name}</span>
                      <Badge color="var(--color-accent)">{k.keyType}</Badge>
                      {k.encrypted && (
                        <Badge color="var(--color-warning)">
                          <Lock className="mr-1 size-3" /> encrypted
                        </Badge>
                      )}
                      {k.managed && <Badge color="var(--color-success)">managed</Badge>}
                    </div>
                    <div className="flex items-center gap-1.5 font-mono text-[0.8rem] text-fg-2">
                      <Fingerprint className="size-3.5 shrink-0" /> <span className="truncate">{k.fingerprint ?? "unknown fingerprint"}</span>
                    </div>
                    <div className="truncate text-[0.8rem] text-muted">
                      {k.privateKeyPath} · added {formatRelative(k.createdAt)}
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label="Copy public key"
                      disabled={!k.publicKey}
                      onClick={() => k.publicKey && writeClipboard(k.publicKey).then(() => toast.success("Public key copied"))}
                    >
                      <Copy />
                    </Button>
                    <Button size="icon" variant="ghost" aria-label="Export public key" onClick={() => exportPub(k)}>
                      <Download />
                    </Button>
                    <Button size="icon" variant="ghost" aria-label={`Edit ${k.name}`} onClick={() => setEditing(k)}>
                      <Pencil />
                    </Button>
                    <Button size="icon" variant="ghost" aria-label={`Delete ${k.name}`} onClick={() => remove(k)}>
                      <Trash2 />
                    </Button>
                  </div>
                </div>
                {k.publicKey && (
                  <pre className="mt-3 overflow-x-auto rounded bg-bg px-3 py-2 font-mono text-[0.75rem] break-all whitespace-pre-wrap text-fg-2 select-all">
                    {k.publicKey}
                  </pre>
                )}
              </Card>
            ))
          )}
        </div>
      </div>
      <GenerateDialog open={generating} onClose={() => setGenerating(false)} />
      <EditDialog editing={editing} onClose={() => setEditing(null)} />
    </div>
  );
}
