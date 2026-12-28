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

describe("Verify transfers (checksum) setting", () => {
  it("defaults off and persists when enabled", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole("button", { name: "Security" }));
    const toggle = await screen.findByLabelText("transfer.verifyChecksum");
    expect(toggle).not.toBeChecked();

    await user.click(toggle);
    await waitFor(() => expect(useSettings.getState().values["transfer.verifyChecksum"]).toBe(true));
    expect(mockState.settings["transfer.verifyChecksum"]).toBe(true);
  });
});
