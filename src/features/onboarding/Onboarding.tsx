// First-run onboarding and the lightweight "what's new" panel.
//
// Both are mounted once in App.tsx (like the other global hosts). Neither ever
// blocks a returning user:
//
//  • OnboardingHost shows a dismissible modal only on a genuine first run —
//    settings are loaded, `onboarding.done` is still false AND the sessions
//    query has resolved with zero sessions. A returning user (any saved session,
//    or the flag already set) never sees it. Finishing, skipping or pressing Esc
//    sets `onboarding.done` (and seeds `app.lastSeenVersion` so the fresh install
//    is not immediately shown a "what's new" for the version it shipped with).
//
//  • WhatsNewHost shows a small, non-blocking card when the app version has
//    advanced past `app.lastSeenVersion` — never on the first run (onboarding
//    covers that) and never more than once per version.

import { useState } from "react";
import { FileCog, FolderInput, KeyRound, Palette, Plus, Sparkles, X, Zap } from "lucide-react";
import logo from "@/assets/logo.svg";
import { useSessions, useAppInfo } from "@/hooks/useData";
import { useSettings } from "@/stores/settings";
import { useUi } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";
import { openQuickConnect } from "@/features/quickconnect/QuickConnect";
import { SshConfigImportDialog } from "@/features/sessions/SshConfigImport";
import { MobaXtermImportDialog } from "@/features/sessions/MobaXtermImport";
import { PuttyImportDialog } from "@/features/sessions/PuttyImport";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useT, type MessageKey } from "@/lib/i18n";
import { versionLt } from "./version";

type ImportKind = "ssh" | "moba" | "putty";

/** One onboarding step card: icon, title, blurb and its action buttons. */
function Step({
  icon,
  title,
  desc,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  desc: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex gap-3 rounded-lg border border-border bg-panel p-3">
      <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-secondary text-accent [&_svg]:size-[18px]">
        {icon}
      </div>
      <div className="min-w-0 flex-1">
        <div className="font-medium text-fg">{title}</div>
        <p className="mt-0.5 text-[0.85rem] text-fg-2">{desc}</p>
        <div className="mt-2 flex flex-wrap gap-2">{children}</div>
      </div>
    </div>
  );
}

export function OnboardingHost() {
  const t = useT();
  const loaded = useSettings((s) => s.loaded);
  const done = useSettings((s) => s.values["onboarding.done"]);
  const update = useSettings((s) => s.update);
  const sessions = useSessions();
  const appInfo = useAppInfo();
  const openEditor = useUi((s) => s.openEditor);
  const openView = useWorkspace((s) => s.openView);
  const [imp, setImp] = useState<ImportKind | null>(null);

  const noSessions = sessions.isSuccess && (sessions.data?.length ?? 0) === 0;
  const show = loaded && !done && noSessions;

  // Mark onboarding complete. Also seed the last-seen version so a brand-new
  // install is never shown a "what's new" for the very version it shipped with.
  const finish = () => {
    const version = appInfo.data?.version;
    update({ "onboarding.done": true, ...(version ? { "app.lastSeenVersion": version } : {}) }).catch(() => {});
  };

  // Run `action` and dismiss onboarding together: taking any first step counts
  // as onboarded, so it never reappears, and the chosen surface opens cleanly on
  // top (the modal is already closing).
  const act = (action: () => void) => {
    finish();
    action();
  };

  return (
    <>
      <Dialog open={show} onOpenChange={(o) => !o && finish()}>
        <DialogContent
          title={t("onboarding.title")}
          description={t("onboarding.subtitle")}
          className="w-[620px]"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <DialogBody className="space-y-3">
            <div className="flex items-center gap-3 rounded-lg border border-border bg-secondary/40 p-3">
              <img src={logo} alt="" className="size-10" />
              <p className="text-[0.9rem] text-fg-2">{t("onboarding.intro")}</p>
            </div>

            <Step icon={<Plus />} title={t("onboarding.step1Title")} desc={t("onboarding.step1Desc")}>
              <Button onClick={() => act(() => openEditor({ mode: "new" }))}>
                <Plus /> {t("onboarding.newSession")}
              </Button>
              <Button variant="secondary" onClick={() => act(openQuickConnect)}>
                <Zap /> {t("onboarding.quickConnect")}
              </Button>
            </Step>

            <Step icon={<FolderInput />} title={t("onboarding.step2Title")} desc={t("onboarding.step2Desc")}>
              <Button variant="secondary" onClick={() => act(() => setImp("ssh"))}>
                {t("onboarding.importSsh")}
              </Button>
              <Button variant="secondary" onClick={() => act(() => setImp("moba"))}>
                {t("onboarding.importMoba")}
              </Button>
              <Button variant="secondary" onClick={() => act(() => setImp("putty"))}>
                {t("onboarding.importPutty")}
              </Button>
            </Step>

            <Step icon={<KeyRound />} title={t("onboarding.step3Title")} desc={t("onboarding.step3Desc")}>
              <Button variant="secondary" onClick={() => act(() => openView("vault"))}>
                <KeyRound /> {t("onboarding.openVault")}
              </Button>
            </Step>

            <Step icon={<Palette />} title={t("onboarding.step4Title")} desc={t("onboarding.step4Desc")}>
              <Button variant="ghost" onClick={() => act(() => openView("settings"))}>
                <FileCog /> {t("onboarding.openSettings")}
              </Button>
            </Step>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={finish}>
              {t("onboarding.skip")}
            </Button>
            <Button onClick={finish}>{t("onboarding.done")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Importers open on top once a step is chosen; rendered here so the host
          (always mounted) keeps them alive after the onboarding modal closes. */}
      <SshConfigImportDialog open={imp === "ssh"} onOpenChange={(o) => !o && setImp(null)} />
      <MobaXtermImportDialog open={imp === "moba"} onOpenChange={(o) => !o && setImp(null)} />
      <PuttyImportDialog open={imp === "putty"} onOpenChange={(o) => !o && setImp(null)} />
    </>
  );
}

/** Headline items per version — a small hardcoded list, NOT parsed from the
 *  CHANGELOG at runtime. Add a new entry when bumping the version. */
const WHATS_NEW: Record<string, MessageKey[]> = {
  "0.9.11": [
    "whatsnew.v0911.networkDrives",
  ],
  "0.9.10": [
    "whatsnew.v0910.mountManager",
  ],
  "0.9.9": [
    "whatsnew.v099.mountDialog",
    "whatsnew.v099.rootPath",
  ],
  "0.9.8": [
    "whatsnew.v098.mountConfig",
    "whatsnew.v098.mountUser",
    "whatsnew.v098.mountRetry",
  ],
  "0.9.5": [
    "whatsnew.v095.mountDiag",
  ],
  "0.9.3": [
    "whatsnew.v093.newIcon",
  ],
  "0.9.2": [
    "whatsnew.v092.diagnostics",
    "whatsnew.v092.s3resume",
  ],
  "0.9.1": [
    "whatsnew.v091.mountFix",
    "whatsnew.v091.mountControls",
    "whatsnew.v091.fullColors",
  ],
  "0.9.0": [
    "whatsnew.v090.mouseCopyPaste",
    "whatsnew.v090.outputColors",
  ],
  "0.8.0": [
    "whatsnew.v080.popout",
    "whatsnew.v080.timon",
    "whatsnew.v080.tunnelReconnect",
  ],
  "0.7.0": [
    "whatsnew.v070.broadcast",
    "whatsnew.v070.splitPanes",
    "whatsnew.v070.twoWaySync",
    "whatsnew.v070.audit",
    "whatsnew.v070.putty",
  ],
};

export function WhatsNewHost() {
  const t = useT();
  const loaded = useSettings((s) => s.loaded);
  const done = useSettings((s) => s.values["onboarding.done"]);
  const seen = useSettings((s) => s.values["app.lastSeenVersion"]);
  const update = useSettings((s) => s.update);
  const sessions = useSessions();
  const appInfo = useAppInfo();
  const [dismissed, setDismissed] = useState(false);

  const current = appInfo.data?.version;
  // The very first run is handled by onboarding, which also seeds lastSeenVersion.
  const firstRun = !done && sessions.isSuccess && (sessions.data?.length ?? 0) === 0;
  const advanced = !!current && !!seen && versionLt(seen, current);
  const show = loaded && !!current && !firstRun && advanced && !dismissed;

  const items = (current && WHATS_NEW[current]) || [];

  const close = () => {
    setDismissed(true);
    if (current) update({ "app.lastSeenVersion": current }).catch(() => {});
  };

  if (!show) return null;

  return (
    <div
      role="dialog"
      aria-label={t("whatsnew.title", { version: current! })}
      className="fixed bottom-4 left-4 z-40 w-[340px] max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-sidebar shadow-2xl"
    >
      <div className="flex items-start gap-2 border-b border-border px-4 py-3">
        <Sparkles className="mt-0.5 size-4 shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-fg">{t("whatsnew.title", { version: current! })}</div>
          <p className="text-[0.82rem] text-fg-2">{t("whatsnew.intro")}</p>
        </div>
        <button
          onClick={close}
          aria-label={t("whatsnew.dismiss")}
          className="rounded p-1 text-fg-2 hover:bg-hover hover:text-fg"
        >
          <X className="size-4" />
        </button>
      </div>
      {items.length > 0 && (
        <ul className="space-y-1.5 px-4 py-3 text-[0.85rem] text-fg-2">
          {items.map((key) => (
            <li key={key} className="flex gap-2">
              <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-accent" />
              <span>{t(key)}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex justify-end border-t border-border px-4 py-2.5">
        <Button size="sm" onClick={close}>
          {t("whatsnew.gotIt")}
        </Button>
      </div>
    </div>
  );
}
