import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "@/App";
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
    tabs: [{ id: "dashboard", kind: "dashboard", title: "Dashboard" }],
    activeTabId: "dashboard",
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
  useDock.setState((s) => ({ docks: { ...s.docks, hidden: ["details"] } }));
});

const sidebar = () => screen.getByRole("navigation", { name: "Sidebar" });

describe("Block style", () => {
  it("offers five block styles and applies the choice to the document root", async () => {
    const user = userEvent.setup();
    renderApp();

    // Default is "flat".
    await waitFor(() => expect(document.documentElement.dataset.blockStyle).toBe("flat"));

    await user.click(within(sidebar()).getByRole("button", { name: "Settings" }));
    const group = await screen.findByRole("radiogroup", { name: "Block style" });
    expect(within(group).getAllByRole("radio")).toHaveLength(5);

    await user.click(within(group).getByRole("radio", { name: "Block style Elevated" }));
    await waitFor(() => expect(useSettings.getState().values["appearance.blockStyle"]).toBe("elevated"));
    await waitFor(() => expect(document.documentElement.dataset.blockStyle).toBe("elevated"));
    expect(within(group).getByRole("radio", { name: "Block style Elevated" })).toHaveAttribute("aria-checked", "true");

    await user.click(within(group).getByRole("radio", { name: "Block style Glass" }));
    await waitFor(() => expect(useSettings.getState().values["appearance.blockStyle"]).toBe("glass"));
    await waitFor(() => expect(document.documentElement.dataset.blockStyle).toBe("glass"));
  });
});
