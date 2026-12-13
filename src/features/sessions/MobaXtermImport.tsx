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
import type { MobaPreview } from "@/types";

/** Imports sessions, folders and (with the master password) passwords from a
 *  MobaXterm `.mobaconf` export. Nothing in the file is executed. */
export function MobaXtermImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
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
    const p = await pickFile("Choose a MobaXterm .mobaconf file");
    if (p) load(p);
  };

  const anyPassword = preview?.hosts.some((h) => h.hasPassword && selected.has(h.key)) ?? false;

  const doImport = async () => {
    setImporting(true);
    try {
      const r = await api.mobaxtermImport(path, [...selected], folderId || null, master || null);
      invalidate();
      const bits = [`${r.sessions} session(s)`];
      if (r.passwords) bits.push(`${r.passwords} password(s)`);
      if (r.folders) bits.push(`${r.folders} folder(s)`);
      const notes: string[] = [...r.skipped];
      if (r.passwordsFailed) {
        notes.unshift(
          master
            ? `${r.passwordsFailed} password(s) could not be decrypted — check the master password.`
            : `${r.passwordsFailed} session(s) have a saved password — enter the master password to import it.`,
        );
      }
      toast.success(`Imported ${bits.join(", ")}`, { description: notes.slice(0, 5).join("\n") || undefined });
      onOpenChange(false);
    } catch (e) {
      toast.error("Import failed", { description: errorMessage(e) });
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
        title="Import from MobaXterm"
        description="Sessions, folders and saved passwords from a .mobaconf export. Nothing in the file is run."
        className="w-[760px]"
      >
        <DialogBody className="space-y-3">
          <div className="flex items-end gap-2">
            <Field label="MobaXterm configuration file (.mobaconf)" htmlFor="moba-path" className="flex-1">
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
              Load
            </Button>
            <Button variant="secondary" onClick={browse} aria-label="Browse for a .mobaconf file">
              <FolderOpen />
            </Button>
          </div>

          {loading ? (
            <div className="flex items-center gap-2 py-6 text-fg-2">
              <Loader2 className="size-4 animate-spin text-accent" /> Reading…
            </div>
          ) : error ? (
            <div className="rounded-md border border-error/40 bg-error/10 p-3 text-[0.88rem] text-error">{error}</div>
          ) : preview && preview.hosts.length === 0 ? (
            <div className="py-6 text-center text-[0.88rem] text-muted">No sessions found in this file.</div>
          ) : preview ? (
            <div className="max-h-[42vh] overflow-auto rounded-md border border-border">
              <table className="w-full text-[0.85rem]">
                <thead className="sticky top-0 bg-secondary text-left text-[0.78rem] text-muted">
                  <tr>
                    <th className="w-8 px-2 py-1.5">
                      <input
                        type="checkbox"
                        aria-label="Select all importable sessions"
                        checked={selectable.length > 0 && selectable.every((h) => selected.has(h.key))}
                        onChange={(e) => setSelected(new Set(e.target.checked ? selectable.map((h) => h.key) : []))}
                      />
                    </th>
                    <th className="px-2 py-1.5 font-medium">Session</th>
                    <th className="px-2 py-1.5 font-medium">Folder</th>
                    <th className="px-2 py-1.5 font-medium">Type</th>
                    <th className="px-2 py-1.5 font-medium">Address</th>
                    <th className="px-2 py-1.5 font-medium">User</th>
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
                            aria-label={`Import ${h.name}`}
                            disabled={disabled}
                            checked={selected.has(h.key)}
                            onChange={() => toggle(h.key)}
                          />
                        </td>
                        <td className="px-2 py-1.5">
                          <div className="flex items-center gap-1.5 font-medium text-fg">
                            {h.name}
                            {h.hasPassword && (
                              <KeyRound className="size-3 text-success" aria-label="Has a saved password" />
                            )}
                          </div>
                          {h.existing && <div className="text-[0.76rem] text-muted">Already in NexTerm</div>}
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
              Choose your <span className="font-mono">MobaXterm_configuration.mobaconf</span> file (MobaXterm → Settings
              → Export) to see what can be imported.
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <Field label="Put the new sessions in" htmlFor="moba-folder">
              <Select id="moba-folder" value={folderId} onChange={(e) => setFolderId(e.target.value)}>
                <option value="">(root)</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {folderPath(folders, f.id)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Master password (to decrypt saved passwords)" htmlFor="moba-master">
              <Input
                id="moba-master"
                type="password"
                autoComplete="off"
                value={master}
                placeholder={anyPassword ? "Required for the saved passwords" : "Only if your file has one"}
                onChange={(e) => setMaster(e.target.value)}
              />
            </Field>
          </div>
          <p className="text-[0.8rem] text-muted">
            Passwords are decrypted on your machine and stored in the OS credential vault — never written to the
            database in clear, never logged. Saved passwords without a master password can only be read on the original
            Windows machine. Private-key files are not embedded in a .mobaconf; attach them in the SSH key manager after
            import.
          </p>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={doImport} disabled={!preview || selected.size === 0 || importing}>
            <Upload /> Import {selected.size} session{selected.size === 1 ? "" : "s"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
