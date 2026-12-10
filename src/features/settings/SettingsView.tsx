import { useState } from "react";
import { toast } from "sonner";
import { Info, Keyboard, Palette, Plug, Shield, SquareTerminal, HardDrive, Wrench } from "lucide-react";
import { useSettings, type Settings } from "@/stores/settings";
import { useAppInfo, useShells } from "@/hooks/useData";
import { Input, Select } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/prompt";
import { Kbd, Switch } from "@/components/ui/misc";
import { SHORTCUTS } from "@/lib/shortcuts";
import { cn, shortcutLabel } from "@/lib/utils";
import { writeClipboard } from "@/lib/clipboard";
import { BackupSettings, UpdateCheck } from "@/features/maintenance/Maintenance";

type SectionId = "appearance" | "terminal" | "connections" | "security" | "storage" | "shortcuts" | "advanced" | "about";

const SECTIONS: { id: SectionId; label: string; icon: React.ReactNode }[] = [
  { id: "appearance", label: "Appearance", icon: <Palette /> },
  { id: "terminal", label: "Terminal", icon: <SquareTerminal /> },
  { id: "connections", label: "Connections", icon: <Plug /> },
  { id: "security", label: "Security", icon: <Shield /> },
  { id: "storage", label: "Storage", icon: <HardDrive /> },
  { id: "shortcuts", label: "Keyboard shortcuts", icon: <Keyboard /> },
  { id: "advanced", label: "Advanced", icon: <Wrench /> },
  { id: "about", label: "About", icon: <Info /> },
];

const ACCENTS = ["#5B9CF5", "#36B879", "#A57CF0", "#E5AD4E", "#E45C68", "#4CC2D1"];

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

function useSetting<K extends keyof Settings>(key: K): [Settings[K], (v: Settings[K]) => void] {
  const value = useSettings((s) => s.values[key]);
  const update = useSettings((s) => s.update);
  return [value, (v) => update({ [key]: v } as Partial<Settings>).catch((e) => toast.error(String(e?.message ?? e)))];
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
  const [section, setSection] = useState<SectionId>("appearance");
  const [accent, setAccent] = useSetting("appearance.accent");
  const [font, setFont] = useSetting("terminal.fontFamily");
  const shells = useShells();
  const info = useAppInfo();
  const reset = useSettings((s) => s.reset);

  return (
    <div className="flex h-full">
      <aside className="w-56 shrink-0 border-r border-border p-3">
        <h1 className="px-2 pb-3 text-[1.1rem] font-semibold text-fg">Settings</h1>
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
            {s.label}
          </button>
        ))}
      </aside>
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="max-w-3xl px-8 py-6">
          <h2 className="mb-2 text-[1.15rem] font-semibold text-fg">{SECTIONS.find((s) => s.id === section)?.label}</h2>

          {section === "appearance" && (
            <>
              <Row label="Theme">
                <SelectSetting k="appearance.theme" options={[{ value: "dark", label: "Dark" }, { value: "light", label: "Light" }, { value: "system", label: "Follow system" }]} />
              </Row>
              <Row label="Accent color">
                <div className="flex items-center gap-1.5">
                  {ACCENTS.map((c) => (
                    <button
                      key={c}
                      aria-label={`Accent ${c}`}
                      onClick={() => setAccent(c)}
                      className={cn("size-6 rounded-full", accent.toLowerCase() === c.toLowerCase() && "ring-2 ring-fg ring-offset-2 ring-offset-bg")}
                      style={{ background: c }}
                    />
                  ))}
                  <input aria-label="Custom accent" type="color" value={accent} onChange={(e) => setAccent(e.target.value)} className="size-6 cursor-pointer rounded border-0 bg-transparent p-0" />
                </div>
              </Row>
              <Row label="Interface density">
                <SelectSetting k="appearance.density" options={[{ value: "comfortable", label: "Comfortable" }, { value: "compact", label: "Compact" }]} />
              </Row>
              <Row label="Interface font size" hint="In pixels">
                <NumberSetting k="appearance.uiFontSize" min={11} max={18} />
              </Row>
            </>
          )}

          {section === "terminal" && (
            <>
              <Row label="Default local shell">
                <SelectSetting
                  k="terminal.defaultShell"
                  options={[{ value: "", label: "System default" }, ...(shells.data ?? []).map((s) => ({ value: s.id, label: s.name }))]}
                />
              </Row>
              <Row label="Font family" hint="CSS font list; the first installed font is used">
                <Input aria-label="Terminal font" className="font-mono text-[0.8rem]" value={font} onChange={(e) => setFont(e.target.value)} />
              </Row>
              <Row label="Font size">
                <NumberSetting k="terminal.fontSize" min={8} max={32} />
              </Row>
              <Row label="Line height">
                <NumberSetting k="terminal.lineHeight" min={1} max={2} step={0.05} />
              </Row>
              <Row label="Cursor style">
                <SelectSetting k="terminal.cursorStyle" options={[{ value: "block", label: "Block" }, { value: "bar", label: "Bar" }, { value: "underline", label: "Underline" }]} />
              </Row>
              <Row label="Blinking cursor">
                <BoolSetting k="terminal.cursorBlink" />
              </Row>
              <Row label="Scrollback lines">
                <NumberSetting k="terminal.scrollback" min={0} max={200000} step={1000} />
              </Row>
              <Row label="GPU rendering (WebGL)" hint="Falls back to the standard renderer automatically. Applies to new terminals.">
                <BoolSetting k="terminal.webgl" />
              </Row>
              <Row label="Visual bell">
                <BoolSetting k="terminal.bell" />
              </Row>
              <Row label="Copy on select">
                <BoolSetting k="terminal.copyOnSelect" />
              </Row>
              <Row label="Default terminal type ($TERM)">
                <SelectSetting k="terminal.defaultTerminalType" options={["xterm-256color", "xterm", "vt100", "linux", "screen-256color"].map((v) => ({ value: v, label: v }))} />
              </Row>
            </>
          )}

          {section === "connections" && (
            <>
              <Row label="Default SSH port">
                <NumberSetting k="connections.defaultSshPort" min={1} max={65535} />
              </Row>
              <Row label="Connection timeout" hint="Seconds">
                <NumberSetting k="connections.timeoutSecs" min={1} max={600} />
              </Row>
              <Row label="Keepalive interval" hint="Seconds, 0 disables">
                <NumberSetting k="connections.keepaliveSecs" min={0} max={3600} />
              </Row>
              <Row label="Default authentication for new sessions">
                <SelectSetting k="connections.defaultAuth" options={[{ value: "password", label: "Password" }, { value: "key", label: "Private key" }, { value: "agent", label: "SSH agent" }]} />
              </Row>
              <p className="pt-3 text-[0.82rem] text-muted">
                Interactive sessions are never reconnected automatically: after a disconnect, press Enter in the terminal to open a fresh connection, so no command is ever replayed.
              </p>
            </>
          )}

          {section === "security" && (
            <>
              <Row label="Host key policy" hint="Unknown hosts always require explicit confirmation; changed keys are refused.">
                <span className="text-fg-2">Strict (ask)</span>
              </Row>
              <Row label="Confirm before connecting to production">
                <BoolSetting k="security.confirmProductionConnect" />
              </Row>
              <Row label="Credential vault" hint="Secrets never touch NexTerm's database">
                <span className="text-right text-fg-2">{info.data?.vaultBackend ?? "…"}</span>
              </Row>
            </>
          )}

          {section === "storage" && (
            <>
              <Row label="Database">
                <span data-selectable className="truncate font-mono text-[0.8rem] text-fg-2" title={info.data?.databasePath}>
                  {info.data?.databasePath}
                </span>
              </Row>
              <Row label="Data folder">
                <Button variant="secondary" size="sm" onClick={() => info.data && writeClipboard(info.data.dataDir).then(() => toast.success("Path copied"))}>
                  Copy path
                </Button>
              </Row>
              <Row label="History retention" hint="Days, 0 keeps everything. Applied at startup.">
                <NumberSetting k="history.retentionDays" min={0} max={3650} />
              </Row>
              <Row label="Command history" hint="Record commands sent through explicit command-execution features">
                <BoolSetting k="history.commandHistory" />
              </Row>
              <Row label="Restore tabs on startup" hint="Reopens views such as Dashboard or Settings. Terminal tabs never reconnect automatically.">
                <BoolSetting k="workspace.restoreTabs" />
              </Row>
              <p className="pt-3 text-[0.82rem] text-muted">Session import/export is available from the sidebar menu. Exports never contain passwords or keys.</p>
              <h3 className="pt-5 text-[0.95rem] font-semibold text-fg">Backup &amp; restore</h3>
              <BackupSettings />
            </>
          )}

          {section === "shortcuts" && (
            <div className="divide-y divide-border/60">
              {Object.values(SHORTCUTS).map((s) => (
                <div key={s.keys} className="flex items-center py-2">
                  <span className="flex-1 text-fg">{s.label}</span>
                  {!s.global && <span className="mr-3 text-[0.78rem] text-muted">outside terminals</span>}
                  <Kbd>{shortcutLabel(s.keys)}</Kbd>
                </div>
              ))}
              <div className="flex items-center py-2">
                <span className="flex-1 text-fg">Copy / paste in terminal</span>
                <Kbd>{shortcutLabel("Ctrl+Shift+C")}</Kbd>
                <span className="mx-1 text-muted">/</span>
                <Kbd>{shortcutLabel("Ctrl+Shift+V")}</Kbd>
              </div>
            </div>
          )}

          {section === "advanced" && (
            <>
              <Row label="Debug logging" hint="Set NEXTERM_LOG=debug to enable verbose native logs. Secrets are never logged.">
                <BoolSetting k="advanced.debugLogs" />
              </Row>
              <Row label="Reset all settings">
                <Button
                  variant="danger"
                  size="sm"
                  onClick={async () => {
                    if (!(await confirmDialog({ title: "Reset all settings?", message: "Settings return to their defaults. Sessions and credentials are not affected.", confirmLabel: "Reset", danger: true }))) return;
                    await reset();
                    toast.success("Settings reset");
                  }}
                >
                  Reset
                </Button>
              </Row>
            </>
          )}

          {section === "about" && (
            <div className="space-y-2 pt-2 text-fg-2" data-selectable>
              <div className="text-[1.05rem] font-semibold text-fg">NexTerm {info.data?.version}</div>
              <div>One workspace. Every server.</div>
              <div>
                Platform: {info.data?.os} {info.data?.arch}
              </div>
              <div>Logs and crash reports: {info.data?.logDir}</div>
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
