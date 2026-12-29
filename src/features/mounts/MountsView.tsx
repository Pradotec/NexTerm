import { type FormEvent, useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  ClipboardCopy,
  Download,
  ExternalLink,
  HardDrive,
  Plus,
  RotateCw,
  SlidersHorizontal,
  Square,
  TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { writeClipboard } from "@/lib/clipboard";
import { useSessions } from "@/hooks/useData";
import { useUi } from "@/stores/ui";
import { useMountStatus } from "@/stores/mounts";
import { useSettings, type Settings } from "@/stores/settings";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/input";
import { Badge, EmptyState } from "@/components/ui/misc";
import { Card, PageHeader, StatusDot } from "@/components/ui/page";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { confirmDialog } from "@/components/ui/prompt";
import { cn, formatRelative } from "@/lib/utils";
import { mountSessionAsDrive } from "@/features/mounts/mount";
import { useT, type MessageKey } from "@/lib/i18n";
import type { MountDependencies, MountOverrides, MountState, MountStatus, Session } from "@/types";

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

export function MountsView() {
  const t = useT();
  const sessions = useSessions();
  const statuses = useMountStatus((s) => s.statuses);
  const subscribe = useMountStatus((s) => s.subscribe);
  const [deps, setDeps] = useState<MountDependencies | null>(null);
  // Session id the "Mount options" dialog is open for (null = closed).
  const [mountFor, setMountFor] = useState<string | null>(null);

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
          mountable.length > 0 ? (
            <Button onClick={() => setMountFor(mountable[0].id)} disabled={!deps?.ready}>
              <HardDrive /> {t("mounts.mountSession")}
            </Button>
          ) : undefined
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        {deps && <DependencyBanner deps={deps} onChanged={refreshDeps} />}
        <CacheSettings />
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
    </div>
  );
}
