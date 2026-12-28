import { useEffect, useMemo, useState } from "react";
import { Download, ExternalLink, HardDrive, Square, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { useSessions } from "@/hooks/useData";
import { useMountStatus } from "@/stores/mounts";
import { useSettings } from "@/stores/settings";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/input";
import { Badge, EmptyState } from "@/components/ui/misc";
import { Card, PageHeader, StatusDot } from "@/components/ui/page";
import { confirmDialog } from "@/components/ui/prompt";
import { formatRelative } from "@/lib/utils";
import { mountSessionAsDrive } from "@/features/mounts/mount";
import { useT, type MessageKey } from "@/lib/i18n";
import type { MountDependencies, MountState, MountStatus, Session } from "@/types";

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
  return (
    <Card className="mx-auto mb-4 max-w-6xl p-4">
      <p className="mb-3 font-medium text-fg">{t("mounts.cacheTitle")}</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t("mounts.cacheMode")} htmlFor="m-cache-mode">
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
    </Card>
  );
}

export function MountsView() {
  const t = useT();
  const sessions = useSessions();
  const statuses = useMountStatus((s) => s.statuses);
  const subscribe = useMountStatus((s) => s.subscribe);
  const [deps, setDeps] = useState<MountDependencies | null>(null);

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

  const mountable: Session[] = useMemo(
    () => (sessions.data ?? []).filter((s) => s.protocol === "ssh" || s.protocol === "sftp" || s.protocol === "s3"),
    [sessions.data],
  );
  const list = Object.values(statuses).filter((s) => s.state !== "unmounted");
  const active = list.filter((s) => s.state === "mounting" || s.state === "mounted").length;

  const doUnmount = async (m: MountStatus) => {
    if (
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

  const reveal = async (m: MountStatus) => {
    try {
      await api.mountReveal(m.id);
    } catch (e) {
      toast.error(toAppError(e).message);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <PageHeader icon={<HardDrive />} title={t("mounts.title")} description={t("mounts.summary", { active })} />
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
                  <Button onClick={() => mountSessionAsDrive(mountable[0])} disabled={!deps?.ready}>
                    <HardDrive /> {t("mounts.mountFirst", { name: mountable[0].name })}
                  </Button>
                ) : undefined
              }
            >
              {t("mounts.emptyDesc")}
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
                      {m.state === "error" && m.error && (
                        <div className="max-w-[320px] truncate text-[0.78rem] text-error" title={m.error}>
                          {m.error}
                        </div>
                      )}
                    </td>
                    <td className="px-3 text-right whitespace-nowrap">
                      {m.state === "mounted" && (
                        <Button size="sm" variant="ghost" onClick={() => reveal(m)}>
                          <ExternalLink /> {t("mounts.open")}
                        </Button>
                      )}
                      {(m.state === "mounted" || m.state === "mounting") && (
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={t("mounts.unmountAria", { name: m.sessionName })}
                          onClick={() => doUnmount(m)}
                        >
                          <Square />
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </div>
  );
}
