import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "@/App";
import { mockState, resetMockBackend } from "@/lib/mock-backend";
import { useWorkspace } from "@/stores/workspace";
import { useUi } from "@/stores/ui";
import { DEFAULT_SETTINGS, useSettings } from "@/stores/settings";
import { useDock } from "@/stores/dock";
import { LAYOUTS } from "@/lib/layouts";

function renderApp() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <App />
    </QueryClientProvider>,
  );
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
  useSettings.setState({ values: { ...DEFAULT_SETTINGS, "onboarding.done": true }, loaded: true });
  useDock.getState().reset(LAYOUTS[0]);
});

describe("Session logging setting", () => {
  it("renders the logging selector and persists the choice", async () => {
    const user = userEvent.setup();
    renderApp();
    // Switch to the Terminal settings section.
    await user.click(await screen.findByRole("button", { name: "Terminal" }));
    const select = await screen.findByLabelText("terminal.logging");
    expect(select).toHaveValue("off");

    await user.selectOptions(select, "clean");
    await waitFor(() => expect(useSettings.getState().values["terminal.logging"]).toBe("clean"));
    // Persisted to the backend.
    expect(mockState.settings["terminal.logging"]).toBe("clean");

    // The "Open logs folder" button is available and calls the backend without throwing.
    await user.click(screen.getByRole("button", { name: "Open logs folder" }));
  });
});
