import { toast } from "sonner";
import { create } from "zustand";
import { api } from "@/lib/ipc";
import { designVariables, resolveDesign, type DesignId } from "@/lib/themes";
import { layoutById, type LayoutId } from "@/lib/layouts";
import type { OutputTrigger } from "@/types";

/** A design id (see lib/themes), or the legacy values "dark" / "light" / "system". */
export type ThemeMode = DesignId | "dark" | "light" | "system";
export type CursorStyle = "block" | "bar" | "underline";

export interface Settings {
  "appearance.theme": ThemeMode;
  /** Use Paper while the OS is in light mode, the chosen design otherwise. */
  "appearance.followSystem": boolean;
  /** Interface layout (lib/layouts): where the sidebar, tabs and tools sit. */
  "appearance.layout": LayoutId;
  "appearance.accent": string;
  /** Colorful protocol icon treatment for session rows and tabs. Layers on top of any design. */
  "appearance.sessionIcons": "classic" | "vivid" | "gradient" | "duotone";
  /** Which home screen the empty workspace / Dashboard tab shows. */
  "appearance.home": "dashboard" | "launcher" | "zones";
  /**
   * How session rows and home cards are constructed (radius, borders, dividers,
   * elevation, fill, density) — independent of colours. Layers on any design.
   */
  "appearance.blockStyle": "flat" | "elevated" | "outlined" | "pill" | "glass";
  /** Interface language. "system" follows navigator.language (fr* → French, else English). */
  "appearance.language": "system" | "en" | "fr";
  "appearance.density": "comfortable" | "compact";
  "appearance.uiFontSize": number;
  "terminal.fontFamily": string;
  "terminal.fontSize": number;
  "terminal.lineHeight": number;
  "terminal.cursorStyle": CursorStyle;
  "terminal.cursorBlink": boolean;
  "terminal.scrollback": number;
  "terminal.webgl": boolean;
  "terminal.bell": boolean;
  /** Selecting text with the mouse copies it to the clipboard immediately (PuTTY/MobaXterm style). */
  "terminal.copyOnSelect": boolean;
  /** Right-click pastes the clipboard into the terminal; Shift+right-click still opens the context menu. */
  "terminal.rightClickPaste": boolean;
  /** Ctrl+V (Cmd+V on macOS) pastes the clipboard. On macOS Ctrl+V keeps sending ^V to the shell. */
  "terminal.ctrlVPaste": boolean;
  /** Tint error/warning/success keywords in plain output (skipped for coloured/interactive programs). */
  "terminal.highlightOutput": boolean;
  "terminal.defaultShell": string;
  "terminal.defaultTerminalType": string;
  /** Server status bar (CPU, RAM, network, disks) under connected SSH terminals. */
  "terminal.serverStatusBar": boolean;
  "terminal.serverStatusIntervalSecs": number;
  /** The SSH file explorer follows the terminal's `cd` (when the shell reports it). */
  "terminal.filesFollowCwd": boolean;
  /** Record terminal session output to a log file by default (per-session overridable). */
  "terminal.logging": "off" | "raw" | "clean";
  /** Output triggers applied to every session (merged with each session's own list). */
  "terminal.triggers": OutputTrigger[];
  "connections.defaultSshPort": number;
  "connections.timeoutSecs": number;
  "connections.keepaliveSecs": number;
  "connections.defaultAuth": "password" | "key" | "agent";
  "security.confirmProductionConnect": boolean;
  "security.clipboardClearSecs": number;
  /** Text copied on a remote desktop (RDP in a tab) lands in the local clipboard and back. */
  "remoteDesktop.clipboardSync": boolean;
  /** Verify each SFTP transfer's integrity with a SHA-256 checksum (opt-in; costs a full re-read). */
  "transfer.verifyChecksum": boolean;
  /** How many file-transfer jobs run at once (clamped 1–16). */
  "transfer.maxConcurrent": number;
  /** Global bandwidth cap for all active transfers, in bytes/second. 0 = unlimited. */
  "transfer.maxBytesPerSec": number;
  /** Mount-as-drive VFS cache tuning (rclone). */
  "mount.cacheMode": "off" | "minimal" | "writes" | "full";
  "mount.cacheMaxSize": string;
  "mount.readAhead": string;
  "history.retentionDays": number;
  /** Per-table cap on history rows; the oldest beyond it are pruned. 0 = unlimited. */
  "history.maxRows": number;
  "history.commandHistory": boolean;
  "advanced.debugLogs": boolean;
  "workspace.restoreTabs": boolean;
  "dashboard.hiddenWidgets": string[];
  /** User remaps: shortcut id -> combo such as `Ctrl+Alt+T`. Missing ids use the default. */
  "keyboard.shortcuts": Record<string, string>;
  /** First-run onboarding dismissed/completed. Shown once (see features/onboarding). */
  "onboarding.done": boolean;
  /** App version the "what's new" panel was last shown for. Empty = never tracked. */
  "app.lastSeenVersion": string;
}

export const DEFAULT_SETTINGS: Settings = {
  "appearance.theme": "nexterm",
  "appearance.followSystem": false,
  "appearance.layout": "studio",
  "appearance.accent": "#5B9CF5",
  "appearance.sessionIcons": "classic",
  "appearance.home": "dashboard",
  "appearance.blockStyle": "flat",
  "appearance.language": "system",
  "appearance.density": "comfortable",
  "appearance.uiFontSize": 13,
  "terminal.fontFamily": '"Cascadia Code", "JetBrains Mono", Consolas, "DejaVu Sans Mono", monospace',
  "terminal.fontSize": 14,
  "terminal.lineHeight": 1.15,
  "terminal.cursorStyle": "block",
  "terminal.cursorBlink": true,
  "terminal.scrollback": 10000,
  "terminal.webgl": true,
  "terminal.bell": false,
  "terminal.copyOnSelect": true,
  "terminal.rightClickPaste": true,
  "terminal.ctrlVPaste": true,
  "terminal.highlightOutput": false,
  "terminal.defaultShell": "",
  "terminal.defaultTerminalType": "xterm-256color",
  "terminal.serverStatusBar": true,
  "terminal.serverStatusIntervalSecs": 3,
  "terminal.filesFollowCwd": true,
  "terminal.logging": "off",
  "terminal.triggers": [],
  "connections.defaultSshPort": 22,
  "connections.timeoutSecs": 15,
  "connections.keepaliveSecs": 30,
  "connections.defaultAuth": "password",
  "security.confirmProductionConnect": true,
  "security.clipboardClearSecs": 0,
  "remoteDesktop.clipboardSync": true,
  "transfer.verifyChecksum": false,
  "transfer.maxConcurrent": 3,
  "transfer.maxBytesPerSec": 0,
  "mount.cacheMode": "full",
  "mount.cacheMaxSize": "10G",
  "mount.readAhead": "128M",
  "history.retentionDays": 90,
  "history.maxRows": 50000,
  "history.commandHistory": true,
  "advanced.debugLogs": false,
  "workspace.restoreTabs": true,
  "dashboard.hiddenWidgets": [],
  "keyboard.shortcuts": {},
  "onboarding.done": false,
  "app.lastSeenVersion": "",
};

interface SettingsStore {
  values: Settings;
  loaded: boolean;
  load: () => Promise<void>;
  update: (patch: Partial<Settings>) => Promise<void>;
  reset: () => Promise<void>;
}

export const useSettings = create<SettingsStore>((set, get) => ({
  values: DEFAULT_SETTINGS,
  loaded: false,
  async load() {
    const stored = await api.getSettings();
    const merged = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
    for (const [k, v] of Object.entries(stored)) {
      if (k in DEFAULT_SETTINGS && v !== null && typeof v === typeof (DEFAULT_SETTINGS as unknown as Record<string, unknown>)[k]) {
        merged[k] = v;
      }
    }
    set({ values: merged as unknown as Settings, loaded: true });
  },
  async update(patch) {
    const prev = get().values;
    set({ values: { ...prev, ...patch } });
    try {
      await api.setSettings(patch as Record<string, unknown>);
    } catch (e) {
      set({ values: prev });
      throw e;
    }
  },
  async reset() {
    await api.resetSettings();
    set({ values: DEFAULT_SETTINGS });
  },
}));

export function activeDesign(s: Settings, prefersDark: boolean) {
  return resolveDesign(s["appearance.theme"], s["appearance.followSystem"], prefersDark);
}

/** Applies design, accent and density to the document root. */
export function applyAppearance(s: Settings, prefersDark: boolean) {
  const root = document.documentElement;
  const design = activeDesign(s, prefersDark);
  root.dataset.theme = design.mode;
  root.dataset.design = design.id;
  root.dataset.layout = layoutById(s["appearance.layout"]).id;
  for (const [k, v] of Object.entries(designVariables(design))) root.style.setProperty(k, v);
  root.dataset.density = s["appearance.density"];
  root.dataset.sessionIcons = s["appearance.sessionIcons"];
  root.dataset.blockStyle = s["appearance.blockStyle"];
  root.style.setProperty("--nx-accent", s["appearance.accent"]);
  root.style.fontSize = `${s["appearance.uiFontSize"]}px`;
}

/** One setting with its setter; a failed save is reported as a toast. */
export function useSetting<K extends keyof Settings>(key: K): [Settings[K], (v: Settings[K]) => void] {
  const value = useSettings((s) => s.values[key]);
  const update = useSettings((s) => s.update);
  return [value, (v) => update({ [key]: v } as Partial<Settings>).catch((e) => toast.error(String(e?.message ?? e)))];
}
