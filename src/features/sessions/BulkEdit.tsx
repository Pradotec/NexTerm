import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/input";
import { useFolders, useInvalidateSessions, useSessions } from "@/hooks/useData";
import { api } from "@/lib/ipc";
import { errorMessage } from "@/lib/errors";
import { ENVIRONMENTS, folderPath } from "@/lib/sessions";
import type { BulkSessionUpdate, Environment } from "@/types";
import { useT, type MessageKey } from "@/lib/i18n";

const UNCHANGED = "__unchanged__";

/** Changes folder, environment, favorite and tags of several sessions at once. */
export function BulkEditDialog({ ids, onClose }: { ids: string[] | null; onClose: () => void }) {
  const t = useT();
  const folders = useFolders().data ?? [];
  const sessions = useSessions().data ?? [];
  const invalidate = useInvalidateSessions();
  const [env, setEnv] = useState(UNCHANGED);
  const [folder, setFolder] = useState(UNCHANGED);
  const [favorite, setFavorite] = useState(UNCHANGED);
  const [addTags, setAddTags] = useState("");
  const [removeTags, setRemoveTags] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (ids) {
      setEnv(UNCHANGED);
      setFolder(UNCHANGED);
      setFavorite(UNCHANGED);
      setAddTags("");
      setRemoveTags(new Set());
    }
  }, [ids]);

  const selected = useMemo(() => sessions.filter((s) => ids?.includes(s.id)), [sessions, ids]);
  const tagsInSelection = useMemo(
    () => [...new Set(selected.flatMap((s) => s.tags))].sort((a, b) => a.localeCompare(b)),
    [selected],
  );
  const production = selected.filter((s) => s.environment === "production").length;

  const update: BulkSessionUpdate = {};
  if (env !== UNCHANGED) update.environment = env as Environment;
  if (folder !== UNCHANGED) update.folderId = folder || null;
  if (favorite !== UNCHANGED) update.favorite = favorite === "yes";
  const add = addTags
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  if (add.length) update.addTags = add;
  if (removeTags.size) update.removeTags = [...removeTags];
  const changes = Object.keys(update).length;

  const save = async () => {
    if (!ids) return;
    if (update.environment && update.environment !== "production" && production > 0) {
      if (!window.confirm(t("bulk.confirmProduction", { count: production }))) return;
    }
    setSaving(true);
    try {
      await api.bulkUpdateSessions(ids, update);
      invalidate();
      toast.success(t("bulk.updated", { count: ids.length }));
      onClose();
    } catch (e) {
      toast.error(t("bulk.updateFailed"), { description: errorMessage(e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={!!ids} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={t("bulk.title", { count: ids?.length ?? 0 })}
        description={t("bulk.description")}
      >
        <DialogBody className="grid grid-cols-2 gap-3">
          <Field label={t("bulk.environment")} htmlFor="bulk-env">
            <Select id="bulk-env" value={env} onChange={(e) => setEnv(e.target.value)}>
              <option value={UNCHANGED}>{t("common.unchanged")}</option>
              {ENVIRONMENTS.map((e) => (
                <option key={e.value} value={e.value}>
                  {t(`env.${e.value}` as MessageKey)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("bulk.folder")} htmlFor="bulk-folder">
            <Select id="bulk-folder" value={folder} onChange={(e) => setFolder(e.target.value)}>
              <option value={UNCHANGED}>{t("common.unchanged")}</option>
              <option value="">{t("common.root")}</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {folderPath(folders, f.id)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("bulk.favorite")} htmlFor="bulk-fav">
            <Select id="bulk-fav" value={favorite} onChange={(e) => setFavorite(e.target.value)}>
              <option value={UNCHANGED}>{t("common.unchanged")}</option>
              <option value="yes">{t("common.yes")}</option>
              <option value="no">{t("common.no")}</option>
            </Select>
          </Field>
          <Field label={t("bulk.addTags")} htmlFor="bulk-add" hint={t("bulk.addTagsHint")}>
            <Input id="bulk-add" value={addTags} onChange={(e) => setAddTags(e.target.value)} placeholder="web, eu-west" />
          </Field>
          {tagsInSelection.length > 0 && (
            <div className="col-span-2">
              <div className="mb-1 text-[0.85rem] font-medium text-fg-2">{t("bulk.removeTags")}</div>
              <div className="flex flex-wrap gap-1.5">
                {tagsInSelection.map((tag) => (
                  <label
                    key={tag}
                    className="flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-secondary px-2 py-1 text-[0.82rem]"
                  >
                    <input
                      type="checkbox"
                      aria-label={t("bulk.removeTag", { tag })}
                      checked={removeTags.has(tag)}
                      onChange={() =>
                        setRemoveTags((s) => {
                          const n = new Set(s);
                          if (n.has(tag)) n.delete(tag);
                          else n.add(tag);
                          return n;
                        })
                      }
                    />
                    {tag}
                  </label>
                ))}
              </div>
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button onClick={save} disabled={!changes || saving}>
            {t("bulk.apply", { count: ids?.length ?? 0 })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
