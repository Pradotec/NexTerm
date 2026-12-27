import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { useWorkspace } from "@/stores/workspace";
import { useSettings } from "@/stores/settings";
import { runWithSshPrompts } from "@/features/connect/auth";
import { t } from "@/lib/i18n";
import type { MountOptions, Session } from "@/types";

/** Builds the VFS cache overrides from user settings (defaults live in Rust). */
export function mountOptionsFromSettings(): MountOptions {
  const s = useSettings.getState().values;
  return {
    cacheMode: s["mount.cacheMode"],
    cacheMaxSize: s["mount.cacheMaxSize"],
    readAhead: s["mount.readAhead"],
  };
}

/**
 * Mounts an SFTP or S3 session as a real OS drive. Checks that rclone and the
 * OS filesystem driver are present first; if not, opens the Mounts view (which
 * shows install guidance) instead of attempting a mount.
 */
export async function mountSessionAsDrive(session: Session): Promise<void> {
  const ws = useWorkspace.getState();
  let deps;
  try {
    deps = await api.mountDependencies();
  } catch (e) {
    toast.error(toAppError(e).message);
    return;
  }
  if (!deps.ready) {
    ws.openView("mounts");
    toast.warning(
      deps.rclone ? t("mounts.driverMissingShort", { driver: deps.driverName }) : t("mounts.rcloneMissingShort"),
      {
        description: t("mounts.seeGuidance"),
      },
    );
    return;
  }

  const result = await runWithSshPrompts(t("mounts.mountTitle", { name: session.name }), (secret) =>
    api.mountSession(session.id, secret, mountOptionsFromSettings()),
  );
  if (result) {
    ws.openView("mounts");
    toast.success(t("mounts.mountStarted", { name: session.name, target: result.target }));
  }
}
