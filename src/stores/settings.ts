import { create } from "zustand";
import { api } from "@/lib/ipc";

export type ThemeMode = "dark" | "light" | "system";
export type CursorStyle = "block" | "bar" | "underline";

export interface Settings {
  "appearance.theme": ThemeMode;
  "appearance.accent": string;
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
  "terminal.copyOnSelect": boolean;
  "terminal.defaultShell": string;
  "terminal.defaultTerminalType": string;
  /** Server status bar (CPU, RAM, network, disks) under connected SSH terminals. */
  "terminal.serverStatusBar": boolean;
  "terminal.serverStatusIntervalSecs": number;
  "connections.defaultSshPort": number;
  "connections.timeoutSecs": number;
  "connections.keepaliveSecs": number;
  "connections.defaultAuth": "password" | "key" | "agent";
  "security.confirmProductionConnect": boolean;
  "security.clipboardClearSecs": number;
  "history.retentionDays": number;
  "history.commandHistory": boolean;
  "advanced.debugLogs": boolean;
  "workspace.restoreTabs": boolean;
  "dashboard.hiddenWidgets": string[];
  /** User remaps: shortcut id -> combo such as `Ctrl+Alt+T`. Missing ids use the default. */
  "keyboard.shortcuts": Record<string, string>;
}

export const DEFAULT_SETTINGS: Settings = {
  "appearance.theme": "dark",
  "appearance.accent": "#5B9CF5",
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
  "terminal.copyOnSelect": false,
  "terminal.defaultShell": "",
  "terminal.defaultTerminalType": "xterm-256color",
  "terminal.serverStatusBar": true,
  "terminal.serverStatusIntervalSecs": 3,
  "connections.defaultSshPort": 22,
  "connections.timeoutSecs": 15,
  "connections.keepaliveSecs": 30,
  "connections.defaultAuth": "password",
  "security.confirmProductionConnect": true,
  "security.clipboardClearSecs": 0,
  "history.retentionDays": 90,
  "history.commandHistory": true,
  "advanced.debugLogs": false,
  "workspace.restoreTabs": true,
  "dashboard.hiddenWidgets": [],
  "keyboard.shortcuts": {},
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

/** Applies theme, accent and density to the document root. */
export function applyAppearance(s: Settings, prefersDark: boolean) {
  const root = document.documentElement;
  const theme = s["appearance.theme"] === "system" ? (prefersDark ? "dark" : "light") : s["appearance.theme"];
  root.dataset.theme = theme;
  root.dataset.density = s["appearance.density"];
  root.style.setProperty("--nx-accent", s["appearance.accent"]);
  root.style.fontSize = `${s["appearance.uiFontSize"]}px`;
}
