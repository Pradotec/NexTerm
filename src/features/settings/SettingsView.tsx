import { useState } from "react";
import { toast } from "sonner";
import { Info, Keyboard, Palette, Plug, Shield, SquareTerminal, HardDrive, Wrench, ScrollText } from "lucide-react";
import { useSetting, useSettings, type Settings } from "@/stores/settings";
import { useAppInfo, useShells } from "@/hooks/useData";
import { Input, Select } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/prompt";
import { Switch } from "@/components/ui/misc";
import { ShortcutEditor } from "./ShortcutEditor";
import { DesignPicker } from "./DesignPicker";
import { LayoutPicker } from "./LayoutPicker";
import { SessionIconPicker, HomePicker, BlockStylePicker } from "./AppearanceExtras";
import { TriggersEditor } from "@/features/terminal/TriggersEditor";
import { cn } from "@/lib/utils";
import { api } from "@/lib/ipc";
import { errorMessage } from "@/lib/errors";
import { writeClipboard } from "@/lib/clipboard";
import { BackupSettings, FullBackupSettings, UpdateCheck } from "@/features/maintenance/Maintenance";
import { DiagnosticsSettings } from "./Diagnostics";
import { useT, type MessageKey } from "@/lib/i18n";

type SectionId = "appearance" | "terminal" | "connections" | "security" | "storage" | "shortcuts" | "diagnostics" | "advanced" | "about";

const SECTIONS: { id: SectionId; labelKey: MessageKey; icon: React.ReactNode }[] = [
  { id: "appearance", labelKey: "settings.section.appearance", icon: <Palette /> },
  { id: "terminal", labelKey: "settings.section.terminal", icon: <SquareTerminal /> },
  { id: "connections", labelKey: "settings.section.connections", icon: <Plug /> },
  { id: "security", labelKey: "settings.section.security", icon: <Shield /> },
  { id: "storage", labelKey: "settings.section.storage", icon: <HardDrive /> },
  { id: "shortcuts", labelKey: "settings.section.shortcuts", icon: <Keyboard /> },
  { id: "diagnostics", labelKey: "settings.section.diagnostics", icon: <ScrollText /> },
  { id: "advanced", labelKey: "settings.section.advanced", icon: <Wrench /> },
  { id: "about", labelKey: "settings.section.about", icon: <Info /> },
];


function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-6 border-b border-border/60 py-3 last:border-0">
      <div className="flex-1">
        <div className="text-fg">{label}</div>
        {hint && <div className="text-[0.82rem] text-muted">{hint}</div>}
      </div>
      <div className="flex w-[280px] shrink-0 justify-end">{children}</div>
    </div>
  );
}


function NumberSetting({ k, min, max, step = 1 }: { k: keyof Settings; min: number; max: number; step?: number }) {
  const [value, set] = useSetting(k);
  return (
    <Input
      type="number"
      aria-label={String(k)}
      className="w-28"
      min={min}
      max={max}
      step={step}
      value={value as number}
      onChange={(e) => {
        const n = Number(e.target.value);
        if (!Number.isNaN(n) && n >= min && n <= max) set(n as never);
      }}
    />
  );
}

/** Bytes per second in one megabyte-per-second, using the decimal convention
 * (1 MB/s = 1,000,000 B/s) so the displayed value is intuitive. */
const BYTES_PER_MB = 1_000_000;

/** Bandwidth-cap input shown in MB/s but stored as bytes/second. 0 = unlimited. */
function BandwidthSetting({ k, max = 10000 }: { k: keyof Settings; max?: number }) {
  const [value, set] = useSetting(k);
  const mb = (value as number) / BYTES_PER_MB;
  return (
    <Input
      type="number"
      aria-label={String(k)}
      className="w-28"
      min={0}
      max={max}
      step={0.5}
      value={Number.isFinite(mb) ? mb : 0}
      onChange={(e) => {
        const n = Number(e.target.value);
        if (!Number.isNaN(n) && n >= 0 && n <= max) set(Math.round(n * BYTES_PER_MB) as never);
      }}
    />
  );
}

/** Full-width editor for the global output-trigger list (Settings → Terminal). */
function GlobalTriggers() {
  const t = useT();
  const [value, set] = useSetting("terminal.triggers");
  return (
    <div className="border-b border-border/60 py-3 last:border-0">
      <div className="mb-2">
        <div className="text-fg">{t("settings.terminal.triggers")}</div>
        <div className="text-[0.82rem] text-muted">{t("settings.terminal.triggersHint")}</div>
      </div>
      <TriggersEditor value={value} onChange={(next) => set(next)} idPrefix="global-trigger" />
    </div>
  );
}

function BoolSetting({ k }: { k: keyof Settings }) {
  const [value, set] = useSetting(k);
  return <Switch aria-label={String(k)} checked={value as boolean} onCheckedChange={(v) => set(v as never)} />;
}

function SelectSetting({ k, options }: { k: keyof Settings; options: { value: string; label: string }[] }) {
  const [value, set] = useSetting(k);
  return (
    <Select aria-label={String(k)} className="w-52" value={value as string} onChange={(e) => set(e.target.value as never)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </Select>
  );
}

export function SettingsView() {
  const t = useT();
  const [section, setSection] = useState<SectionId>("appearance");
  const [font, setFont] = useSetting("terminal.fontFamily");
  const shells = useShells();
  const info = useAppInfo();
  const reset = useSettings((s) => s.reset);

  return (
    <div className="flex h-full">
      <aside className="w-56 shrink-0 border-r border-border p-3">
        <h1 className="px-2 pb-3 text-[1.1rem] font-semibold text-fg">{t("settings.title")}</h1>
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            onClick={() => setSection(s.id)}
            className={cn(
              "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-fg-2 hover:bg-hover hover:text-fg [&_svg]:size-4",
              section === s.id && "bg-selected text-fg [&_svg]:text-accent",
            )}
          >
            {s.icon}
            {t(s.labelKey)}
          </button>
        ))}
      </aside>
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="max-w-3xl px-8 py-6">
          <h2 className="mb-2 text-[1.15rem] font-semibold text-fg">{t(SECTIONS.find((s) => s.id === section)!.labelKey)}</h2>

          {section === "appearance" && (
            <>
              <h3 className="mt-2 text-[0.95rem] font-semibold text-fg">{t("settings.appearance.layout")}</h3>
              <p className="text-[0.8rem] text-fg-2">{t("settings.appearance.layoutHint")}</p>
              <LayoutPicker />
              <h3 className="mt-4 text-[0.95rem] font-semibold text-fg">{t("settings.appearance.colours")}</h3>
              <DesignPicker />
              <h3 className="mt-4 text-[0.95rem] font-semibold text-fg">{t("settings.appearance.sessionIcons")}</h3>
              <p className="text-[0.8rem] text-fg-2">{t("settings.appearance.sessionIconsHint")}</p>
              <SessionIconPicker />
              <h3 className="mt-4 text-[0.95rem] font-semibold text-fg">{t("settings.appearance.blockStyle")}</h3>
              <p className="text-[0.8rem] text-fg-2">{t("settings.appearance.blockStyleHint")}</p>
              <BlockStylePicker />
              <h3 className="mt-4 text-[0.95rem] font-semibold text-fg">{t("settings.appearance.homeScreen")}</h3>
              <p className="text-[0.8rem] text-fg-2">{t("settings.appearance.homeScreenHint")}</p>
              <HomePicker />
              <Row label={t("settings.appearance.language")} hint={t("settings.appearance.languageHint")}>
                <SelectSetting
                  k="appearance.language"
                  options={[
                    { value: "system", label: t("settings.appearance.languageSystem") },
                    { value: "en", label: "English" },
                    { value: "fr", label: "Français" },
                  ]}
                />
              </Row>
              <Row label={t("settings.appearance.followSystem")} hint={t("settings.appearance.followSystemHint")}>
                <BoolSetting k="appearance.followSystem" />
              </Row>
              <Row label={t("settings.appearance.density")}>
                <SelectSetting k="appearance.density" options={[{ value: "comfortable", label: t("settings.appearance.densityComfortable") }, { value: "compact", label: t("settings.appearance.densityCompact") }]} />
              </Row>
              <Row label={t("settings.appearance.uiFontSize")} hint={t("settings.appearance.uiFontSizeHint")}>
                <NumberSetting k="appearance.uiFontSize" min={11} max={18} />
              </Row>
            </>
          )}

          {section === "terminal" && (
            <>
              <Row label={t("settings.terminal.defaultShell")}>
                <SelectSetting
                  k="terminal.defaultShell"
                  options={[{ value: "", label: t("settings.terminal.systemDefault") }, ...(shells.data ?? []).map((s) => ({ value: s.id, label: s.name }))]}
                />
              </Row>
              <Row label={t("settings.terminal.fontFamily")} hint={t("settings.terminal.fontFamilyHint")}>
                <Input aria-label={t("settings.terminal.fontAria")} className="font-mono text-[0.8rem]" value={font} onChange={(e) => setFont(e.target.value)} />
              </Row>
              <Row label={t("settings.terminal.fontSize")}>
                <NumberSetting k="terminal.fontSize" min={8} max={32} />
              </Row>
              <Row label={t("settings.terminal.lineHeight")}>
                <NumberSetting k="terminal.lineHeight" min={1} max={2} step={0.05} />
              </Row>
              <Row label={t("settings.terminal.cursorStyle")}>
                <SelectSetting k="terminal.cursorStyle" options={[{ value: "block", label: t("settings.terminal.cursorBlock") }, { value: "bar", label: t("settings.terminal.cursorBar") }, { value: "underline", label: t("settings.terminal.cursorUnderline") }]} />
              </Row>
              <Row label={t("settings.terminal.cursorBlink")}>
                <BoolSetting k="terminal.cursorBlink" />
              </Row>
              <Row label={t("settings.terminal.scrollback")}>
                <NumberSetting k="terminal.scrollback" min={0} max={200000} step={1000} />
              </Row>
              <Row label={t("settings.terminal.webgl")} hint={t("settings.terminal.webglHint")}>
                <BoolSetting k="terminal.webgl" />
              </Row>
              <Row label={t("settings.terminal.bell")}>
                <BoolSetting k="terminal.bell" />
              </Row>
              <Row label={t("settings.terminal.copyOnSelect")} hint={t("settings.terminal.copyOnSelectHint")}>
                <BoolSetting k="terminal.copyOnSelect" />
              </Row>
              <Row label={t("settings.terminal.rightClickPaste")} hint={t("settings.terminal.rightClickPasteHint")}>
                <BoolSetting k="terminal.rightClickPaste" />
              </Row>
              <Row label={t("settings.terminal.ctrlVPaste")} hint={t("settings.terminal.ctrlVPasteHint")}>
                <BoolSetting k="terminal.ctrlVPaste" />
              </Row>
              <Row label={t("settings.terminal.highlightOutput")} hint={t("settings.terminal.highlightOutputHint")}>
                <BoolSetting k="terminal.highlightOutput" />
              </Row>
              <Row
                label={t("settings.terminal.serverStatusBar")}
                hint={t("settings.terminal.serverStatusBarHint")}
              >
                <BoolSetting k="terminal.serverStatusBar" />
              </Row>
              <Row label={t("settings.terminal.statusRefresh")}>
                <NumberSetting k="terminal.serverStatusIntervalSecs" min={2} max={60} />
              </Row>
              <Row label={t("settings.terminal.termType")}>
                <SelectSetting k="terminal.defaultTerminalType" options={["xterm-256color", "xterm", "vt100", "linux", "screen-256color"].map((v) => ({ value: v, label: v }))} />
              </Row>
              <Row label={t("settings.terminal.logging")} hint={t("settings.terminal.loggingHint")}>
                <SelectSetting
                  k="terminal.logging"
                  options={[
                    { value: "off", label: t("settings.terminal.loggingOff") },
                    { value: "raw", label: t("settings.terminal.loggingRaw") },
                    { value: "clean", label: t("settings.terminal.loggingClean") },
                  ]}
                />
              </Row>
              <Row label={t("settings.terminal.logsFolder")} hint={t("settings.terminal.logsFolderHint")}>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => api.openLogsFolder().catch((e) => toast.error(errorMessage(e)))}
                >
                  {t("settings.terminal.openLogsFolder")}
                </Button>
              </Row>
              <GlobalTriggers />
            </>
          )}

          {section === "connections" && (
            <>
              <Row label={t("settings.connections.defaultPort")}>
                <NumberSetting k="connections.defaultSshPort" min={1} max={65535} />
              </Row>
              <Row label={t("settings.connections.timeout")} hint={t("settings.connections.timeoutHint")}>
                <NumberSetting k="connections.timeoutSecs" min={1} max={600} />
              </Row>
              <Row label={t("settings.connections.keepalive")} hint={t("settings.connections.keepaliveHint")}>
                <NumberSetting k="connections.keepaliveSecs" min={0} max={3600} />
              </Row>
              <Row label={t("settings.connections.defaultAuth")}>
                <SelectSetting k="connections.defaultAuth" options={[{ value: "password", label: t("settings.connections.authPassword") }, { value: "key", label: t("settings.connections.authKey") }, { value: "agent", label: t("settings.connections.authAgent") }]} />
              </Row>
              <p className="pt-3 text-[0.82rem] text-muted">
                {t("settings.connections.note")}
              </p>
            </>
          )}

          {section === "security" && (
            <>
              <Row label={t("settings.security.hostKeyPolicy")} hint={t("settings.security.hostKeyPolicyHint")}>
                <span className="text-fg-2">{t("settings.security.hostKeyStrict")}</span>
              </Row>
              <Row label={t("settings.security.confirmProduction")}>
                <BoolSetting k="security.confirmProductionConnect" />
              </Row>
              <Row label={t("settings.security.verifyTransfers")} hint={t("settings.security.verifyTransfersHint")}>
                <BoolSetting k="transfer.verifyChecksum" />
              </Row>
              <Row label={t("settings.security.maxConcurrent")} hint={t("settings.security.maxConcurrentHint")}>
                <NumberSetting k="transfer.maxConcurrent" min={1} max={16} />
              </Row>
              <Row label={t("settings.security.bandwidthLimit")} hint={t("settings.security.bandwidthLimitHint")}>
                <div className="flex items-center gap-2">
                  <BandwidthSetting k="transfer.maxBytesPerSec" />
                  <span className="text-[0.82rem] text-muted">{t("settings.security.bandwidthUnit")}</span>
                </div>
              </Row>
              <Row
                label={t("settings.security.clipboardShare")}
                hint={t("settings.security.clipboardShareHint")}
              >
                <BoolSetting k="remoteDesktop.clipboardSync" />
              </Row>
              <Row label={t("settings.security.vault")} hint={t("settings.security.vaultHint")}>
                <span className="text-right text-fg-2">{info.data?.vaultBackend ?? "…"}</span>
              </Row>
            </>
          )}

          {section === "storage" && (
            <>
              <Row label={t("settings.storage.database")}>
                <span data-selectable className="truncate font-mono text-[0.8rem] text-fg-2" title={info.data?.databasePath}>
                  {info.data?.databasePath}
                </span>
              </Row>
              <Row label={t("settings.storage.dataFolder")}>
                <Button variant="secondary" size="sm" onClick={() => info.data && writeClipboard(info.data.dataDir).then(() => toast.success(t("common.pathCopied")))}>
                  {t("settings.storage.copyPath")}
                </Button>
              </Row>
              <Row label={t("settings.storage.retention")} hint={t("settings.storage.retentionHint")}>
                <NumberSetting k="history.retentionDays" min={0} max={3650} />
              </Row>
              <Row label={t("settings.storage.maxRows")} hint={t("settings.storage.maxRowsHint")}>
                <NumberSetting k="history.maxRows" min={0} max={10000000} step={1000} />
              </Row>
              <Row label={t("settings.storage.pruneNow")} hint={t("settings.storage.pruneNowHint")}>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={async () => {
                    try {
                      const { total } = await api.pruneHistoryNow();
                      toast.success(total > 0 ? t("settings.storage.pruneResult", { count: total }) : t("settings.storage.pruneNothing"));
                    } catch (e) {
                      toast.error(errorMessage(e));
                    }
                  }}
                >
                  {t("settings.storage.pruneNow")}
                </Button>
              </Row>
              <Row label={t("settings.storage.commandHistory")} hint={t("settings.storage.commandHistoryHint")}>
                <BoolSetting k="history.commandHistory" />
              </Row>
              <Row label={t("settings.storage.restoreTabs")} hint={t("settings.storage.restoreTabsHint")}>
                <BoolSetting k="workspace.restoreTabs" />
              </Row>
              <p className="pt-3 text-[0.82rem] text-muted">{t("settings.storage.importExportNote")}</p>
              <h3 className="pt-5 text-[0.95rem] font-semibold text-fg">{t("settings.storage.backupRestore")}</h3>
              <BackupSettings />
              <FullBackupSettings />
            </>
          )}

          {section === "shortcuts" && <ShortcutEditor />}

          {section === "diagnostics" && <DiagnosticsSettings />}

          {section === "advanced" && (
            <>
              <Row label={t("settings.advanced.debug")} hint={t("settings.advanced.debugHint")}>
                <BoolSetting k="advanced.debugLogs" />
              </Row>
              <Row label={t("settings.advanced.resetAll")}>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={async () => {
                    if (!(await confirmDialog({ title: t("settings.advanced.confirmResetTitle"), message: t("settings.advanced.confirmResetMessage"), confirmLabel: t("common.reset"), danger: true }))) return;
                    await reset();
                    toast.success(t("settings.advanced.resetDone"));
                  }}
                >
                  {t("common.reset")}
                </Button>
              </Row>
            </>
          )}

          {section === "about" && (
            <div className="space-y-2 pt-2 text-fg-2" data-selectable>
              <div className="text-[1.05rem] font-semibold text-fg">NexTerm {info.data?.version}</div>
              <div>{t("dashboard.tagline")}</div>
              <div>{t("settings.about.platform", { os: info.data?.os ?? "", arch: info.data?.arch ?? "" })}</div>
              <div>{t("settings.about.logs", { dir: info.data?.logDir ?? "" })}</div>
              <div className="pt-3">
                <UpdateCheck />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
