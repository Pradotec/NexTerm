// Quick-send UI: a searchable snippet picker (opened from the command palette or
// the terminal context menu) and the confirm step for destructive commands.
// `openSnippetSend()` opens the picker; `openSnippetSend(id)` sends one snippet.

import { useEffect, useState } from "react";
import { Command } from "cmdk";
import { Dialog as D } from "radix-ui";
import { Send } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { useSessions, useSnippets } from "@/hooks/useData";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { useT } from "@/lib/i18n";
import type { Session, Snippet } from "@/types";
import { expandForTarget, sendSnippetToTerminals, snippetTargets, type SnippetTargeting } from "./send";

const EVENT = "nexterm:snippet-send";

/** Opens the snippet picker, or sends a specific snippet when `snippetId` is given. */
export function openSnippetSend(snippetId?: string) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { snippetId } }));
}

interface Confirm {
  snippet: Snippet;
  targeting: SnippetTargeting;
  preview: string;
  reason: string;
}

const itemClass =
  "flex cursor-default items-center gap-2.5 rounded-md px-2.5 py-2 text-fg-2 data-[selected=true]:bg-selected data-[selected=true]:text-fg [&>svg]:size-4";

export function SnippetQuickSendHost() {
  const tr = useT();
  const snippets = useSnippets();
  const sessions = useSessions();
  const [picking, setPicking] = useState<SnippetTargeting | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  const sessionList: Session[] = sessions.data ?? [];

  const send = async (snippet: Snippet, targeting: SnippetTargeting, confirmDangerous: boolean) => {
    try {
      const { sent, skipped } = await sendSnippetToTerminals(snippet, targeting.targets, sessionList, confirmDangerous);
      if (sent > 0) {
        toast.success(tr("snippets.sent", { name: snippet.name, label: targeting.label }));
        if (skipped > 0) toast.warning(tr("snippets.someSkipped", { count: skipped }));
      } else {
        toast.warning(tr("snippets.noTarget"));
      }
    } catch (e) {
      toast.error(toAppError(e).message);
    }
  };

  const trySend = async (snippet: Snippet, targeting: SnippetTargeting) => {
    // Expand per target, then ask the backend whether any expansion is destructive.
    const commands = [...new Set(targeting.targets.map((t) => expandForTarget(snippet.command, t, sessionList)))];
    const reason = await api.checkDangerous(commands).catch(() => null);
    if (reason) {
      const preview = targeting.targets[0]
        ? expandForTarget(snippet.command, targeting.targets[0], sessionList)
        : snippet.command;
      setConfirm({ snippet, targeting, preview, reason });
    } else {
      await send(snippet, targeting, false);
    }
  };

  useEffect(() => {
    const onOpen = async (e: Event) => {
      const id = (e as CustomEvent<{ snippetId?: string }>).detail?.snippetId;
      const targeting = snippetTargets();
      if (targeting.targets.length === 0) {
        toast.warning(tr("snippets.noTarget"));
        return;
      }
      if (id) {
        const snippet = (snippets.data ?? []).find((s) => s.id === id);
        if (snippet) await trySend(snippet, targeting);
        return;
      }
      setPicking(targeting);
    };
    window.addEventListener(EVENT, onOpen);
    return () => window.removeEventListener(EVENT, onOpen);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snippets.data, sessionList]);

  const list = snippets.data ?? [];

  return (
    <>
      <D.Root open={!!picking} onOpenChange={(o) => !o && setPicking(null)}>
        <D.Portal>
          <D.Overlay className="fixed inset-0 z-50 bg-black/40" />
          <D.Content className="fixed top-[14vh] left-1/2 z-50 w-[560px] max-w-[94vw] -translate-x-1/2 overflow-hidden rounded-lg border border-border bg-sidebar shadow-2xl">
            <D.Title className="px-4 pt-3 text-[0.9rem] font-semibold text-fg">{tr("snippets.sendTitle")}</D.Title>
            <D.Description className="px-4 pb-1 text-[0.8rem] text-muted">
              {picking ? tr("snippets.target", { label: picking.label }) : ""}
            </D.Description>
            <Command
              label={tr("snippets.sendTitle")}
              filter={(value, search) =>
                search
                  .toLowerCase()
                  .split(/\s+/)
                  .filter(Boolean)
                  .every((part) => value.toLowerCase().includes(part))
                  ? 1
                  : 0
              }
            >
              <Command.Input
                autoFocus
                placeholder={tr("snippets.sendInputPlaceholder")}
                className="h-11 w-full border-y border-border bg-transparent px-4 text-[0.95rem] text-fg outline-none placeholder:text-muted"
              />
              <Command.List className="max-h-[360px] overflow-y-auto p-2">
                <Command.Empty className="px-3 py-6 text-center text-muted">
                  {list.length === 0 ? tr("snippets.noneToSend") : tr("snippets.noMatches")}
                </Command.Empty>
                {list.map((s) => (
                  <Command.Item
                    key={s.id}
                    value={`${s.name} ${s.folder ?? ""} ${s.command}`}
                    onSelect={() => {
                      const targeting = picking;
                      setPicking(null);
                      if (targeting) void trySend(s, targeting);
                    }}
                    className={itemClass}
                  >
                    <Send />
                    <div className="flex min-w-0 flex-col">
                      <span className="text-fg">{s.name}</span>
                      <span className="truncate font-mono text-[0.78rem] text-muted">{s.command}</span>
                    </div>
                    {s.folder && <span className="ml-auto shrink-0 text-[0.75rem] text-muted">{s.folder}</span>}
                  </Command.Item>
                ))}
              </Command.List>
            </Command>
          </D.Content>
        </D.Portal>
      </D.Root>

      <Dialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent
          title={tr("snippets.dangerTitle")}
          description={confirm ? tr("snippets.target", { label: confirm.targeting.label }) : ""}
          className="w-[520px]"
        >
          <DialogBody className="space-y-2">
            {confirm && (
              <p className="rounded border border-error/40 bg-error/10 px-3 py-2 text-error">⚠ {confirm.reason}</p>
            )}
            <pre className="max-h-48 overflow-auto rounded bg-bg px-3 py-2 font-mono text-[0.8rem] text-fg-2">
              {confirm?.preview}
            </pre>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              {tr("common.cancel")}
            </Button>
            <Button
              autoFocus
              variant="danger"
              onClick={() => {
                if (!confirm) return;
                const c = confirm;
                setConfirm(null);
                void send(c.snippet, c.targeting, true);
              }}
            >
              <Send /> {tr("snippets.dangerSend")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
