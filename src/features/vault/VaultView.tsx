import { useState } from "react";
import { openVaultUnlock } from "./VaultUnlock";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Pencil, Plus, ShieldCheck, ShieldAlert, Trash2, Fingerprint, Lock, LockKeyhole, Download } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { qk, useCredentialMutations, useCredentials, useVaultInfo } from "@/hooks/useData";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/misc";
import { formatRelative } from "@/lib/utils";
import { useT, type MessageKey } from "@/lib/i18n";
import type { Credential, CredentialInput, CredentialKind } from "@/types";

const KINDS: { value: CredentialKind; labelKey: MessageKey }[] = [
  { value: "password", labelKey: "vaultview.kindPassword" },
  { value: "passphrase", labelKey: "vaultview.kindPassphrase" },
  { value: "token", labelKey: "vaultview.kindToken" },
  { value: "rdp", labelKey: "vaultview.kindRdp" },
  { value: "other", labelKey: "vaultview.kindOther" },
];

function CredentialDialog({ editing, open, onClose }: { editing: Credential | null; open: boolean; onClose: () => void }) {
  const t = useT();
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
    if (!form.name.trim()) return toast.error(t("vaultview.errName"));
    // The secret is only sent when typed; it is write-only and never read back.
    const input: CredentialInput = { ...form, secret: touchedSecret ? secret : editing ? undefined : secret || undefined };
    if (editing) await update.mutateAsync({ id: editing.id, input });
    else await create.mutateAsync(input);
    toast.success(editing ? t("vaultview.credUpdated") : t("vaultview.credSaved"));
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={editing ? t("vaultview.editCred") : t("vaultview.newCred")} description={t("vaultview.dialogDesc")} className="w-[460px]">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit().catch(() => {});
          }}
        >
          <DialogBody className="space-y-3">
            <Field label={t("vaultview.name")} htmlFor="c-name">
              <Input id="c-name" autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder={t("vaultview.namePlaceholder")} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t("vaultview.type")} htmlFor="c-kind">
                <Select id="c-kind" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as CredentialKind })}>
                  {KINDS.map((k) => (
                    <option key={k.value} value={k.value}>
                      {t(k.labelKey)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t("vaultview.usernameOpt")} htmlFor="c-user">
                <Input id="c-user" value={form.username ?? ""} onChange={(e) => setForm({ ...form, username: e.target.value })} />
              </Field>
            </div>
            <Field label={t("vaultview.secret")} htmlFor="c-secret" hint={editing ? (editing.hasSecret ? t("vaultview.keepStored") : t("vaultview.noSecretYet")) : undefined}>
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
            <Field label={t("vaultview.description")} htmlFor="c-desc">
              <Textarea id="c-desc" rows={2} value={form.description ?? ""} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="submit">{editing ? t("common.save") : t("vaultview.saveToVault")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function VaultView() {
  const t = useT();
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
            <h1 className="text-[1.25rem] font-semibold text-fg">{t("vaultview.title")}</h1>
            <p className="text-fg-2">{t("vaultview.subtitle")}</p>
          </div>
          <Button onClick={() => setDialog({ open: true, editing: null })}>
            <Plus /> {t("vaultview.newCredBtn")}
          </Button>
        </div>

        <div className="flex items-center gap-3 rounded-lg border border-border bg-sidebar px-4 py-3">
          {vault.data?.persistent === false ? <ShieldAlert className="size-5 text-warning" /> : <ShieldCheck className="size-5 text-success" />}
          <div className="text-fg-2">
            {t("vaultview.backend")} <span className="font-medium text-fg">{vault.data?.backend ?? "…"}</span>
            {vault.data?.persistent === false && <span className="ml-2 text-warning">{t("vaultview.noOsVault")}</span>}
            {vault.data?.kind === "file" && (
              <span className="ml-2">
                {t("vaultview.fileEncrypted")}
                {vault.data.locked ? <span className="text-warning">{t("vaultview.lockedState")}</span> : <span className="text-success">{t("vaultview.unlockedState")}</span>}
              </span>
            )}
          </div>
          {vault.data?.kind === "file" && (
            <div className="ml-auto">
              {vault.data.locked ? (
                <Button size="sm" onClick={openVaultUnlock}>
                  <LockKeyhole /> {vault.data.initialized ? t("vault.unlock") : t("vault.createVault")}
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
                  <Lock /> {t("vault.lock")}
                </Button>
              )}
            </div>
          )}
        </div>

        <section className="rounded-lg border border-border bg-sidebar">
          <header className="border-b border-border px-4 py-2.5 font-semibold text-fg">{t("vaultview.credentials")}</header>
          {(credentials.data ?? []).length === 0 ? (
            <EmptyState icon={<KeyRound />} title={t("vaultview.noCreds")}>
              {t("vaultview.noCredsDesc")}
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
                      {t(KINDS.find((k) => k.value === c.kind)?.labelKey ?? "vaultview.kindOther")} · {c.hasSecret ? t("vaultview.secretStored") : t("vaultview.noSecretStored")} · {t("vaultview.updatedRel", { rel: formatRelative(c.updatedAt) })}
                    </div>
                  </div>
                  <Button size="icon" variant="ghost" aria-label={t("vaultview.editAria", { name: c.name })} onClick={() => setDialog({ open: true, editing: c })}>
                    <Pencil />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t("vaultview.deleteAria", { name: c.name })}
                    onClick={() => window.confirm(t("vaultview.deleteConfirm", { name: c.name })) && remove.mutate(c.id)}
                  >
                    <Trash2 />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-lg border border-border bg-sidebar">
          <header className="flex items-center justify-between border-b border-border px-4 py-2.5 font-semibold text-fg">
            <span>{t("vaultview.trustedHostKeys")}</span>
            {(knownHosts.data ?? []).length > 0 && (
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  try {
                    const text = await api.exportKnownHosts();
                    await navigator.clipboard.writeText(text);
                    toast.success(t("vaultview.hostKeysCopied"));
                  } catch (e) {
                    toast.error(toAppError(e).message);
                  }
                }}
              >
                <Download className="size-4" /> {t("vaultview.exportHostKeys")}
              </Button>
            )}
          </header>
          {(knownHosts.data ?? []).length === 0 ? (
            <EmptyState icon={<Fingerprint />} title={t("vaultview.noTrustedHosts")}>{t("vaultview.noTrustedHostsDesc")}</EmptyState>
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
                    aria-label={t("vaultview.forgetAria", { host: h.host })}
                    onClick={async () => {
                      if (!window.confirm(t("vaultview.forgetConfirm", { host: `${h.host}:${h.port}` }))) return;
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
