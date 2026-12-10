// Shared password / passphrase / host-key prompting for features that open
// their own SSH connection (SFTP, tunnels, monitoring, multi-execution).

import { create } from "zustand";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import type { HostKeyPrompt } from "@/types";
import { HostKeyDialog, SecretPrompt } from "@/features/terminal/prompts";

export type OneTimeSecret = { password?: string; passphrase?: string } | null;

type Pending =
  | { type: "secret"; kind: "password" | "passphrase"; title: string; message: string; resolve: (v: string | null) => void }
  | { type: "hostkey"; prompt: HostKeyPrompt; resolve: (v: boolean) => void };

const usePending = create<{ pending: Pending | null }>(() => ({ pending: null }));

function askSecret(kind: "password" | "passphrase", title: string, message: string) {
  return new Promise<string | null>((resolve) =>
    usePending.setState({ pending: { type: "secret", kind, title, message, resolve } }),
  );
}

function askHostKey(prompt: HostKeyPrompt) {
  return new Promise<boolean>((resolve) => usePending.setState({ pending: { type: "hostkey", prompt, resolve } }));
}

/**
 * Runs `fn`, answering "password required" and "unknown host key" errors by
 * asking the user, then retrying. Returns null when the user cancels.
 * Secrets typed here are used once and never stored.
 */
export async function runWithSshPrompts<T>(title: string, fn: (secret: OneTimeSecret) => Promise<T>): Promise<T | null> {
  let secret: OneTimeSecret = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      return await fn(secret);
    } catch (raw) {
      const e = toAppError(raw);
      if (e.kind === "auth_required") {
        const value = await askSecret("password", title, e.message);
        if (value === null) return null;
        secret = { password: value };
      } else if (e.kind === "ssh" && /passphrase is required/.test(e.message)) {
        const value = await askSecret("passphrase", title, e.message);
        if (value === null) return null;
        secret = { passphrase: value };
      } else if (e.kind === "host_key_unknown" && e.hostKey) {
        if (!(await askHostKey(e.hostKey))) return null;
        await api.trustHostKey(e.hostKey);
      } else {
        throw e;
      }
    }
  }
  return null;
}

export function SshPromptHost() {
  const pending = usePending((s) => s.pending);
  const done = () => usePending.setState({ pending: null });
  return (
    <>
      <SecretPrompt
        open={pending?.type === "secret"}
        title={pending?.type === "secret" ? pending.title : ""}
        message={pending?.type === "secret" ? pending.message : ""}
        kind={pending?.type === "secret" ? pending.kind : "password"}
        onSubmit={(v) => {
          if (pending?.type === "secret") pending.resolve(v);
          done();
        }}
        onCancel={() => {
          if (pending?.type === "secret") pending.resolve(null);
          done();
        }}
      />
      <HostKeyDialog
        prompt={pending?.type === "hostkey" ? pending.prompt : null}
        onTrust={() => {
          if (pending?.type === "hostkey") pending.resolve(true);
          done();
        }}
        onCancel={() => {
          if (pending?.type === "hostkey") pending.resolve(false);
          done();
        }}
      />
    </>
  );
}
