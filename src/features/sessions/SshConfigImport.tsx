import { useEffect, useState } from "react";
import { AlertTriangle, FileCode2, FolderOpen, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/input";
import { useFolders, useInvalidateSessions } from "@/hooks/useData";
import { api } from "@/lib/ipc";
import { errorMessage } from "@/lib/errors";
import { folderPath } from "@/lib/sessions";
import { cn } from "@/lib/utils";
import type { SshConfigPreview } from "@/types";

/** Imports hosts from an OpenSSH client configuration (default ~/.ssh/config). */
export function SshConfigImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const [path, setPath] = useState("");
  const [preview, setPreview] = useState<SshConfigPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [folderId, setFolderId] = useState("");
  const folders = useFolders().data ?? [];
  const invalidate = useInvalidateSessions();

  const load = async (p: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const r = await api.sshConfigPreview(p);
      setPreview(r);
      setPath(r.path);
      const existing = new Set(r.existing.map((a) => a.toLowerCase()));
      setSelected(new Set(r.hosts.map((h) => h.alias).filter((a) => !existing.has(a.toLowerCase()))));
    } catch (e) {
      setPreview(null);
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) load(null);
    else {
      setPreview(null);
      setError(null);
    }
  }, [open]);

  const browse = async () => {
    const { pickFile } = await import("@/lib/dialogs");
    const p = await pickFile("Choose an OpenSSH config file");
    if (p) load(p);
  };

  const doImport = async () => {
    setImporting(true);
    try {
      const r = await api.sshConfigImport(path || null, [...selected], folderId || null);
      invalidate();
      toast.success(`Imported ${r.sessions} session(s) from the SSH config`, {
        description: r.skipped.length ? r.skipped.slice(0, 4).join("\n") : undefined,
      });
      onOpenChange(false);
    } catch (e) {
      toast.error("Import failed", { description: errorMessage(e) });
    } finally {
      setImporting(false);
    }
  };

  const existing = new Set((preview?.existing ?? []).map((a) => a.toLowerCase()));
  const toggle = (alias: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(alias)) n.delete(alias);
      else n.add(alias);
      return n;
    });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Import from OpenSSH config"
        description="Hosts from ~/.ssh/config become SSH sessions. Nothing in the file is executed."
        className="w-[720px]"
      >
        <DialogBody className="space-y-3">
          <div className="flex items-end gap-2">
            <Field label="Configuration file" htmlFor="sshcfg-path" className="flex-1">
              <Input
                id="sshcfg-path"
                value={path}
                onChange={(e) => setPath(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && load(path)}
                className="font-mono text-[0.85rem]"
              />
            </Field>
            <Button variant="secondary" onClick={() => load(path)} disabled={loading}>
              Reload
            </Button>
            <Button variant="secondary" onClick={browse} aria-label="Browse for a config file">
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
            <div className="py-6 text-center text-[0.88rem] text-muted">No concrete Host entries found in this file.</div>
          ) : preview ? (
            <div className="max-h-[46vh] overflow-auto rounded-md border border-border">
              <table className="w-full text-[0.85rem]">
                <thead className="sticky top-0 bg-secondary text-left text-[0.78rem] text-muted">
                  <tr>
                    <th className="w-8 px-2 py-1.5">
                      <input
                        type="checkbox"
                        aria-label="Select all hosts"
                        checked={preview.hosts.every((h) => selected.has(h.alias) || existing.has(h.alias.toLowerCase()))}
                        onChange={(e) =>
                          setSelected(
                            new Set(
                              e.target.checked
                                ? preview.hosts.map((h) => h.alias).filter((a) => !existing.has(a.toLowerCase()))
                                : [],
                            ),
                          )
                        }
                      />
                    </th>
                    <th className="px-2 py-1.5 font-medium">Host</th>
                    <th className="px-2 py-1.5 font-medium">Address</th>
                    <th className="px-2 py-1.5 font-medium">User</th>
                    <th className="px-2 py-1.5 font-medium">Via</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.hosts.map((h) => {
                    const dup = existing.has(h.alias.toLowerCase());
                    return (
                      <tr key={h.alias} className={cn("border-t border-border/60 align-top", dup && "opacity-55")}>
                        <td className="px-2 py-1.5">
                          <input
                            type="checkbox"
                            aria-label={`Import ${h.alias}`}
                            disabled={dup}
                            checked={selected.has(h.alias)}
                            onChange={() => toggle(h.alias)}
                          />
                        </td>
                        <td className="px-2 py-1.5">
                          <div className="font-medium text-fg">{h.alias}</div>
                          {dup && <div className="text-[0.76rem] text-muted">Already in NexTerm</div>}
                          {h.unsupported.length > 0 && (
                            <div className="mt-0.5 flex items-start gap-1 text-[0.76rem] text-warning" title={h.unsupported.join("\n")}>
                              <AlertTriangle className="mt-0.5 size-3 shrink-0" />
                              <span>Not imported: {h.unsupported.map((u) => u.split(" ")[0]).join(", ")}</span>
                            </div>
                          )}
                        </td>
                        <td className="px-2 py-1.5 font-mono text-[0.8rem] text-fg-2">
                          {h.hostName}
                          {h.port && h.port !== 22 ? `:${h.port}` : ""}
                          {h.identityFile && (
                            <div className="truncate text-[0.74rem] text-muted" title={h.identityFile}>
                              key: {h.identityFile.split(/[\\/]/).pop()}
                            </div>
                          )}
                        </td>
                        <td className="px-2 py-1.5 text-fg-2">{h.user ?? "—"}</td>
                        <td className="px-2 py-1.5 text-fg-2">{h.proxyJump ?? ""}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}

          <Field label="Put the new sessions in" htmlFor="sshcfg-folder">
            <Select id="sshcfg-folder" value={folderId} onChange={(e) => setFolderId(e.target.value)}>
              <option value="">(root)</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {folderPath(folders, f.id)}
                </option>
              ))}
            </Select>
          </Field>
          <p className="text-[0.8rem] text-muted">
            Passwords are never in an SSH config: sessions without a key file ask for one at the first connection.
            ProxyJump hosts are linked as bastions.
          </p>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={doImport} disabled={!preview || selected.size === 0 || importing}>
            <FileCode2 /> Import {selected.size} host{selected.size === 1 ? "" : "s"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
