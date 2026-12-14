import { beforeEach, describe, expect, it } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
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

async function createSession(user: ReturnType<typeof userEvent.setup>, name: string, host: string, env = "production") {
  await user.click(within(sidebar()).getByRole("button", { name: "New session" }));
  const dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByLabelText("Name"), name);
  await user.type(within(dialog).getByLabelText("Host"), host);
  await user.type(within(dialog).getByLabelText("Username"), "admin");
  await user.selectOptions(within(dialog).getByLabelText("Environment"), env);
  await user.click(within(dialog).getByRole("button", { name: "Create session" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
}

describe("Session icon styles", () => {
  it("switches the rendered session badge when the icon style changes", async () => {
    const user = userEvent.setup();
    renderApp();
    await createSession(user, "web-01", "10.0.0.1");
    const tree = await screen.findByRole("tree", { name: "Sessions" });

    // Classic default: a bare glyph, no styled badge container.
    expect(tree.querySelector("[data-icon-style]")).toBeNull();
    expect(document.documentElement.dataset.sessionIcons).toBe("classic");

    await user.click(within(sidebar()).getByRole("button", { name: "Settings" }));
    const group = await screen.findByRole("radiogroup", { name: "Session icons" });
    expect(within(group).getAllByRole("radio")).toHaveLength(4);

    await user.click(within(group).getByRole("radio", { name: "Session icons Vivid" }));
    await waitFor(() => expect(document.documentElement.dataset.sessionIcons).toBe("vivid"));
    expect(within(group).getByRole("radio", { name: "Session icons Vivid" })).toHaveAttribute("aria-checked", "true");
    // The live session row now renders a vivid badge container.
    await waitFor(() => expect(tree.querySelector('[data-icon-style="vivid"]')).not.toBeNull());

    await user.click(within(group).getByRole("radio", { name: "Session icons Duotone" }));
    await waitFor(() => expect(tree.querySelector('[data-icon-style="duotone"]')).not.toBeNull());
  });
});

describe("Home screen choices", () => {
  it("renders the Launcher home when selected", async () => {
    renderApp();
    await screen.findByText("Welcome to NexTerm");
    await act(async () => {
      await useSettings.getState().update({ "appearance.home": "launcher" });
    });
    expect(await screen.findByRole("button", { name: "New Session" })).toBeInTheDocument();
    expect(screen.queryByText("Welcome to NexTerm")).not.toBeInTheDocument();
  });

  it("renders the Zones home when selected", async () => {
    renderApp();
    await screen.findByText("Welcome to NexTerm");
    await act(async () => {
      await useSettings.getState().update({ "appearance.home": "zones" });
    });
    expect(await screen.findByText("Quick launch")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: /Workspace/ })).toBeInTheDocument();
  });

  it("offers Dashboard, Launcher and Zones in settings", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(within(sidebar()).getByRole("button", { name: "Settings" }));
    const group = await screen.findByRole("radiogroup", { name: "Home screen" });
    expect(within(group).getAllByRole("radio")).toHaveLength(3);
    await user.click(within(group).getByRole("radio", { name: "Home screen Zones" }));
    await waitFor(() => expect(useSettings.getState().values["appearance.home"]).toBe("zones"));
  });
});
