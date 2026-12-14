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
import { useT, type MessageKey } from "@/lib/i18n";
import type { SshKey } from "@/types";

export const KEY_KINDS = [
  { value: "ed25519", labelKey: "sshkeys.kindEd25519" },
  { value: "ecdsa-p256", labelKey: "sshkeys.kindEcdsa256" },
  { value: "ecdsa-p384", labelKey: "sshkeys.kindEcdsa384" },
  { value: "ecdsa-p521", labelKey: "sshkeys.kindEcdsa521" },
  { value: "rsa", labelKey: "sshkeys.kindRsa" },
] as const satisfies readonly { value: string; labelKey: MessageKey }[];

function GenerateDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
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
    if (!name.trim()) return toast.error(t("sshkeys.errName"));
    if (passphrase !== confirm) return toast.error(t("sshkeys.errPassMismatch"));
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
      toast.success(t("sshkeys.generated", { name: key.name }), { description: key.fingerprint ?? undefined });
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
      <DialogContent title={t("sshkeys.genTitle")} description={t("sshkeys.genDesc")} className="w-[480px]">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <DialogBody className="space-y-3">
            <Field label={t("sshkeys.name")} htmlFor="k-name">
              <Input id="k-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={t("sshkeys.namePlaceholder")} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t("sshkeys.algorithm")} htmlFor="k-kind">
                <Select id="k-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
                  {KEY_KINDS.map((k) => (
                    <option key={k.value} value={k.value}>
                      {t(k.labelKey)}
                    </option>
                  ))}
                </Select>
              </Field>
              {kind === "rsa" ? (
                <Field label={t("sshkeys.keySize")} htmlFor="k-bits">
                  <Select id="k-bits" value={bits} onChange={(e) => setBits(Number(e.target.value))}>
                    {[2048, 3072, 4096].map((b) => (
                      <option key={b} value={b}>
                        {t("sshkeys.bits", { n: b })}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : (
                <Field label={t("sshkeys.comment")} htmlFor="k-comment">
                  <Input id="k-comment" value={comment} onChange={(e) => setComment(e.target.value)} placeholder={t("sshkeys.commentPlaceholder")} />
                </Field>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t("sshkeys.passphraseOpt")} htmlFor="k-pass">
                <Input id="k-pass" type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} />
              </Field>
              <Field label={t("sshkeys.confirmPassphrase")} htmlFor="k-pass2">
                <Input id="k-pass2" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
              </Field>
            </div>
            <label className="flex items-center gap-2 text-fg-2">
              <Switch checked={remember} onCheckedChange={setRemember} disabled={!passphrase} aria-label={t("sshkeys.rememberAria")} />
              {t("sshkeys.storePassphrase")}
            </label>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? t("sshkeys.generating") : t("sshkeys.generate")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditDialog({ editing, onClose }: { editing: SshKey | null; onClose: () => void }) {
  const t = useT();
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
      <DialogContent title={t("sshkeys.editTitle")} className="w-[440px]">
        <DialogBody className="space-y-3">
          <Field label={t("sshkeys.name")} htmlFor="ke-name">
            <Input id="ke-name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={t("sshkeys.passphraseCred")} htmlFor="ke-cred" hint={t("sshkeys.passphraseCredHint")}>
            <Select id="ke-cred" value={cred} onChange={(e) => setCred(e.target.value)}>
              <option value="">{t("sshkeys.askConnecting")}</option>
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
            {t("common.cancel")}
          </Button>
          <Button onClick={save}>{t("common.save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SshKeysView() {
  const t = useT();
  const keys = useSshKeys();
  const qc = useQueryClient();
  const [generating, setGenerating] = useState(false);
  const [editing, setEditing] = useState<SshKey | null>(null);

  const importKey = async () => {
    const path = await pickFile(t("sshkeys.importPick"));
    if (!path) return;
    const base = path.split(/[\\/]/).pop() ?? "key";
    const name = await promptText({ title: t("sshkeys.importTitle"), label: t("sshkeys.name"), initial: base });
    if (!name) return;
    try {
      const key = await api.importSshKey(name, path);
      toast.success(t("sshkeys.imported", { name: key.name }));
      qc.invalidateQueries({ queryKey: qk.sshKeys });
    } catch (e) {
      toast.error(toAppError(e).message);
    }
  };

  const remove = async (k: SshKey) => {
    const usage = await api.sshKeyUsage(k.id).catch(() => []);
    const used = usage.length ? t("sshkeys.usedBy", { names: usage.map(([, n]) => n).join(", ") }) : "";
    const ok = await confirmDialog({
      title: t("sshkeys.deleteTitle", { name: k.name }),
      message: k.managed ? t("sshkeys.deleteManaged", { used }) : t("sshkeys.deleteUnmanaged", { used }),
      confirmLabel: t("common.delete"),
      danger: true,
    });
    if (!ok) return;
    await api.deleteSshKey(k.id, k.managed).catch((e) => toast.error(toAppError(e).message));
    qc.invalidateQueries({ queryKey: qk.sshKeys });
  };

  const exportPub = async (k: SshKey) => {
    const path = await pickSavePath(`${k.name}.pub`, t("sshkeys.exportTitle"));
    if (!path) return;
    await api
      .exportPublicKey(k.id, path)
      .then(() => toast.success(t("sshkeys.exported")))
      .catch((e) => toast.error(toAppError(e).message));
  };

  const list = keys.data ?? [];
  return (
    <div className="flex h-full flex-col">
      <PageHeader
        icon={<KeyRound />}
        title={t("sshkeys.title")}
        description={t("sshkeys.subtitle")}
        actions={
          <>
            <Button variant="secondary" onClick={importKey}>
              <Upload /> {t("sshkeys.import")}
            </Button>
            <Button onClick={() => setGenerating(true)}>
              <Plus /> {t("sshkeys.generateKey")}
            </Button>
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-5xl space-y-3">
          {list.length === 0 ? (
            <Card>
              <EmptyState
                icon={<FileKey2 />}
                title={t("sshkeys.emptyTitle")}
                action={<Button onClick={() => setGenerating(true)}>{t("sshkeys.generateEd")}</Button>}
              >
                {t("sshkeys.emptyDesc")}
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
                          <Lock className="mr-1 size-3" /> {t("sshkeys.encrypted")}
                        </Badge>
                      )}
                      {k.managed && <Badge color="var(--color-success)">{t("sshkeys.managed")}</Badge>}
                    </div>
                    <div className="flex items-center gap-1.5 font-mono text-[0.8rem] text-fg-2">
                      <Fingerprint className="size-3.5 shrink-0" />{" "}
                      <span className="truncate">{k.fingerprint ?? t("sshkeys.unknownFingerprint")}</span>
                    </div>
                    <div className="truncate text-[0.8rem] text-muted">
                      {k.privateKeyPath} · {t("sshkeys.addedRel", { rel: formatRelative(k.createdAt) })}
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={t("sshkeys.copyPub")}
                      disabled={!k.publicKey}
                      onClick={() => k.publicKey && writeClipboard(k.publicKey).then(() => toast.success(t("sshkeys.pubCopied")))}
                    >
                      <Copy />
                    </Button>
                    <Button size="icon" variant="ghost" aria-label={t("sshkeys.exportPub")} onClick={() => exportPub(k)}>
                      <Download />
                    </Button>
                    <Button size="icon" variant="ghost" aria-label={t("sshkeys.editAria", { name: k.name })} onClick={() => setEditing(k)}>
                      <Pencil />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={t("sshkeys.deleteAria", { name: k.name })}
                      onClick={() => remove(k)}
                    >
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
