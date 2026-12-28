// Quick-connect omnibar: type an ad-hoc `user@host:port` (or `ssh user@host`)
// and connect immediately, Termius-style, without first creating a saved session
// by hand. `openQuickConnect()` opens the modal; `QuickConnectHost` is mounted
// once in App.tsx (like the other global dialogs).
//
// Trade-off: a connected terminal/SFTP/status-bar tab resolves its session by id
// from the sessions list for its whole lifetime, so a quick connection must be a
// real, persisted session row — it cannot be a throwaway. We therefore create a
// genuine session (tagged `quick-connect`) in an auto-created "Quick connections"
// folder and keep it. The upside is that SFTP, monitoring and the status bar keep
// working exactly as for any saved session; the cost is that quick connections
// accumulate as saved sessions the user may later prune.

import { useEffect, useRef, useState } from "react";
import { Zap } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { emptySessionInput } from "@/lib/sessions";
import { connectSession } from "@/features/sessions/connect";
import { useInvalidateSessions } from "@/hooks/useData";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import { parseQuickConnect, type QuickConnectError } from "./parse";

const EVENT = "nexterm:quick-connect";

/** The folder quick connections are filed under. Kept as a stable, non-localized
 *  constant so switching UI language never spawns a duplicate folder. */
export const QUICK_FOLDER = "Quick connections";
/** Tag applied to every quick connection so they stay identifiable. */
export const QUICK_TAG = "quick-connect";

/** Opens the Quick-connect omnibar. */
export function openQuickConnect() {
  window.dispatchEvent(new CustomEvent(EVENT));
}

const ERROR_KEY: Record<QuickConnectError, Parameters<ReturnType<typeof useT>>[0]> = {
  empty: "quickConnect.err.empty",
  missingUser: "quickConnect.err.missingUser",
  invalidPort: "quickConnect.err.invalidPort",
  invalidHost: "quickConnect.err.invalidHost",
};

export function QuickConnectHost() {
  const t = useT();
  const invalidate = useInvalidateSessions();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onOpen = () => {
      setValue("");
      setTouched(false);
      setBusy(false);
      setOpen(true);
    };
    window.addEventListener(EVENT, onOpen);
    return () => window.removeEventListener(EVENT, onOpen);
  }, []);

  const result = parseQuickConnect(value);
  const showError = touched && value.trim() !== "" && !result.ok;

  const submit = async () => {
    const res = parseQuickConnect(value);
    if (!res.ok) {
      setTouched(true);
      inputRef.current?.focus();
      return;
    }
    const { user, host, port } = res.value;
    setBusy(true);
    try {
      const folders = await api.listFolders();
      const folder =
        folders.find((f) => f.name === QUICK_FOLDER && f.parentId === null) ??
        (await api.createFolder(QUICK_FOLDER, null));
      const session = await api.createSession(
        emptySessionInput({
          name: `${user}@${host}`,
          protocol: "ssh",
          host,
          port,
          username: user,
          authMethod: "password",
          folderId: folder.id,
          environment: "other",
          tags: [QUICK_TAG],
        }),
      );
      invalidate();
      setOpen(false);
      // Opens a real terminal tab; connection prompts (password, host key) run as
      // usual through the normal connect flow.
      connectSession(session);
    } catch (e) {
      toast.error(toAppError(e).message);
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
      {open && (
        <DialogContent
          title={t("quickConnect.title")}
          description={t("quickConnect.description")}
          className="w-[480px]"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <DialogBody className="space-y-2">
              <Input
                ref={inputRef}
                autoFocus
                aria-label={t("quickConnect.title")}
                value={value}
                disabled={busy}
                placeholder={t("quickConnect.placeholder")}
                onChange={(e) => {
                  setValue(e.target.value);
                  setTouched(true);
                }}
                className="h-10 font-mono text-[0.95rem]"
              />
              {showError && !result.ok ? (
                <p className="text-[0.8rem] text-error">{t(ERROR_KEY[result.error])}</p>
              ) : result.ok ? (
                <p className="font-mono text-[0.8rem] text-muted">
                  {t("quickConnect.preview", {
                    user: result.value.user,
                    host: result.value.host,
                    port: String(result.value.port),
                  })}
                </p>
              ) : (
                <p className="text-[0.8rem] text-muted">{t("quickConnect.hint")}</p>
              )}
              <p className="text-[0.78rem] text-muted">{t("quickConnect.savedNote")}</p>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" disabled={busy || !result.ok}>
                <Zap /> {t("quickConnect.connect")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      )}
    </Dialog>
  );
}
