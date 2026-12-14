import { useEffect, useState } from "react";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useT, type MessageKey } from "@/lib/i18n";
import type { ConflictPolicy, FileEntry } from "@/types";
import { formatBytes, isDirLike, modeString } from "./fs";

/** Asked whenever a transfer would touch existing files. Never silent. */
export function ConflictDialog({
  names,
  onChoose,
}: {
  names: string[] | null;
  onChoose: (policy: ConflictPolicy | null) => void;
}) {
  const t = useT();
  return (
    <Dialog open={!!names} onOpenChange={(o) => !o && onChoose(null)}>
      <DialogContent
        title={t("sftpdlg.conflictTitle")}
        description={t("sftpdlg.conflictDesc")}
        className="w-[500px]"
      >
        <DialogBody>
          <ul className="max-h-40 overflow-auto rounded border border-border bg-main p-2 font-mono text-[0.8rem] text-fg-2">
            {names?.map((n) => (
              <li key={n} className="truncate">
                {n}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[0.82rem] text-muted">{t("sftpdlg.conflictNote")}</p>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onChoose(null)}>
            {t("common.cancel")}
          </Button>
          <Button variant="secondary" onClick={() => onChoose("skip")}>
            {t("sftpdlg.skip")}
          </Button>
          <Button variant="secondary" onClick={() => onChoose("rename")}>
            {t("sftpdlg.rename")}
          </Button>
          <Button variant="danger" onClick={() => onChoose("replace")}>
            {t("sftpdlg.replace")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const WHO: MessageKey[] = ["sftpdlg.permWho.owner", "sftpdlg.permWho.group", "sftpdlg.permWho.others"];
const WHAT: MessageKey[] = ["sftpdlg.permWhat.read", "sftpdlg.permWhat.write", "sftpdlg.permWhat.execute"];

export function PermissionsDialog({
  entry,
  remote,
  onApply,
  onClose,
}: {
  entry: FileEntry | null;
  remote: boolean;
  onApply: (mode: number, recursive: boolean) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [mode, setMode] = useState(0);
  const [octal, setOctal] = useState("");
  const [recursive, setRecursive] = useState(false);
  useEffect(() => {
    const m = entry?.permissions ?? 0o644;
    setMode(m);
    setOctal(m.toString(8).padStart(3, "0"));
    setRecursive(false);
  }, [entry]);
  const setBit = (bit: number, on: boolean) => {
    const m = on ? mode | bit : mode & ~bit;
    setMode(m);
    setOctal(m.toString(8).padStart(3, "0"));
  };
  return (
    <Dialog open={!!entry} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={t("sftpdlg.permTitle", { name: entry?.name ?? "" })} className="w-[420px]">
        <DialogBody>
          <table className="w-full text-[0.86rem]">
            <thead>
              <tr className="text-muted">
                <th />
                {WHAT.map((w) => (
                  <th key={w} className="pb-1 font-normal">
                    {t(w)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {WHO.map((who, wi) => (
                <tr key={who}>
                  <td className="py-1 text-fg-2">{t(who)}</td>
                  {WHAT.map((what, ti) => {
                    const bit = 1 << (8 - (wi * 3 + ti));
                    return (
                      <td key={what} className="text-center">
                        <input
                          type="checkbox"
                          aria-label={t("sftpdlg.permAria", { who: t(who), what: t(what) })}
                          checked={(mode & bit) !== 0}
                          onChange={(e) => setBit(bit, e.target.checked)}
                          className="size-4 accent-[var(--nx-accent)]"
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-3 flex items-center gap-3">
            <label className="text-[0.85rem] text-fg-2" htmlFor="nx-octal">
              {t("sftpdlg.octal")}
            </label>
            <Input
              id="nx-octal"
              className="w-24 font-mono"
              value={octal}
              onChange={(e) => {
                const v = e.target.value.replace(/[^0-7]/g, "").slice(0, 4);
                setOctal(v);
                if (v) setMode(parseInt(v, 8));
              }}
            />
            <span className="font-mono text-[0.82rem] text-muted">{modeString(mode, entry?.kind ?? "file")}</span>
          </div>
          {remote && entry && isDirLike(entry) && (
            <label className="mt-3 flex items-center gap-2 text-[0.85rem] text-fg-2">
              <input type="checkbox" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} />
              {t("sftpdlg.recursive")}
            </label>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => onApply(mode & 0o7777, recursive)}>{t("sftpdlg.apply")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PropertiesDialog({ entry, onClose }: { entry: FileEntry | null; onClose: () => void }) {
  const t = useT();
  const typeLabel = (e: FileEntry) =>
    e.kind === "symlink"
      ? e.targetIsDir
        ? t("sftpdlg.symlinkFolder")
        : t("sftpdlg.symlink")
      : e.kind === "dir"
        ? t("sftpdlg.typeDir")
        : t("sftpdlg.typeFile");
  const rows: [string, string][] = entry
    ? [
        [t("sftpdlg.rowName"), entry.name],
        [t("sftpdlg.rowPath"), entry.path],
        [t("sftpdlg.rowType"), typeLabel(entry)],
        [t("sftpdlg.rowSize"), isDirLike(entry) ? "—" : t("sftpdlg.sizeBytes", { human: formatBytes(entry.size), bytes: entry.size.toLocaleString() })],
        [t("sftpdlg.rowModified"), entry.modified ? new Date(entry.modified * 1000).toLocaleString() : "—"],
        [t("sftpdlg.rowPermissions"), entry.permissions != null ? `${modeString(entry.permissions, entry.kind)} (${entry.permissions.toString(8)})` : "—"],
        [t("sftpdlg.rowOwner"), entry.owner ?? "—"],
        [t("sftpdlg.rowGroup"), entry.group ?? "—"],
      ]
    : [];
  return (
    <Dialog open={!!entry} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={t("sftpdlg.propTitle")} className="w-[520px]">
        <DialogBody>
          <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-[0.86rem]">
            {rows.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-muted">{k}</dt>
                <dd className="break-all text-fg select-text" data-selectable>
                  {v}
                </dd>
              </div>
            ))}
          </dl>
        </DialogBody>
        <DialogFooter>
          <Button onClick={onClose}>{t("sftpdlg.close")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
