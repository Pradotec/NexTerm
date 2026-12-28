import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

describe("Transfer limit settings", () => {
  it("max concurrent transfers persists and rejects out-of-range values", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole("button", { name: "Security" }));

    const input = (await screen.findByLabelText("transfer.maxConcurrent")) as HTMLInputElement;
    expect(input.value).toBe("3"); // default

    fireEvent.change(input, { target: { value: "8" } });
    await waitFor(() => expect(useSettings.getState().values["transfer.maxConcurrent"]).toBe(8));
    expect(mockState.settings["transfer.maxConcurrent"]).toBe(8);

    // Values outside 1–16 are rejected, leaving the last valid value in place.
    fireEvent.change(input, { target: { value: "99" } });
    fireEvent.change(input, { target: { value: "0" } });
    expect(useSettings.getState().values["transfer.maxConcurrent"]).toBe(8);
  });

  it("bandwidth limit is shown in MB/s but stored as bytes/second", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole("button", { name: "Security" }));

    const input = (await screen.findByLabelText("transfer.maxBytesPerSec")) as HTMLInputElement;
    expect(input.value).toBe("0"); // 0 MB/s = unlimited by default

    fireEvent.change(input, { target: { value: "5" } });
    await waitFor(() => expect(useSettings.getState().values["transfer.maxBytesPerSec"]).toBe(5_000_000));
    expect(mockState.settings["transfer.maxBytesPerSec"]).toBe(5_000_000);

    // Back to unlimited.
    fireEvent.change(input, { target: { value: "0" } });
    await waitFor(() => expect(useSettings.getState().values["transfer.maxBytesPerSec"]).toBe(0));
  });
});
