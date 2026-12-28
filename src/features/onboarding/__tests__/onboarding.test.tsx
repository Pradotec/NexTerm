import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { OnboardingHost, WhatsNewHost } from "@/features/onboarding/Onboarding";
import { resetMockBackend } from "@/lib/mock-backend";
import { qk } from "@/hooks/useData";
import { DEFAULT_SETTINGS, useSettings } from "@/stores/settings";
import { emptySessionInput } from "@/lib/sessions";
import type { AppInfo, Session } from "@/types";

const APP_INFO: AppInfo = {
  name: "NexTerm",
  version: "0.7.0",
  os: "preview",
  arch: "",
  dataDir: "",
  databasePath: "",
  logDir: "",
  vaultBackend: "",
  updatesConfigured: false,
};

const makeSession = (id: string): Session =>
  ({
    ...emptySessionInput({ name: id, host: `${id}.lan`, username: "ops", authMethod: "agent" }),
    id,
    sortOrder: 0,
    lastConnectedAt: null,
    createdAt: "",
    updatedAt: "",
  }) as Session;

/** Render a host with the sessions/app-info queries pre-seeded so gating is
 *  deterministic (no async fetch races), mirroring the real resolved state. */
function renderHost(
  node: React.ReactNode,
  opts: { sessions?: Session[]; version?: string; settings?: Partial<typeof DEFAULT_SETTINGS> } = {},
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(qk.sessions, opts.sessions ?? []);
  qc.setQueryData(qk.appInfo, { ...APP_INFO, version: opts.version ?? APP_INFO.version });
  useSettings.setState({ loaded: true, values: { ...DEFAULT_SETTINGS, ...opts.settings } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  resetMockBackend();
  useSettings.setState({ values: DEFAULT_SETTINGS, loaded: false });
});

describe("first-run onboarding", () => {
  it("shows on a genuine first run (no sessions, flag unset)", async () => {
    renderHost(<OnboardingHost />, { sessions: [], settings: { "onboarding.done": false } });
    expect(await screen.findByRole("dialog", { name: "Get started with NexTerm" })).toBeInTheDocument();
  });

  it("marks onboarding done and hides when Done is clicked", async () => {
    const user = userEvent.setup();
    renderHost(<OnboardingHost />, { sessions: [], settings: { "onboarding.done": false } });
    const dialog = await screen.findByRole("dialog", { name: "Get started with NexTerm" });
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(useSettings.getState().values["onboarding.done"]).toBe(true));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Get started with NexTerm" })).not.toBeInTheDocument(),
    );
    // The fresh install's version is seeded so "what's new" won't fire for it.
    expect(useSettings.getState().values["app.lastSeenVersion"]).toBe("0.7.0");
  });

  it("marks onboarding done when Skip is clicked", async () => {
    const user = userEvent.setup();
    renderHost(<OnboardingHost />, { sessions: [], settings: { "onboarding.done": false } });
    await screen.findByRole("dialog", { name: "Get started with NexTerm" });
    await user.click(screen.getByRole("button", { name: "Skip for now" }));
    await waitFor(() => expect(useSettings.getState().values["onboarding.done"]).toBe(true));
    expect(screen.queryByRole("dialog", { name: "Get started with NexTerm" })).not.toBeInTheDocument();
  });

  it("does NOT show for a returning user who has sessions", () => {
    renderHost(<OnboardingHost />, { sessions: [makeSession("web-01")], settings: { "onboarding.done": false } });
    expect(screen.queryByRole("dialog", { name: "Get started with NexTerm" })).not.toBeInTheDocument();
  });

  it("does NOT show once the flag is set", () => {
    renderHost(<OnboardingHost />, { sessions: [], settings: { "onboarding.done": true } });
    expect(screen.queryByRole("dialog", { name: "Get started with NexTerm" })).not.toBeInTheDocument();
  });
});

describe("what's new", () => {
  it("shows when the version advanced past the last seen version", async () => {
    renderHost(<WhatsNewHost />, {
      sessions: [makeSession("web-01")],
      version: "0.7.0",
      settings: { "onboarding.done": true, "app.lastSeenVersion": "0.6.0" },
    });
    expect(await screen.findByRole("dialog", { name: "What's new in 0.7.0" })).toBeInTheDocument();
    expect(screen.getByText(/Broadcast groups/)).toBeInTheDocument();
  });

  it("records the current version when dismissed", async () => {
    const user = userEvent.setup();
    renderHost(<WhatsNewHost />, {
      sessions: [makeSession("web-01")],
      version: "0.7.0",
      settings: { "onboarding.done": true, "app.lastSeenVersion": "0.6.0" },
    });
    await screen.findByRole("dialog", { name: "What's new in 0.7.0" });
    await user.click(screen.getByRole("button", { name: "Got it" }));
    await waitFor(() => expect(useSettings.getState().values["app.lastSeenVersion"]).toBe("0.7.0"));
    expect(screen.queryByRole("dialog", { name: "What's new in 0.7.0" })).not.toBeInTheDocument();
  });

  it("does NOT show on the very first run (onboarding covers it)", () => {
    renderHost(<WhatsNewHost />, {
      sessions: [],
      version: "0.7.0",
      settings: { "onboarding.done": false, "app.lastSeenVersion": "0.6.0" },
    });
    expect(screen.queryByRole("dialog", { name: "What's new in 0.7.0" })).not.toBeInTheDocument();
  });

  it("does NOT show again for the current version", () => {
    renderHost(<WhatsNewHost />, {
      sessions: [makeSession("web-01")],
      version: "0.7.0",
      settings: { "onboarding.done": true, "app.lastSeenVersion": "0.7.0" },
    });
    expect(screen.queryByRole("dialog", { name: "What's new in 0.7.0" })).not.toBeInTheDocument();
  });
});
