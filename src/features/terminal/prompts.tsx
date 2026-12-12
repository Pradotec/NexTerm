import { useState } from "react";
import { KeyRound, ShieldAlert } from "lucide-react";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { HostKeyPrompt } from "@/types";

/** Asks for a one-time password / passphrase. The value is sent once and never stored. */
export function SecretPrompt({
  open,
  title,
  message,
  kind,
  onSubmit,
  onCancel,
}: {
  open: boolean;
  title: string;
  message: string;
  kind: "password" | "passphrase";
  onSubmit: (secret: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState("");
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onCancel()}>
      <DialogContent title={title} description={message} className="w-[420px]">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const v = value;
            setValue("");
            onSubmit(v);
          }}
        >
          <DialogBody>
            <div className="flex items-center gap-3">
              <KeyRound className="size-5 shrink-0 text-accent" />
              <Input
                type="password"
                autoFocus
                aria-label={kind === "password" ? "Password" : "Key passphrase"}
                placeholder={kind === "password" ? "Password" : "Key passphrase"}
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </div>
            <p className="mt-2 text-[0.8rem] text-muted">
              Used for this connection only. To remember it, attach a credential from the vault to the session.
            </p>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="submit">Connect</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Explicit host-key trust decision. Unknown hosts are never trusted silently. */
export function HostKeyDialog({
  prompt,
  onTrust,
  onCancel,
}: {
  prompt: HostKeyPrompt | null;
  onTrust: () => void;
  onCancel: () => void;
}) {
  const rdp = prompt?.keyType === "rdp-tls-certificate";
  return (
    <Dialog open={!!prompt} onOpenChange={(o) => !o && onCancel()}>
      <DialogContent
        title={rdp ? "Unknown RDP certificate" : "Unknown host key"}
        description="NexTerm has never connected to this server before."
        className="w-[520px]"
      >
        {prompt && (
          <>
            <DialogBody className="space-y-3">
              <div className="flex gap-3">
                <ShieldAlert className="mt-0.5 size-5 shrink-0 text-warning" />
                {rdp ? (
                  <p className="text-fg-2">
                    <span className="font-medium text-fg">{prompt.host}:{prompt.port}</span> presents a certificate this computer
                    does not trust (usually a self-signed one). Your password is only sent after you accept it. Compare the SHA-256
                    fingerprint with the one the server administrator gives you before trusting it.
                  </p>
                ) : (
                  <p className="text-fg-2">
                    The authenticity of <span className="font-medium text-fg">{prompt.host}:{prompt.port}</span> can't be
                    established. Verify the fingerprint with the server administrator (or run{" "}
                    <code className="rounded bg-secondary px-1 font-mono text-[0.85em]">ssh-keygen -lf /etc/ssh/ssh_host_*_key.pub</code>{" "}
                    on the server) before trusting it.
                  </p>
                )}
              </div>
              <div className="rounded-md border border-border bg-secondary p-3">
                <div className="text-[0.78rem] text-muted uppercase">{rdp ? "TLS certificate (SHA-256)" : prompt.keyType}</div>
                <div data-selectable className="mt-1 font-mono text-[0.9rem] break-all text-fg">
                  {prompt.fingerprint}
                </div>
              </div>
            </DialogBody>
            <DialogFooter>
              <Button variant="ghost" onClick={onCancel}>
                Cancel
              </Button>
              <Button onClick={onTrust}>Trust and connect</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
