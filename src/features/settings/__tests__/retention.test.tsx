import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "@/App";
import { mockState, resetMockBackend } from "@/lib/mock-backend";
import { api } from "@/lib/ipc";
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

describe("History retention settings", () => {
  it("max rows per log persists and rejects out-of-range values", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole("button", { name: "Storage" }));

    const input = (await screen.findByLabelText("history.maxRows")) as HTMLInputElement;
    expect(input.value).toBe("50000"); // default

    fireEvent.change(input, { target: { value: "1000" } });
    await waitFor(() => expect(useSettings.getState().values["history.maxRows"]).toBe(1000));
    expect(mockState.settings["history.maxRows"]).toBe(1000);

    // 0 = unlimited is accepted; negatives are rejected (clamped to last valid).
    fireEvent.change(input, { target: { value: "0" } });
    await waitFor(() => expect(useSettings.getState().values["history.maxRows"]).toBe(0));
    fireEvent.change(input, { target: { value: "-5" } });
    expect(useSettings.getState().values["history.maxRows"]).toBe(0);
  });

  it("Prune now calls the backend command", async () => {
    const user = userEvent.setup();
    const spy = vi.spyOn(api, "pruneHistoryNow");
    renderApp();
    await user.click(await screen.findByRole("button", { name: "Storage" }));

    await user.click(await screen.findByRole("button", { name: "Prune now" }));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    spy.mockRestore();
  });
});
