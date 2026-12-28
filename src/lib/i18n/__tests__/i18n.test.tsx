import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "@/App";
import { mockState, resetMockBackend } from "@/lib/mock-backend";
import { useWorkspace } from "@/stores/workspace";
import { useUi } from "@/stores/ui";
import { DEFAULT_SETTINGS, useSettings } from "@/stores/settings";
import { useDock } from "@/stores/dock";
import { LAYOUTS } from "@/lib/layouts";
import { resolveLanguage, translate, useI18n, type Language } from "@/lib/i18n";

function renderApp() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <App />
    </QueryClientProvider>,
  );
}

function setLanguage(lang: "system" | "en" | "fr") {
  // App loads settings from the backend on mount, so seed the backend too —
  // otherwise its load would clobber the store value with the default ("system").
  mockState.settings["appearance.language"] = lang;
  useSettings.setState({ values: { ...DEFAULT_SETTINGS, "appearance.language": lang, "onboarding.done": true }, loaded: true });
  useI18n.setState({ lang: resolveLanguage(lang) });
}

beforeEach(() => {
  resetMockBackend();
  useWorkspace.setState({
    tabs: [{ id: "settings", kind: "settings", title: "Settings" }],
    activeTabId: "settings",
    closedTabs: [],
  });
  useUi.setState({
    editor: null,
    sessionFilter: "",
    selectedSessionIds: [],
    sidebarCollapsed: false,
    sidebarSection: "all",
    paletteOpen: false,
  });
  useSettings.setState({ values: DEFAULT_SETTINGS, loaded: false });
  useDock.getState().reset(LAYOUTS[0]);
  useI18n.setState({ lang: resolveLanguage("system") });
});

describe("i18n layer", () => {
  it("resolves `system` to English in jsdom (navigator.language is English)", () => {
    expect(navigator.language.toLowerCase().startsWith("fr")).toBe(false);
    expect(resolveLanguage("system")).toBe("en");
  });

  it("interpolates variables and selects plurals", () => {
    const en: Language = "en";
    const fr: Language = "fr";
    expect(translate(en, "bulk.title", { count: 2 })).toBe("Edit 2 sessions");
    expect(translate(fr, "settings.title")).toBe("Paramètres");
    // Plural: the English catalog uses "one|other" on count.
    expect(translate(en, "sshImport.importHosts", { count: 1 })).toBe("Import 1 host");
    expect(translate(en, "sshImport.importHosts", { count: 3 })).toBe("Import 3 hosts");
  });
});

describe("live language switching in the UI", () => {
  it("renders the Settings screen in English with `en`", async () => {
    setLanguage("en");
    renderApp();
    expect(await screen.findByRole("heading", { name: "Settings" })).toBeInTheDocument();
    const sidebar = screen.getByRole("navigation", { name: "Sidebar" });
    expect(within(sidebar).getByRole("button", { name: "New session" })).toBeInTheDocument();
  });

  it("renders the Settings screen in French with `fr`", async () => {
    setLanguage("fr");
    renderApp();
    expect(await screen.findByRole("heading", { name: "Paramètres" })).toBeInTheDocument();
    const sidebar = screen.getByRole("navigation", { name: "Barre latérale" });
    expect(within(sidebar).getByRole("button", { name: "Nouvelle session" })).toBeInTheDocument();
  });

  it("applies a language change live, without remounting", async () => {
    setLanguage("en");
    renderApp();
    expect(await screen.findByRole("heading", { name: "Settings" })).toBeInTheDocument();

    // Change the language setting the way the SettingsView selector does.
    useSettings.getState().update({ "appearance.language": "fr" });
    await waitFor(() => expect(screen.getByRole("heading", { name: "Paramètres" })).toBeInTheDocument());
    expect(screen.queryByRole("heading", { name: "Settings" })).not.toBeInTheDocument();

    // And back to English.
    useSettings.getState().update({ "appearance.language": "en" });
    await waitFor(() => expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument());
  });
});
