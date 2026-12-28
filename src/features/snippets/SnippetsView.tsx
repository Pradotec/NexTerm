import { useMemo, useState } from "react";
import { Copy, FileCode2, FolderClosed, Pencil, Plus, ScrollText, Search, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { toAppError } from "@/lib/errors";
import { useSnippetMutations, useSnippets } from "@/hooks/useData";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/input";
import { Badge, EmptyState } from "@/components/ui/misc";
import { Card, PageHeader } from "@/components/ui/page";
import { confirmDialog } from "@/components/ui/prompt";
import { writeClipboard } from "@/lib/clipboard";
import { formatRelative } from "@/lib/utils";
import { t, useT } from "@/lib/i18n";
import { openSnippetSend } from "./quickSend";
import { hasPlaceholders } from "./placeholders";
import type { Snippet, SnippetInput } from "@/types";

const blank = (): SnippetInput => ({ name: "", command: "", description: null, folder: null });

/** Validates a snippet the same way the backend does, for instant feedback. */
export function validateSnippet(input: SnippetInput): string | null {
  if (!input.name.trim()) return t("snippets.errName");
  if (!input.command.trim()) return t("snippets.errCommand");
  return null;
}

function SnippetDialog({ editing, onClose }: { editing: Snippet | null | "new"; onClose: () => void }) {
  const tr = useT();
  const { create, update } = useSnippetMutations();
  const [form, setForm] = useState<SnippetInput>(blank());
  const [last, setLast] = useState<Snippet | "new" | null>(null);
  const open = editing !== null;

  // Seed the form whenever the target changes (create vs. a specific snippet).
  if (editing !== last) {
    setLast(editing);
    setForm(
      editing && editing !== "new"
        ? { name: editing.name, command: editing.command, description: editing.description, folder: editing.folder }
        : blank(),
    );
  }

  const set = (patch: Partial<SnippetInput>) => setForm((f) => ({ ...f, ...patch }));

  const submit = async () => {
    const err = validateSnippet(form);
    if (err) return toast.error(err);
    try {
      if (editing && editing !== "new") {
        await update.mutateAsync({ id: editing.id, input: form });
        toast.success(tr("snippets.updated", { name: form.name.trim() }));
      } else {
        await create.mutateAsync(form);
        toast.success(tr("snippets.created", { name: form.name.trim() }));
      }
      onClose();
    } catch (e) {
      toast.error(toAppError(e).message);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={editing && editing !== "new" ? tr("snippets.editTitle") : tr("snippets.createTitle")}
        className="w-[520px]"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <DialogBody className="space-y-3">
            <Field label={tr("snippets.name")} htmlFor="sn-name">
              <Input
                id="sn-name"
                autoFocus
                value={form.name}
                onChange={(e) => set({ name: e.target.value })}
                placeholder={tr("snippets.namePlaceholder")}
              />
            </Field>
            <Field label={tr("snippets.command")} htmlFor="sn-cmd" hint={tr("snippets.commandHint")}>
              <Textarea
                id="sn-cmd"
                rows={3}
                spellCheck={false}
                className="font-mono text-[0.85rem]"
                value={form.command}
                onChange={(e) => set({ command: e.target.value })}
                placeholder={tr("snippets.commandPlaceholder")}
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={tr("snippets.folder")} htmlFor="sn-folder">
                <Input
                  id="sn-folder"
                  value={form.folder ?? ""}
                  onChange={(e) => set({ folder: e.target.value || null })}
                  placeholder={tr("snippets.folderPlaceholder")}
                />
              </Field>
              <Field label={tr("snippets.description")} htmlFor="sn-desc">
                <Input
                  id="sn-desc"
                  value={form.description ?? ""}
                  onChange={(e) => set({ description: e.target.value || null })}
                  placeholder={tr("snippets.descriptionPlaceholder")}
                />
              </Field>
            </div>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              {tr("common.cancel")}
            </Button>
            <Button type="submit" disabled={create.isPending || update.isPending}>
              {tr("common.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SnippetCard({ s, onEdit, onDelete }: { s: Snippet; onEdit: () => void; onDelete: () => void }) {
  const tr = useT();
  return (
    <Card className="p-4" data-testid="snippet">
      <div className="flex items-start gap-3">
        <div className="rounded-md bg-panel p-2 text-accent">
          <ScrollText className="size-5" />
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-fg">{s.name}</span>
            {hasPlaceholders(s.command) && <Badge color="var(--color-accent)">{tr("snippets.hasPlaceholders")}</Badge>}
          </div>
          {s.description && <div className="truncate text-[0.82rem] text-fg-2">{s.description}</div>}
          <pre className="mt-1 overflow-x-auto rounded bg-bg px-3 py-2 font-mono text-[0.78rem] whitespace-pre-wrap text-fg-2 select-all">
            {s.command}
          </pre>
          <div className="text-[0.75rem] text-muted">
            {tr("snippets.updatedRel", { rel: formatRelative(s.updatedAt) })}
          </div>
        </div>
        <div className="flex shrink-0 gap-1">
          <Button
            size="icon"
            variant="ghost"
            aria-label={tr("snippets.sendAria", { name: s.name })}
            onClick={() => openSnippetSend(s.id)}
          >
            <Send />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={tr("snippets.copyAria", { name: s.name })}
            onClick={() => writeClipboard(s.command).then(() => toast.success(tr("snippets.copied")))}
          >
            <Copy />
          </Button>
          <Button size="icon" variant="ghost" aria-label={tr("snippets.editAria", { name: s.name })} onClick={onEdit}>
            <Pencil />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={tr("snippets.deleteAria", { name: s.name })}
            onClick={onDelete}
          >
            <Trash2 />
          </Button>
        </div>
      </div>
    </Card>
  );
}

export function SnippetsView() {
  const tr = useT();
  const snippets = useSnippets();
  const { remove } = useSnippetMutations();
  const [editing, setEditing] = useState<Snippet | null | "new">(null);
  const [query, setQuery] = useState("");

  const list = snippets.data ?? [];
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((s) =>
      [s.name, s.command, s.description ?? "", s.folder ?? ""].some((v) => v.toLowerCase().includes(q)),
    );
  }, [list, query]);

  // Group by folder; "Ungrouped" last.
  const groups = useMemo(() => {
    const map = new Map<string | null, Snippet[]>();
    for (const s of filtered) {
      const key = s.folder ?? null;
      (map.get(key) ?? map.set(key, []).get(key)!).push(s);
    }
    return [...map.entries()].sort((a, b) => {
      if (a[0] === null) return 1;
      if (b[0] === null) return -1;
      return a[0].localeCompare(b[0]);
    });
  }, [filtered]);

  const onDelete = async (s: Snippet) => {
    const ok = await confirmDialog({
      title: tr("snippets.deleteTitle", { name: s.name }),
      message: tr("snippets.deleteMessage"),
      confirmLabel: tr("common.delete"),
      danger: true,
    });
    if (!ok) return;
    remove.mutate(s.id);
  };

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        icon={<ScrollText />}
        title={tr("snippets.title")}
        description={tr("snippets.subtitle")}
        actions={
          <Button onClick={() => setEditing("new")}>
            <Plus /> {tr("snippets.new")}
          </Button>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-5xl space-y-4">
          {list.length > 0 && (
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={tr("snippets.search")}
                aria-label={tr("snippets.search")}
                className="pl-9"
              />
            </div>
          )}

          {list.length === 0 ? (
            <Card>
              <EmptyState
                icon={<FileCode2 />}
                title={tr("snippets.emptyTitle")}
                action={<Button onClick={() => setEditing("new")}>{tr("snippets.newFirst")}</Button>}
              >
                {tr("snippets.emptyDesc")}
              </EmptyState>
            </Card>
          ) : filtered.length === 0 ? (
            <Card>
              <EmptyState icon={<Search />} title={tr("snippets.noMatches")} />
            </Card>
          ) : (
            groups.map(([folder, items]) => (
              <div key={folder ?? "__ungrouped"} className="space-y-2">
                <div className="flex items-center gap-1.5 px-1 text-[0.78rem] font-medium tracking-wide text-muted uppercase">
                  <FolderClosed className="size-3.5" />
                  {folder ?? tr("snippets.ungrouped")}
                </div>
                {items.map((s) => (
                  <SnippetCard key={s.id} s={s} onEdit={() => setEditing(s)} onDelete={() => onDelete(s)} />
                ))}
              </div>
            ))
          )}
        </div>
      </div>
      <SnippetDialog editing={editing} onClose={() => setEditing(null)} />
    </div>
  );
}
