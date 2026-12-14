import { useEffect, useState } from "react";
import { AlertTriangle, FolderOpen, KeyRound, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/input";
import { useFolders, useInvalidateSessions } from "@/hooks/useData";
import { api } from "@/lib/ipc";
import { errorMessage } from "@/lib/errors";
import { folderPath } from "@/lib/sessions";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n";
import type { MobaPreview } from "@/types";

/** Imports sessions, folders and (with the master password) passwords from a
 *  MobaXterm `.mobaconf` export. Nothing in the file is executed. */
export function MobaXtermImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const t = useT();
  const [path, setPath] = useState("");
  const [preview, setPreview] = useState<MobaPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [folderId, setFolderId] = useState("");
  const [master, setMaster] = useState("");
  const folders = useFolders().data ?? [];
  const invalidate = useInvalidateSessions();

  const load = async (p: string) => {
    setLoading(true);
    setError(null);
    try {
      const r = await api.mobaxtermPreview(p);
      setPreview(r);
      setPath(r.path);
      setSelected(new Set(r.hosts.filter((h) => h.supported && !h.existing).map((h) => h.key)));
    } catch (e) {
      setPreview(null);
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) {
      setPreview(null);
      setError(null);
      setMaster("");
      setPath("");
    }
  }, [open]);

  const browse = async () => {
    const { pickFile } = await import("@/lib/dialogs");
    const p = await pickFile(t("moba.pickTitle"));
    if (p) load(p);
  };

  const anyPassword = preview?.hosts.some((h) => h.hasPassword && selected.has(h.key)) ?? false;

  const doImport = async () => {
    setImporting(true);
    try {
      const r = await api.mobaxtermImport(path, [...selected], folderId || null, master || null);
      invalidate();
      const bits = [t("moba.countSessions", { count: r.sessions })];
      if (r.passwords) bits.push(t("moba.countPasswords", { count: r.passwords }));
      if (r.folders) bits.push(t("moba.countFolders", { count: r.folders }));
      const notes: string[] = [...r.skipped];
      if (r.passwordsFailed) {
        notes.unshift(
          master
            ? t("moba.pwFailedCheck", { count: r.passwordsFailed })
            : t("moba.pwFailedEnter", { count: r.passwordsFailed }),
        );
      }
      toast.success(t("moba.imported", { items: bits.join(", ") }), {
        description: notes.slice(0, 5).join("\n") || undefined,
      });
      onOpenChange(false);
    } catch (e) {
      toast.error(t("moba.failed"), { description: errorMessage(e) });
    } finally {
      setImporting(false);
    }
  };

  const toggle = (key: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  const selectable = preview?.hosts.filter((h) => h.supported && !h.existing) ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t("moba.title")}
        description={t("moba.description")}
        className="w-[760px]"
      >
        <DialogBody className="space-y-3">
          <div className="flex items-end gap-2">
            <Field label={t("moba.configFile")} htmlFor="moba-path" className="flex-1">
              <Input
                id="moba-path"
                value={path}
                placeholder="MobaXterm_configuration.mobaconf"
                onChange={(e) => setPath(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && path && load(path)}
                className="font-mono text-[0.85rem]"
              />
            </Field>
            <Button variant="secondary" onClick={() => path && load(path)} disabled={loading || !path}>
              {t("moba.load")}
            </Button>
            <Button variant="secondary" onClick={browse} aria-label={t("moba.browse")}>
              <FolderOpen />
            </Button>
          </div>

          {loading ? (
            <div className="flex items-center gap-2 py-6 text-fg-2">
              <Loader2 className="size-4 animate-spin text-accent" /> {t("common.reading")}
            </div>
          ) : error ? (
            <div className="rounded-md border border-error/40 bg-error/10 p-3 text-[0.88rem] text-error">{error}</div>
          ) : preview && preview.hosts.length === 0 ? (
            <div className="py-6 text-center text-[0.88rem] text-muted">{t("moba.noSessions")}</div>
          ) : preview ? (
            <div className="max-h-[42vh] overflow-auto rounded-md border border-border">
              <table className="w-full text-[0.85rem]">
                <thead className="sticky top-0 bg-secondary text-left text-[0.78rem] text-muted">
                  <tr>
                    <th className="w-8 px-2 py-1.5">
                      <input
                        type="checkbox"
                        aria-label={t("moba.selectAll")}
                        checked={selectable.length > 0 && selectable.every((h) => selected.has(h.key))}
                        onChange={(e) => setSelected(new Set(e.target.checked ? selectable.map((h) => h.key) : []))}
                      />
                    </th>
                    <th className="px-2 py-1.5 font-medium">{t("moba.colSession")}</th>
                    <th className="px-2 py-1.5 font-medium">{t("moba.colFolder")}</th>
                    <th className="px-2 py-1.5 font-medium">{t("moba.colType")}</th>
                    <th className="px-2 py-1.5 font-medium">{t("moba.colAddress")}</th>
                    <th className="px-2 py-1.5 font-medium">{t("moba.colUser")}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.hosts.map((h) => {
                    const disabled = !h.supported || h.existing;
                    return (
                      <tr key={h.key} className={cn("border-t border-border/60 align-top", disabled && "opacity-55")}>
                        <td className="px-2 py-1.5">
                          <input
                            type="checkbox"
                            aria-label={t("moba.importAria", { name: h.name })}
                            disabled={disabled}
                            checked={selected.has(h.key)}
                            onChange={() => toggle(h.key)}
                          />
                        </td>
                        <td className="px-2 py-1.5">
                          <div className="flex items-center gap-1.5 font-medium text-fg">
                            {h.name}
                            {h.hasPassword && (
                              <KeyRound className="size-3 text-success" aria-label={t("moba.hasPassword")} />
                            )}
                          </div>
                          {h.existing && <div className="text-[0.76rem] text-muted">{t("moba.alreadyPresent")}</div>}
                          {h.unsupported.length > 0 && (
                            <div className="mt-0.5 flex items-start gap-1 text-[0.76rem] text-warning">
                              <AlertTriangle className="mt-0.5 size-3 shrink-0" />
                              <span>{h.unsupported.join(", ")}</span>
                            </div>
                          )}
                        </td>
                        <td className="px-2 py-1.5 text-fg-2">{h.folder || "—"}</td>
                        <td className="px-2 py-1.5 uppercase text-[0.76rem] text-fg-2">{h.protocol}</td>
                        <td className="px-2 py-1.5 font-mono text-[0.8rem] text-fg-2">
                          {h.host}
                          {h.port ? `:${h.port}` : ""}
                        </td>
                        <td className="px-2 py-1.5 text-fg-2">{h.username ?? "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="rounded-md border border-dashed border-border p-4 text-center text-[0.85rem] text-muted">
              {t("moba.empty")}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <Field label={t("moba.putIn")} htmlFor="moba-folder">
              <Select id="moba-folder" value={folderId} onChange={(e) => setFolderId(e.target.value)}>
                <option value="">{t("common.root")}</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {folderPath(folders, f.id)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t("moba.master")} htmlFor="moba-master">
              <Input
                id="moba-master"
                type="password"
                autoComplete="off"
                value={master}
                placeholder={anyPassword ? t("moba.masterRequired") : t("moba.masterOptional")}
                onChange={(e) => setMaster(e.target.value)}
              />
            </Field>
          </div>
          <p className="text-[0.8rem] text-muted">{t("moba.note")}</p>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button onClick={doImport} disabled={!preview || selected.size === 0 || importing}>
            <Upload /> {t("moba.importSessions", { count: selected.size })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
