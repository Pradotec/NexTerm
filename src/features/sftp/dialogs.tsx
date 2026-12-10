import { useEffect, useState } from "react";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
  return (
    <Dialog open={!!names} onOpenChange={(o) => !o && onChoose(null)}>
      <DialogContent
        title="Files already exist"
        description="Choose what to do with items that already exist at the destination."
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
          <p className="mt-3 text-[0.82rem] text-muted">
            Folders are merged. <b className="text-fg-2">Replace</b> overwrites existing files,{" "}
            <b className="text-fg-2">Skip</b> keeps them, <b className="text-fg-2">Rename</b> keeps both copies.
          </p>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onChoose(null)}>
            Cancel
          </Button>
          <Button variant="secondary" onClick={() => onChoose("skip")}>
            Skip
          </Button>
          <Button variant="secondary" onClick={() => onChoose("rename")}>
            Rename
          </Button>
          <Button variant="danger" onClick={() => onChoose("replace")}>
            Replace
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const WHO = ["Owner", "Group", "Others"];
const WHAT = ["Read", "Write", "Execute"];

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
      <DialogContent title={`Permissions — ${entry?.name ?? ""}`} className="w-[420px]">
        <DialogBody>
          <table className="w-full text-[0.86rem]">
            <thead>
              <tr className="text-muted">
                <th />
                {WHAT.map((w) => (
                  <th key={w} className="pb-1 font-normal">
                    {w}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {WHO.map((who, wi) => (
                <tr key={who}>
                  <td className="py-1 text-fg-2">{who}</td>
                  {WHAT.map((what, ti) => {
                    const bit = 1 << (8 - (wi * 3 + ti));
                    return (
                      <td key={what} className="text-center">
                        <input
                          type="checkbox"
                          aria-label={`${who} ${what}`}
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
              Octal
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
              Apply recursively to everything inside
            </label>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => onApply(mode & 0o7777, recursive)}>Apply</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PropertiesDialog({ entry, onClose }: { entry: FileEntry | null; onClose: () => void }) {
  const rows: [string, string][] = entry
    ? [
        ["Name", entry.name],
        ["Path", entry.path],
        ["Type", entry.kind === "symlink" ? `Symbolic link${entry.targetIsDir ? " (folder)" : ""}` : entry.kind],
        ["Size", isDirLike(entry) ? "—" : `${formatBytes(entry.size)} (${entry.size.toLocaleString()} bytes)`],
        ["Modified", entry.modified ? new Date(entry.modified * 1000).toLocaleString() : "—"],
        ["Permissions", entry.permissions != null ? `${modeString(entry.permissions, entry.kind)} (${entry.permissions.toString(8)})` : "—"],
        ["Owner", entry.owner ?? "—"],
        ["Group", entry.group ?? "—"],
      ]
    : [];
  return (
    <Dialog open={!!entry} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Properties" className="w-[520px]">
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
          <Button onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
