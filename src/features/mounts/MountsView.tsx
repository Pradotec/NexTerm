import { type FormEvent, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ChevronDown,
  ClipboardCopy,
  Download,
  ExternalLink,
  HardDrive,
  Network,
  Pencil,
  Plus,
  RotateCw,
  SlidersHorizontal,
  Square,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { writeClipboard } from "@/lib/clipboard";
import { useSessions, useUpdateSession } from "@/hooks/useData";
import { useUi } from "@/stores/ui";
import { useMountStatus } from "@/stores/mounts";
import { useSettings, type Settings } from "@/stores/settings";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/input";
import { Badge, EmptyState, Switch } from "@/components/ui/misc";
import { Card, PageHeader, StatusDot } from "@/components/ui/page";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { confirmDialog } from "@/components/ui/prompt";
import { cn, formatRelative } from "@/lib/utils";
import { sessionToInput } from "@/lib/sessions";
import { mountSessionAsDrive } from "@/features/mounts/mount";
import { useT, type MessageKey } from "@/lib/i18n";
import type {
  MountDependencies,
  MountOverrides,
  MountState,
  MountStatus,
  NetworkMount,
  NetworkMountInput,
  NetworkMountType,
  Session,
  SessionOptions,
} from "@/types";

/**
 * Named VFS cache tunings applied to NEW mounts. Each writes the raw
 * `mount.*` settings the backend reads; the raw fields stay available under
 * "Advanced". "Low latency" is the benchmarked default (readAhead 128M).
 */
type CachePresetId = "lowLatency" | "throughput" | "offline" | "minimal";
interface CacheProfile {
  cacheMode: Settings["mount.cacheMode"];
  cacheMaxSize: string;
  readAhead: string;
}
const CACHE_PRESETS: Record<CachePresetId, CacheProfile> = {
  lowLatency: { cacheMode: "full", cacheMaxSize: "10G", readAhead: "128M" },
  throughput: { cacheMode: "full", cacheMaxSize: "20G", readAhead: "512M" },
  offline: { cacheMode: "full", cacheMaxSize: "100G", readAhead: "256M" },
  minimal: { cacheMode: "writes", cacheMaxSize: "2G", readAhead: "32M" },
};
const PRESET_ORDER: CachePresetId[] = ["lowLatency", "throughput", "offline", "minimal"];
const PRESET_LABEL: Record<CachePresetId, MessageKey> = {
  lowLatency: "mounts.presetLowLatency",
  throughput: "mounts.presetThroughput",
  offline: "mounts.presetOffline",
  minimal: "mounts.presetMinimal",
};

/** The preset whose values match the current settings exactly, or null (custom). */
function activePreset(s: Settings): CachePresetId | null {
  return (
    PRESET_ORDER.find(
      (id) =>
        CACHE_PRESETS[id].cacheMode === s["mount.cacheMode"] &&
        CACHE_PRESETS[id].cacheMaxSize === s["mount.cacheMaxSize"] &&
        CACHE_PRESETS[id].readAhead === s["mount.readAhead"],
    ) ?? null
  );
}

const STATE_LABEL: Record<MountState, MessageKey> = {
  mounting: "mounts.stateMounting",
  mounted: "mounts.stateMounted",
  reconnecting: "mounts.stateReconnecting",
  error: "mounts.stateError",
  unmounted: "mounts.stateUnmounted",
};

function stateDot(s: MountState) {
  switch (s) {
    case "mounted":
      return "ok" as const;
    case "mounting":
    case "reconnecting":
      return "busy" as const;
    case "error":
      return "error" as const;
    default:
      return "idle" as const;
  }
}

/** Platform install guidance shown when a dependency is missing. */
function DependencyBanner({ deps, onChanged }: { deps: MountDependencies; onChanged: () => void }) {
  const t = useT();
  const [downloading, setDownloading] = useState(false);
  if (deps.ready) return null;

  const download = async () => {
    setDownloading(true);
    try {
      await api.downloadRclone();
      toast.success(t("mounts.rcloneDownloaded"));
      onChanged();
    } catch (e) {
      toast.error(toAppError(e).message);
    } finally {
      setDownloading(false);
    }
  };

  const driverKey: Record<string, MessageKey> = {
    winfsp: "mounts.installWinfsp",
    macfuse: "mounts.installMacfuse",
    fuse: "mounts.installFuse",
  };

  return (
    <Card className="mx-auto mb-4 max-w-6xl border-warning/40 bg-warning/10 p-4">
      <div className="flex items-start gap-3">
        <TriangleAlert className="mt-0.5 size-5 shrink-0 text-warning" />
        <div className="flex-1 space-y-2 text-[0.9rem]">
          <p className="font-medium text-fg">{t("mounts.dependenciesTitle")}</p>
          {!deps.rclone && (
            <div className="space-y-1">
              <p className="text-fg-2">{t("mounts.rcloneMissing")}</p>
              <div className="flex items-center gap-2">
                <Button size="sm" onClick={download} disabled={downloading}>
                  <Download /> {downloading ? t("mounts.downloading") : t("mounts.downloadRclone")}
                </Button>
                <a
                  href="https://rclone.org/downloads/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-accent hover:underline"
                >
                  {t("mounts.rcloneSite")} <ExternalLink className="size-3.5" />
                </a>
              </div>
            </div>
          )}
          {deps.rclone && (
            <p className="text-fg-2">
              {t("mounts.rcloneFound", { version: deps.rclone.version ?? "?", path: deps.rclone.path })}
            </p>
          )}
          {!deps.driverPresent && <p className="text-fg-2">{t(driverKey[deps.driverName] ?? "mounts.installFuse")}</p>}
        </div>
      </div>
    </Card>
  );
}

/** VFS cache tuning, persisted in settings and applied to new mounts. */
function CacheSettings() {
  const t = useT();
  const values = useSettings((s) => s.values);
  const update = useSettings((s) => s.update);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const current = activePreset(values);

  const applyPreset = (id: CachePresetId) =>
    update({
      "mount.cacheMode": CACHE_PRESETS[id].cacheMode,
      "mount.cacheMaxSize": CACHE_PRESETS[id].cacheMaxSize,
      "mount.readAhead": CACHE_PRESETS[id].readAhead,
    });

  return (
    <Card className="mx-auto mb-4 max-w-6xl p-4">
      <p className="mb-1 font-medium text-fg">{t("mounts.cacheTitle")}</p>
      <p className="mb-3 text-[0.8rem] text-muted">{t("mounts.presetAppliesNew")}</p>

      <div
        role="radiogroup"
        aria-label={t("mounts.cacheProfile")}
        className="inline-flex flex-wrap gap-1 rounded-lg border border-border bg-secondary/50 p-1"
      >
        {PRESET_ORDER.map((id) => {
          const selected = current === id;
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => applyPreset(id)}
              className={cn(
                "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[0.85rem] font-medium transition-colors",
                selected ? "bg-accent text-white shadow-sm" : "text-fg-2 hover:bg-hover hover:text-fg",
              )}
            >
              {selected && <Check className="size-3.5" />}
              {t(PRESET_LABEL[id])}
            </button>
          );
        })}
        {current === null && (
          <span className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[0.85rem] font-medium text-accent">
            <Check className="size-3.5" />
            {t("mounts.presetCustom")}
          </span>
        )}
      </div>

      <button
        type="button"
        onClick={() => setAdvancedOpen((v) => !v)}
        aria-expanded={advancedOpen}
        className="mt-3 flex items-center gap-1.5 text-[0.82rem] text-fg-2 hover:text-fg"
      >
        <SlidersHorizontal className="size-3.5" />
        {t("mounts.advanced")}
        <ChevronDown className={cn("size-3.5 transition-transform", advancedOpen && "rotate-180")} />
      </button>

      {advancedOpen && (
        <>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field
              label={t("mounts.cacheMode")}
              htmlFor="m-cache-mode"
              hint={t(`mount.cache.desc.${values["mount.cacheMode"]}` as MessageKey)}
            >
              <Select
                id="m-cache-mode"
                value={values["mount.cacheMode"]}
                onChange={(e) => update({ "mount.cacheMode": e.target.value as (typeof values)["mount.cacheMode"] })}
              >
                <option value="off">off</option>
                <option value="minimal">minimal</option>
                <option value="writes">writes</option>
                <option value="full">full</option>
              </Select>
            </Field>
            <Field label={t("mounts.cacheMaxSize")} htmlFor="m-cache-size">
              <Input
                id="m-cache-size"
                value={values["mount.cacheMaxSize"]}
                onChange={(e) => update({ "mount.cacheMaxSize": e.target.value })}
                placeholder="10G"
              />
            </Field>
            <Field label={t("mounts.readAhead")} htmlFor="m-read-ahead">
              <Input
                id="m-read-ahead"
                value={values["mount.readAhead"]}
                onChange={(e) => update({ "mount.readAhead": e.target.value })}
                placeholder="128M"
              />
            </Field>
          </div>
          <p className="mt-2 text-[0.8rem] text-muted">{t("mounts.cacheHint")}</p>
        </>
      )}
    </Card>
  );
}

/** A failed mount's error: truncated by default, expandable to the full text with a copy button. */
function MountError({ message }: { message: string }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const copy = async () => {
    try {
      await writeClipboard(message);
      toast.success(t("mounts.errorCopied"));
    } catch (e) {
      toast.error(toAppError(e).message);
    }
  };
  return (
    <div className="mt-0.5 max-w-[360px] text-[0.78rem] text-error">
      <p className={cn(!expanded && "truncate")}>{message}</p>
      <div className="mt-0.5 flex items-center gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="text-[0.75rem] text-fg-2 underline-offset-2 hover:text-fg hover:underline"
        >
          {expanded ? t("mounts.errorHide") : t("mounts.errorDetails")}
        </button>
        <button
          type="button"
          onClick={copy}
          aria-label={t("mounts.errorCopy")}
          className="inline-flex items-center gap-1 text-[0.75rem] text-fg-2 hover:text-fg"
        >
          <ClipboardCopy className="size-3" />
          {t("mounts.errorCopy")}
        </button>
      </div>
    </div>
  );
}

/**
 * Collects one-off per-mount overrides (remote path, drive letter / mountpoint,
 * cache mode) right before mounting, prefilled from the chosen session's stored
 * mount options. Nothing here is persisted to the session — the values apply to
 * this mount only. Credentials and the alternate mount user stay as configured
 * in the session editor.
 */
function MountDialog({
  sessions,
  initialSessionId,
  onClose,
}: {
  sessions: Session[];
  initialSessionId: string;
  onClose: () => void;
}) {
  const t = useT();
  const defaultCacheMode = useSettings((s) => s.values["mount.cacheMode"]);
  // Detect the platform the same way the session editor does.
  const isWindows = typeof navigator !== "undefined" && navigator.platform.startsWith("Win");

  const [sessionId, setSessionId] = useState(initialSessionId);
  const session = sessions.find((s) => s.id === sessionId) ?? sessions[0];
  // Remote path applies to the SFTP backend only (SSH/SFTP sessions), not S3.
  const isSftp = session?.protocol === "ssh" || session?.protocol === "sftp";

  const [remotePath, setRemotePath] = useState("");
  const [driveLetter, setDriveLetter] = useState("");
  const [mountPath, setMountPath] = useState("");
  const [cacheMode, setCacheMode] = useState<string>(defaultCacheMode);

  // Prefill from the chosen session (and the current cache default) whenever the
  // selection changes.
  useEffect(() => {
    if (!session) return;
    setRemotePath(session.options.mountRemotePath ?? "");
    setDriveLetter(session.options.mountDriveLetter ?? "");
    setMountPath(session.options.mountPath ?? "");
    setCacheMode(defaultCacheMode);
  }, [session, defaultCacheMode]);

  if (!session) return null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    // Only send fields that apply to this session/platform; omitted fields fall
    // back to the session's stored value. An empty string is an explicit choice
    // (home root / Auto letter / default mountpoint).
    const overrides: MountOverrides = { cacheMode };
    if (isSftp) overrides.remotePath = remotePath;
    if (isWindows) overrides.driveLetter = driveLetter;
    else overrides.mountPath = mountPath;
    // Close first so the mount flow (and any auth prompts) own the UI.
    onClose();
    void mountSessionAsDrive(session, overrides);
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={t("mounts.mountOptionsTitle")} className="w-[460px]">
        <form onSubmit={submit}>
          <DialogBody className="space-y-3">
            <p className="text-[0.82rem] text-muted">{t("mounts.mountOptionsHint")}</p>
            <Field label={t("mounts.colSession")} htmlFor="md-session">
              <Select id="md-session" value={sessionId} onChange={(e) => setSessionId(e.target.value)}>
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
            {isSftp && (
              <Field label={t("editor.mountRemotePath")} htmlFor="md-remote" hint={t("editor.mountRemotePathHint")}>
                <Input
                  id="md-remote"
                  className="font-mono"
                  value={remotePath}
                  onChange={(e) => setRemotePath(e.target.value)}
                  placeholder="/home/deploy"
                />
              </Field>
            )}
            {isWindows ? (
              <Field label={t("editor.mountDriveLetter")} htmlFor="md-letter" hint={t("editor.mountDriveLetterHint")}>
                <Select id="md-letter" value={driveLetter} onChange={(e) => setDriveLetter(e.target.value)}>
                  <option value="">{t("editor.mountAuto")}</option>
                  {"DEFGHIJKLMNOPQRSTUVWXYZ".split("").map((c) => (
                    <option key={c} value={c}>
                      {c}:
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <Field label={t("editor.mountPath")} htmlFor="md-path" hint={t("editor.mountPathHint")}>
                <Input
                  id="md-path"
                  className="font-mono"
                  value={mountPath}
                  onChange={(e) => setMountPath(e.target.value)}
                  placeholder={t("editor.mountPathPlaceholder")}
                />
              </Field>
            )}
            <Field
              label={t("mounts.cacheMode")}
              htmlFor="md-cache"
              hint={t(`mount.cache.desc.${cacheMode}` as MessageKey)}
            >
              <Select id="md-cache" value={cacheMode} onChange={(e) => setCacheMode(e.target.value)}>
                <option value="off">off</option>
                <option value="minimal">minimal</option>
                <option value="writes">writes</option>
                <option value="full">full</option>
              </Select>
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t("prompt.cancel")}
            </Button>
            <Button type="submit">
              <HardDrive /> {t("mounts.mountAction")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The live mount for a session, if one is active (mounting/mounted/reconnecting). */
function activeMountForSession(statuses: Record<string, MountStatus>, sessionId: string): MountStatus | undefined {
  return Object.values(statuses).find(
    (m) => m.sessionId === sessionId && (m.state === "mounting" || m.state === "mounted" || m.state === "reconnecting"),
  );
}

/**
 * One editable row in the per-session management table. It edits the session's
 * SAVED mount defaults (remote path, drive letter / mountpoint, auto-mount at
 * startup) — distinct from the one-off overrides in the Mount dialog. Every edit
 * is persisted through the normal session-update command (`useUpdateSession`), so
 * the same validation and backup-safe DB path apply as in the session editor.
 * Text fields save on blur (only when changed); the switch and the drive-letter
 * select save immediately. A brief "Saved" tick confirms each write.
 */
function SessionMountRow({
  session,
  mount,
  deps,
  isWindows,
}: {
  session: Session;
  mount: MountStatus | undefined;
  deps: MountDependencies | null;
  isWindows: boolean;
}) {
  const t = useT();
  const update = useUpdateSession();
  // Remote path applies to the SFTP backend only (SSH/SFTP), not S3.
  const isSftp = session.protocol === "ssh" || session.protocol === "sftp";

  // Controlled copies of the text fields for smooth typing; persisted on blur.
  const [remotePath, setRemotePath] = useState(session.options.mountRemotePath ?? "");
  const [mountPath, setMountPath] = useState(session.options.mountPath ?? "");
  const [savedTick, setSavedTick] = useState(false);
  const [busy, setBusy] = useState(false);

  // Re-seed when the session changes underneath us (e.g. edited in the editor).
  useEffect(() => {
    setRemotePath(session.options.mountRemotePath ?? "");
    setMountPath(session.options.mountPath ?? "");
  }, [session.options.mountRemotePath, session.options.mountPath]);

  // Persists an options patch through the standard session-update path and flashes
  // the "Saved" indicator. `useUpdateSession` already toasts on backend error.
  const saveOpt = async (patch: Partial<SessionOptions>) => {
    try {
      await update.mutateAsync({
        id: session.id,
        input: sessionToInput({ ...session, options: { ...session.options, ...patch } }),
      });
      setSavedTick(true);
      setTimeout(() => setSavedTick(false), 1500);
    } catch {
      // Error surfaced by the mutation's onError toast.
    }
  };

  // Save a text field only when it actually changed (avoids a write on every blur).
  const saveRemotePath = () => {
    const next = remotePath.trim() || null;
    if (next !== (session.options.mountRemotePath ?? null)) void saveOpt({ mountRemotePath: next });
  };
  const saveMountPath = () => {
    const next = mountPath.trim() || null;
    if (next !== (session.options.mountPath ?? null)) void saveOpt({ mountPath: next });
  };

  // Mount with the session's SAVED defaults (no one-off overrides). When a mount
  // is already active, Remount = unmount then mount afresh with current options.
  const doMountOrRemount = async () => {
    setBusy(true);
    try {
      if (mount) await api.unmount(mount.id);
      await mountSessionAsDrive(session);
    } catch (e) {
      toast.error(toAppError(e).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <tr className="border-b border-border/60 last:border-0 hover:bg-hover" data-testid="session-mount-row">
      <td className="px-4 py-2.5 align-top">
        <div className="font-medium text-fg">{session.name}</div>
        <div className="text-[0.76rem] text-muted uppercase">{session.protocol}</div>
      </td>
      <td className="px-2 py-2 align-top">
        {isSftp ? (
          <Input
            className="font-mono"
            aria-label={`${t("mounts.colRemotePath")} · ${session.name}`}
            value={remotePath}
            onChange={(e) => setRemotePath(e.target.value)}
            onBlur={saveRemotePath}
            placeholder={t("mounts.remotePathPlaceholder")}
          />
        ) : (
          <span className="text-muted">{t("mounts.notApplicable")}</span>
        )}
      </td>
      <td className="px-2 py-2 align-top">
        {isWindows ? (
          <Select
            aria-label={`${t("mounts.colMountpoint")} · ${session.name}`}
            value={session.options.mountDriveLetter ?? ""}
            onChange={(e) => void saveOpt({ mountDriveLetter: e.target.value || null })}
          >
            <option value="">{t("editor.mountAuto")}</option>
            {"DEFGHIJKLMNOPQRSTUVWXYZ".split("").map((c) => (
              <option key={c} value={c}>
                {c}:
              </option>
            ))}
          </Select>
        ) : (
          <Input
            className="font-mono"
            aria-label={`${t("mounts.colMountpoint")} · ${session.name}`}
            value={mountPath}
            onChange={(e) => setMountPath(e.target.value)}
            onBlur={saveMountPath}
            placeholder={t("editor.mountPathPlaceholder")}
          />
        )}
      </td>
      <td className="px-2 py-2 text-center align-middle">
        <Switch
          checked={!!session.options.mountAtStartup}
          onCheckedChange={(x) => void saveOpt({ mountAtStartup: x })}
          aria-label={t("mounts.autoMountAria", { name: session.name })}
        />
      </td>
      <td className="px-3 py-2 text-right align-middle whitespace-nowrap">
        <span
          className={cn(
            "mr-2 inline-flex items-center gap-1 text-[0.76rem] text-success transition-opacity",
            savedTick ? "opacity-100" : "opacity-0",
          )}
          aria-hidden={!savedTick}
        >
          <Check className="size-3" /> {t("mounts.saved")}
        </span>
        <Button
          size="sm"
          variant="secondary"
          disabled={!deps?.ready || busy}
          onClick={doMountOrRemount}
          aria-label={`${mount ? t("mounts.remount") : t("mounts.mountNow")} ${session.name}`}
        >
          {mount ? <RotateCw /> : <HardDrive />}
          {mount ? t("mounts.remount") : t("mounts.mountNow")}
        </Button>
      </td>
    </tr>
  );
}

/**
 * Management hub for a session's SAVED mount settings: lists every mountable
 * (SFTP/SSH/S3) session and lets the user edit its remote path, drive letter /
 * mountpoint and auto-mount-at-startup toggle inline, plus mount/remount it.
 */
function SessionMountManager({
  sessions,
  statuses,
  deps,
}: {
  sessions: Session[];
  statuses: Record<string, MountStatus>;
  deps: MountDependencies | null;
}) {
  const t = useT();
  const isWindows = typeof navigator !== "undefined" && navigator.platform.startsWith("Win");

  return (
    <Card className="mx-auto mb-4 max-w-6xl p-4">
      <p className="mb-1 font-medium text-fg">{t("mounts.sessionsTitle")}</p>
      <p className="mb-3 text-[0.8rem] text-muted">{t("mounts.sessionsDesc")}</p>
      {sessions.length === 0 ? (
        <p className="text-[0.85rem] text-muted">{t("mounts.sessionsEmpty")}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="border-b border-border text-[0.76rem] tracking-wide text-muted uppercase">
              <tr>
                <th className="px-4 py-2 font-medium">{t("mounts.colSession")}</th>
                <th className="px-2 py-2 font-medium">
                  {t("mounts.colRemotePath")}
                  <span className="ml-1 normal-case text-muted">({t("mounts.remotePathServerRoot")})</span>
                </th>
                <th className="px-2 py-2 font-medium">{t("mounts.colMountpoint")}</th>
                <th className="px-2 py-2 text-center font-medium">{t("mounts.colAutoMount")}</th>
                <th className="w-[160px]" />
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => (
                <SessionMountRow
                  key={s.id}
                  session={s}
                  mount={activeMountForSession(statuses, s.id)}
                  deps={deps}
                  isWindows={isWindows}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

const NET_TYPE_LABEL: Record<NetworkMountType, MessageKey> = {
  smb: "mounts.netTypeSmb",
  webdav: "mounts.netTypeWebdav",
  ftp: "mounts.netTypeFtp",
};

/** A human-readable target string for a saved network drive row. */
function networkTarget(nm: NetworkMount): string {
  if (nm.type === "smb") return `\\\\${nm.host ?? "?"}\\${nm.share ?? ""}`;
  if (nm.type === "webdav") return nm.url ?? "?";
  return `ftp://${nm.host ?? "?"}${nm.port ? `:${nm.port}` : ""}`;
}

/**
 * Create / edit a STANDALONE network drive (SMB/CIFS, WebDAV, FTP) — a server
 * defined directly, not tied to any SSH session. On save it persists through
 * `save_network_mount` (the password goes to the vault); "Save & mount" also
 * mounts it immediately. Nothing here depends on the sessions list.
 */
function NetworkDriveDialog({
  editing,
  deps,
  onClose,
  onSaved,
}: {
  editing: NetworkMount | null;
  deps: MountDependencies | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useT();
  const isWindows = typeof navigator !== "undefined" && navigator.platform.startsWith("Win");

  const [type, setType] = useState<NetworkMountType>(editing?.type ?? "smb");
  const [name, setName] = useState(editing?.name ?? "");
  const [host, setHost] = useState(editing?.host ?? "");
  const [share, setShare] = useState(editing?.share ?? "");
  const [domain, setDomain] = useState(editing?.domain ?? "");
  const [url, setUrl] = useState(editing?.url ?? "");
  const [vendor, setVendor] = useState(editing?.vendor ?? "");
  const [port, setPort] = useState(editing?.port != null ? String(editing.port) : "");
  const [explicitTls, setExplicitTls] = useState(editing?.explicitTls ?? false);
  const [username, setUsername] = useState(editing?.username ?? "");
  const [password, setPassword] = useState("");
  const [remotePath, setRemotePath] = useState(editing?.remotePath ?? "");
  const [driveLetter, setDriveLetter] = useState(editing?.driveLetter ?? "");
  const [mountPath, setMountPath] = useState(editing?.mountPath ?? "");
  const [cacheMode, setCacheMode] = useState<string>(editing?.cacheMode ?? "full");
  const [autoMount, setAutoMount] = useState(editing?.autoMount ?? false);
  const [busy, setBusy] = useState(false);

  const buildInput = (): NetworkMountInput | null => {
    const trimmed = name.trim();
    if (!trimmed) {
      toast.error(t("mounts.netNameRequired"));
      return null;
    }
    if ((type === "smb" || type === "ftp") && !host.trim()) {
      toast.error(t("mounts.netServerRequired"));
      return null;
    }
    if (type === "smb" && !share.trim()) {
      toast.error(t("mounts.netShareRequired"));
      return null;
    }
    if (type === "webdav" && !url.trim()) {
      toast.error(t("mounts.netUrlRequired"));
      return null;
    }
    return {
      name: trimmed,
      type,
      host: type === "webdav" ? null : host,
      port: type === "ftp" && port.trim() ? Number(port) : null,
      share: type === "smb" ? share : null,
      url: type === "webdav" ? url : null,
      domain: type === "smb" ? domain : null,
      vendor: type === "webdav" ? vendor || null : null,
      username,
      remotePath,
      driveLetter: isWindows ? driveLetter : null,
      mountPath: isWindows ? null : mountPath,
      cacheMode,
      cacheMaxSize: editing?.cacheMaxSize ?? null,
      explicitTls: type === "ftp" ? explicitTls : false,
      autoMount,
      // "" would clear a stored password; only send a password when the user typed
      // one, so editing without retyping keeps the stored secret.
      password: password ? password : undefined,
    };
  };

  const save = async (thenMount: boolean) => {
    const input = buildInput();
    if (!input) return;
    setBusy(true);
    try {
      const saved = await api.saveNetworkMount(editing?.id ?? null, input);
      toast.success(t("mounts.netSaved"));
      onSaved();
      onClose();
      if (thenMount) await api.mountNetworkDrive(saved.id);
    } catch (e) {
      toast.error(toAppError(e).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={editing ? t("mounts.editNetworkDrive") : t("mounts.addNetworkDrive")} className="w-[480px]">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save(false);
          }}
        >
          <DialogBody className="space-y-3">
            <Field label={t("mounts.netType")} htmlFor="nd-type">
              <Select id="nd-type" value={type} onChange={(e) => setType(e.target.value as NetworkMountType)}>
                <option value="smb">{t("mounts.netTypeSmb")}</option>
                <option value="webdav">{t("mounts.netTypeWebdav")}</option>
                <option value="ftp">{t("mounts.netTypeFtp")}</option>
              </Select>
            </Field>
            <Field label={t("mounts.netName")} htmlFor="nd-name">
              <Input
                id="nd-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("mounts.netNamePlaceholder")}
              />
            </Field>

            {type === "webdav" ? (
              <>
                <Field label={t("mounts.netUrl")} htmlFor="nd-url">
                  <Input
                    id="nd-url"
                    className="font-mono"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder={t("mounts.netUrlPlaceholder")}
                  />
                </Field>
                <Field label={t("mounts.netVendor")} htmlFor="nd-vendor">
                  <Select id="nd-vendor" value={vendor} onChange={(e) => setVendor(e.target.value)}>
                    <option value="">{t("mounts.netVendorOther")}</option>
                    <option value="nextcloud">{t("mounts.netVendorNextcloud")}</option>
                    <option value="owncloud">{t("mounts.netVendorOwncloud")}</option>
                    <option value="sharepoint">{t("mounts.netVendorSharepoint")}</option>
                  </Select>
                </Field>
              </>
            ) : (
              <Field label={t("mounts.netServer")} htmlFor="nd-host">
                <Input
                  id="nd-host"
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  placeholder={t("mounts.netServerPlaceholder")}
                />
              </Field>
            )}

            {type === "smb" && (
              <div className="grid grid-cols-2 gap-3">
                <Field label={t("mounts.netShare")} htmlFor="nd-share">
                  <Input
                    id="nd-share"
                    value={share}
                    onChange={(e) => setShare(e.target.value)}
                    placeholder={t("mounts.netSharePlaceholder")}
                  />
                </Field>
                <Field label={t("mounts.netDomain")} htmlFor="nd-domain">
                  <Input
                    id="nd-domain"
                    value={domain}
                    onChange={(e) => setDomain(e.target.value)}
                    placeholder={t("mounts.netDomainPlaceholder")}
                  />
                </Field>
              </div>
            )}
            {type === "ftp" && (
              <div className="grid grid-cols-2 items-end gap-3">
                <Field label={t("mounts.netPort")} htmlFor="nd-port">
                  <Input
                    id="nd-port"
                    inputMode="numeric"
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                    placeholder="21"
                  />
                </Field>
                <label className="mb-2 flex items-center gap-2 text-[0.85rem] text-fg-2">
                  <Switch
                    checked={explicitTls}
                    onCheckedChange={setExplicitTls}
                    aria-label={t("mounts.netExplicitTls")}
                  />
                  {t("mounts.netExplicitTls")}
                </label>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <Field label={t("mounts.netUsername")} htmlFor="nd-user">
                <Input
                  id="nd-user"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={t("mounts.netUsernamePlaceholder")}
                />
              </Field>
              <Field
                label={t("mounts.netPassword")}
                htmlFor="nd-pass"
                hint={editing?.hasPassword ? t("mounts.netPasswordKeep") : undefined}
              >
                <Input
                  id="nd-pass"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="new-password"
                />
              </Field>
            </div>

            <Field label={t("editor.mountRemotePath")} htmlFor="nd-remote" hint={t("editor.mountRemotePathHint")}>
              <Input
                id="nd-remote"
                className="font-mono"
                value={remotePath}
                onChange={(e) => setRemotePath(e.target.value)}
                placeholder="/"
              />
            </Field>

            {isWindows ? (
              <Field label={t("editor.mountDriveLetter")} htmlFor="nd-letter" hint={t("editor.mountDriveLetterHint")}>
                <Select id="nd-letter" value={driveLetter} onChange={(e) => setDriveLetter(e.target.value)}>
                  <option value="">{t("editor.mountAuto")}</option>
                  {"DEFGHIJKLMNOPQRSTUVWXYZ".split("").map((c) => (
                    <option key={c} value={c}>
                      {c}:
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <Field label={t("editor.mountPath")} htmlFor="nd-path" hint={t("editor.mountPathHint")}>
                <Input
                  id="nd-path"
                  className="font-mono"
                  value={mountPath}
                  onChange={(e) => setMountPath(e.target.value)}
                  placeholder={t("editor.mountPathPlaceholder")}
                />
              </Field>
            )}

            <div className="grid grid-cols-2 gap-3">
              <Field
                label={t("mounts.cacheMode")}
                htmlFor="nd-cache"
                hint={t(`mount.cache.desc.${cacheMode}` as MessageKey)}
              >
                <Select id="nd-cache" value={cacheMode} onChange={(e) => setCacheMode(e.target.value)}>
                  <option value="off">off</option>
                  <option value="minimal">minimal</option>
                  <option value="writes">writes</option>
                  <option value="full">full</option>
                </Select>
              </Field>
              <label className="mb-2 flex items-center gap-2 self-end text-[0.85rem] text-fg-2">
                <Switch checked={autoMount} onCheckedChange={setAutoMount} aria-label={t("mounts.colAutoMount")} />
                {t("mounts.colAutoMount")}
              </label>
            </div>

            <p className="text-[0.78rem] text-muted">{t("mounts.netTlsNote")}</p>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t("prompt.cancel")}
            </Button>
            <Button type="submit" variant="secondary" disabled={busy}>
              {t("mounts.netSave")}
            </Button>
            <Button type="button" disabled={busy || !deps?.ready} onClick={() => void save(true)}>
              <HardDrive /> {t("mounts.netSaveAndMount")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Lists the saved STANDALONE network drives with Mount / Unmount / Edit / Delete.
 * Mirrors the per-session management section but is driven entirely by the
 * network-drive records (no SSH session involved).
 */
function NetworkDrivesSection({
  drives,
  statuses,
  deps,
  onAdd,
  onEdit,
  onChanged,
}: {
  drives: NetworkMount[];
  statuses: Record<string, MountStatus>;
  deps: MountDependencies | null;
  onAdd: () => void;
  onEdit: (nm: NetworkMount) => void;
  onChanged: () => void;
}) {
  const t = useT();

  const doMount = async (nm: NetworkMount) => {
    try {
      await api.mountNetworkDrive(nm.id);
    } catch (e) {
      toast.error(toAppError(e).message);
    }
  };
  const doUnmount = async (mount: MountStatus) => {
    try {
      await api.unmount(mount.id);
    } catch (e) {
      toast.error(toAppError(e).message);
    }
  };
  const doDelete = async (nm: NetworkMount) => {
    if (
      !(await confirmDialog({
        title: t("mounts.netDeleteTitle", { name: nm.name }),
        message: t("mounts.netDeleteMsg"),
        confirmLabel: t("mounts.netDelete"),
        danger: true,
      }))
    )
      return;
    try {
      await api.deleteNetworkMount(nm.id);
      toast.success(t("mounts.netDeleted"));
      onChanged();
    } catch (e) {
      toast.error(toAppError(e).message);
    }
  };

  return (
    <Card className="mx-auto mb-4 max-w-6xl p-4">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <p className="mb-1 font-medium text-fg">{t("mounts.netSectionTitle")}</p>
          <p className="text-[0.8rem] text-muted">{t("mounts.netSectionDesc")}</p>
        </div>
        <Button size="sm" variant="secondary" onClick={onAdd}>
          <Plus /> {t("mounts.addNetworkDrive")}
        </Button>
      </div>
      {drives.length === 0 ? (
        <p className="text-[0.85rem] text-muted">{t("mounts.netEmpty")}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="border-b border-border text-[0.76rem] tracking-wide text-muted uppercase">
              <tr>
                <th className="px-4 py-2 font-medium">{t("mounts.netColName")}</th>
                <th className="px-2 py-2 font-medium">{t("mounts.netType")}</th>
                <th className="px-2 py-2 font-medium">{t("mounts.netColTarget")}</th>
                <th className="px-2 py-2 text-center font-medium">{t("mounts.colAutoMount")}</th>
                <th className="w-[220px]" />
              </tr>
            </thead>
            <tbody>
              {drives.map((nm) => {
                const mount = activeMountForSession(statuses, nm.id);
                return (
                  <tr
                    key={nm.id}
                    className="border-b border-border/60 last:border-0 hover:bg-hover"
                    data-testid="network-drive-row"
                  >
                    <td className="px-4 py-2.5 align-middle font-medium text-fg">{nm.name}</td>
                    <td className="px-2 py-2 align-middle text-[0.8rem] text-fg-2">{t(NET_TYPE_LABEL[nm.type])}</td>
                    <td className="px-2 py-2 align-middle font-mono text-[0.8rem] text-fg-2">{networkTarget(nm)}</td>
                    <td className="px-2 py-2 text-center align-middle">
                      {nm.autoMount ? <Check className="mx-auto size-4 text-success" /> : null}
                    </td>
                    <td className="px-3 py-2 text-right align-middle whitespace-nowrap">
                      {mount ? (
                        <Button size="sm" variant="ghost" onClick={() => doUnmount(mount)}>
                          <Square /> {t("mounts.unmount")}
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={!deps?.ready}
                          onClick={() => doMount(nm)}
                          aria-label={`${t("mounts.mountNow")} ${nm.name}`}
                        >
                          <HardDrive /> {t("mounts.mountNow")}
                        </Button>
                      )}
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={t("mounts.netEditAria", { name: nm.name })}
                        onClick={() => onEdit(nm)}
                      >
                        <Pencil />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={t("mounts.netDeleteAria", { name: nm.name })}
                        onClick={() => doDelete(nm)}
                      >
                        <Trash2 />
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export function MountsView() {
  const t = useT();
  const sessions = useSessions();
  const statuses = useMountStatus((s) => s.statuses);
  const subscribe = useMountStatus((s) => s.subscribe);
  const [deps, setDeps] = useState<MountDependencies | null>(null);
  // Session id the "Mount options" dialog is open for (null = closed).
  const [mountFor, setMountFor] = useState<string | null>(null);
  // Network-drive dialog: false (closed), true (add), or the drive being edited.
  const [netDialog, setNetDialog] = useState<NetworkMount | true | null>(null);

  const qc = useQueryClient();
  const netMounts = useQuery({ queryKey: ["networkMounts"], queryFn: api.listNetworkMounts });
  const refreshNetMounts = () => qc.invalidateQueries({ queryKey: ["networkMounts"] });

  useEffect(() => {
    subscribe();
  }, [subscribe]);

  const refreshDeps = () => {
    api
      .mountDependencies()
      .then(setDeps)
      .catch(() => setDeps(null));
  };
  useEffect(refreshDeps, []);

  const openEditor = useUi((s) => s.openEditor);
  const mountable: Session[] = useMemo(
    () => (sessions.data ?? []).filter((s) => s.protocol === "ssh" || s.protocol === "sftp" || s.protocol === "s3"),
    [sessions.data],
  );
  const list = Object.values(statuses).filter((s) => s.state !== "unmounted");
  const active = list.filter((s) => s.state === "mounting" || s.state === "mounted").length;

  const doUnmount = async (m: MountStatus) => {
    // A failed row has nothing attached — dismiss it without the detach prompt.
    if (
      m.state !== "error" &&
      !(await confirmDialog({
        title: t("mounts.unmountConfirmTitle", { name: m.sessionName }),
        message: t("mounts.unmountConfirmMsg"),
        confirmLabel: t("mounts.unmount"),
      }))
    )
      return;
    try {
      await api.unmount(m.id);
    } catch (e) {
      toast.error(toAppError(e).message);
    }
  };

  const doRetry = async (m: MountStatus) => {
    try {
      await api.remount(m.id);
    } catch (e) {
      toast.error(toAppError(e).message);
    }
  };

  const reveal = async (m: MountStatus) => {
    try {
      await api.mountReveal(m.id);
    } catch (e) {
      toast.error(toAppError(e).message);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        icon={<HardDrive />}
        title={t("mounts.title")}
        description={t("mounts.summary", { active })}
        actions={
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={() => setNetDialog(true)}>
              <Network /> {t("mounts.addNetworkDrive")}
            </Button>
            {mountable.length > 0 && (
              <Button onClick={() => setMountFor(mountable[0].id)} disabled={!deps?.ready}>
                <HardDrive /> {t("mounts.mountSession")}
              </Button>
            )}
          </div>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        {deps && <DependencyBanner deps={deps} onChanged={refreshDeps} />}
        <CacheSettings />
        <SessionMountManager sessions={mountable} statuses={statuses} deps={deps} />
        <NetworkDrivesSection
          drives={netMounts.data ?? []}
          statuses={statuses}
          deps={deps}
          onAdd={() => setNetDialog(true)}
          onEdit={(nm) => setNetDialog(nm)}
          onChanged={refreshNetMounts}
        />
        <Card className="mx-auto max-w-6xl overflow-hidden">
          {list.length === 0 ? (
            <EmptyState
              icon={<HardDrive />}
              title={t("mounts.emptyTitle")}
              action={
                mountable.length > 0 ? (
                  <Button onClick={() => setMountFor(mountable[0].id)} disabled={!deps?.ready}>
                    <HardDrive /> {t("mounts.mountFirst", { name: mountable[0].name })}
                  </Button>
                ) : (
                  <Button variant="secondary" onClick={() => openEditor({ mode: "new", protocol: "sftp" })}>
                    <Plus /> {t("mounts.addMountable")}
                  </Button>
                )
              }
            >
              {mountable.length > 0 ? t("mounts.emptyDesc") : t("mounts.emptyNoneDesc")}
            </EmptyState>
          ) : (
            <table className="w-full text-left">
              <thead className="border-b border-border text-[0.78rem] tracking-wide text-muted uppercase">
                <tr>
                  <th className="px-4 py-2 font-medium">{t("mounts.colSession")}</th>
                  <th className="px-2 py-2 font-medium">{t("mounts.colTarget")}</th>
                  <th className="px-2 py-2 font-medium">{t("mounts.colStatus")}</th>
                  <th className="w-[200px]" />
                </tr>
              </thead>
              <tbody>
                {list.map((m) => (
                  <tr
                    key={m.id}
                    className="border-b border-border/60 last:border-0 hover:bg-hover"
                    data-testid="mount-row"
                  >
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-fg">{m.sessionName}</div>
                      {m.startedAt && (
                        <div className="text-[0.78rem] text-muted">
                          {t("mounts.startedRel", { rel: formatRelative(m.startedAt) })}
                        </div>
                      )}
                    </td>
                    <td className="px-2 font-mono text-[0.82rem] text-fg-2">
                      <Badge color="var(--color-accent)">{m.target}</Badge>
                    </td>
                    <td className="px-2">
                      <div className="flex items-center gap-2">
                        <StatusDot state={stateDot(m.state)} />
                        <span className="text-fg-2">{t(STATE_LABEL[m.state])}</span>
                      </div>
                      {m.state === "error" && m.error && <MountError message={m.error} />}
                    </td>
                    <td className="px-3 text-right whitespace-nowrap">
                      {m.state === "mounted" && (
                        <Button size="sm" variant="ghost" onClick={() => reveal(m)}>
                          <ExternalLink /> {t("mounts.open")}
                        </Button>
                      )}
                      {(m.state === "error" || m.state === "reconnecting") && (
                        <Button size="sm" variant="ghost" onClick={() => doRetry(m)}>
                          <RotateCw /> {m.state === "reconnecting" ? t("mounts.retryNow") : t("mounts.retry")}
                        </Button>
                      )}
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={
                          m.state === "error"
                            ? t("mounts.dismissAria", { name: m.sessionName })
                            : t("mounts.unmountAria", { name: m.sessionName })
                        }
                        onClick={() => doUnmount(m)}
                      >
                        <Square />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
      {mountFor && <MountDialog sessions={mountable} initialSessionId={mountFor} onClose={() => setMountFor(null)} />}
      {netDialog && (
        <NetworkDriveDialog
          editing={netDialog === true ? null : netDialog}
          deps={deps}
          onClose={() => setNetDialog(null)}
          onSaved={refreshNetMounts}
        />
      )}
    </div>
  );
}
