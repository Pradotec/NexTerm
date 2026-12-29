import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "@/App";
import { api } from "@/lib/ipc";
import * as clipboard from "@/lib/clipboard";
import { resetMockBackend } from "@/lib/mock-backend";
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

describe("Diagnostics settings", () => {
  it("copies the diagnostics bundle to the clipboard", async () => {
    const user = userEvent.setup();
    const writeClipboard = vi.spyOn(clipboard, "writeClipboard").mockResolvedValue(undefined);
    const copyDiagnostics = vi.spyOn(api, "copyDiagnostics");

    renderApp();
    await user.click(await screen.findByRole("button", { name: "Diagnostics" }));
    await user.click(screen.getByRole("button", { name: "Copy diagnostics" }));

    await waitFor(() => expect(copyDiagnostics).toHaveBeenCalled());
    await waitFor(() => expect(writeClipboard).toHaveBeenCalledWith(expect.stringContaining("NexTerm diagnostics")));
  });

  it("renders the fetched application log in the viewer", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole("button", { name: "Diagnostics" }));

    // The log is fetched lazily, only when the viewer is opened.
    await user.click(screen.getByRole("button", { name: "Open log viewer" }));

    const viewer = await screen.findByLabelText("Application log");
    await waitFor(() => expect(viewer).toHaveTextContent("opening database"));
    // Refresh and Copy controls appear once the log is loaded.
    expect(screen.getByRole("button", { name: "Refresh" })).toBeInTheDocument();
  });
});
