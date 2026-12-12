import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { LockKeyhole } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { errorMessage } from "@/lib/errors";
import { qk, useVaultInfo } from "@/hooks/useData";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";

const OPEN_EVENT = "nexterm:vault-unlock";
export const openVaultUnlock = () => window.dispatchEvent(new Event(OPEN_EVENT));

/**
 * Master-password dialog for the encrypted file vault (used when the OS has no credential
 * store). Opens once at startup while the vault is locked, and on demand afterwards.
 */
export function VaultUnlockHost() {
  const vault = useVaultInfo();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const asked = useRef(false);
  const info = vault.data;
  const creating = info?.kind === "file" && !info.initialized;

  useEffect(() => {
    if (info?.kind === "file" && info.locked && !asked.current) {
      asked.current = true;
      setOpen(true);
    }
  }, [info]);

  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener(OPEN_EVENT, on);
    return () => window.removeEventListener(OPEN_EVENT, on);
  }, []);

  const close = (v: boolean) => {
    setOpen(v);
    if (!v) {
      setPassword("");
      setConfirm("");
      setError(null);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating && password.length < 8) return setError("Use at least 8 characters.");
    if (creating && password !== confirm) return setError("The two passwords differ.");
    setBusy(true);
    try {
      await api.vaultUnlock(password);
      await qc.invalidateQueries({ queryKey: qk.vault });
      toast.success(creating ? "Encrypted vault created" : "Vault unlocked");
      close(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (info?.kind !== "file") return null;
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        className="w-[440px]"
        title={creating ? "Create the encrypted vault" : "Unlock the vault"}
        description={
          creating
            ? "No OS credential store was found. Your passwords will be kept in a file encrypted with this master password."
            : "Enter the master password of your encrypted vault to use saved passwords."
        }
      >
        <form onSubmit={submit}>
          <DialogBody className="space-y-3">
            <Field label="Master password" htmlFor="vault-password" error={creating ? null : error}>
              <Input
                id="vault-password"
                type="password"
                autoFocus
                autoComplete={creating ? "new-password" : "current-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
            {creating && (
              <Field
                label="Confirm master password"
                htmlFor="vault-confirm"
                error={error}
                hint="It cannot be recovered: if you forget it, the saved passwords are lost."
              >
                <Input
                  id="vault-confirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                />
              </Field>
            )}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => close(false)}>
              Later
            </Button>
            <Button type="submit" disabled={busy || !password}>
              <LockKeyhole /> {creating ? "Create vault" : "Unlock"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
