import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "@/App";
import { mockState, resetMockBackend } from "@/lib/mock-backend";
import { useWorkspace } from "@/stores/workspace";
import { useUi } from "@/stores/ui";
import { DEFAULT_SETTINGS, useSettings } from "@/stores/settings";
import { validateSessionInput } from "@/features/sessions/SessionEditor";
import { emptySessionInput } from "@/lib/sessions";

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
  useWorkspace.setState({ tabs: [{ id: "dashboard", kind: "dashboard", title: "Dashboard" }], activeTabId: "dashboard", closedTabs: [] });
  useUi.setState({ editor: null, sessionFilter: "", selectedSessionIds: [], sidebarCollapsed: false, sidebarSection: "all", paletteOpen: false });
  useSettings.setState({ values: DEFAULT_SETTINGS, loaded: false });
});

const sidebar = () => screen.getByRole("navigation", { name: "Sidebar" });

async function createSession(user: ReturnType<typeof userEvent.setup>, name: string, host: string, env = "other") {
  await user.click(within(sidebar()).getByRole("button", { name: "New session" }));
  const dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByLabelText("Name"), name);
  await user.type(within(dialog).getByLabelText("Host"), host);
  await user.type(within(dialog).getByLabelText("Username"), "admin");
  await user.selectOptions(within(dialog).getByLabelText("Environment"), env);
  await user.click(within(dialog).getByRole("button", { name: "Create session" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
}

describe("session management UI", () => {
  it("shows the welcome screen when empty", async () => {
    renderApp();
    expect(await screen.findByText("Welcome to NexTerm")).toBeInTheDocument();
  });

  it("creates a session and lists it in the sidebar", async () => {
    const user = userEvent.setup();
    renderApp();
    await createSession(user, "web-01", "10.0.0.1", "production");
    const tree = await screen.findByRole("tree", { name: "Sessions" });
    expect(within(tree).getByText("web-01")).toBeInTheDocument();
    expect(within(tree).getByText("PROD")).toBeInTheDocument();
    expect(mockState.sessions[0]).toMatchObject({ name: "web-01", host: "10.0.0.1", username: "admin", environment: "production" });
  });

  it("validates required fields before saving", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(within(sidebar()).getByRole("button", { name: "New session" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Create session" }));
    expect(within(dialog).getByText("Name is required")).toBeInTheDocument();
    expect(within(dialog).getByText("Host is required")).toBeInTheDocument();
    expect(mockState.sessions).toHaveLength(0);
  });

  it("edits an existing session", async () => {
    const user = userEvent.setup();
    renderApp();
    await createSession(user, "db", "db.lan");
    useUi.getState().openEditor({ mode: "edit", id: mockState.sessions[0].id });
    const dialog = await screen.findByRole("dialog");
    const name = within(dialog).getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "db-primary");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mockState.sessions[0].name).toBe("db-primary"));
    expect(await screen.findByText("db-primary")).toBeInTheDocument();
  });

  it("filters sessions from the sidebar search", async () => {
    const user = userEvent.setup();
    renderApp();
    await createSession(user, "web-01", "10.0.0.1", "production");
    await createSession(user, "db-01", "10.0.0.2", "staging");
    const tree = await screen.findByRole("tree", { name: "Sessions" });
    await user.type(screen.getByLabelText("Filter sessions"), "env:stag");
    await waitFor(() => expect(within(tree).queryByText("web-01")).not.toBeInTheDocument());
    expect(within(tree).getByText("db-01")).toBeInTheDocument();
    await user.click(screen.getByLabelText("Clear filter"));
    await waitFor(() => expect(within(tree).getByText("web-01")).toBeInTheDocument());
  });

  it("navigates to views from the sidebar and opens tabs once", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(within(sidebar()).getByRole("button", { name: "Settings" }));
    await user.click(within(sidebar()).getByRole("button", { name: "Settings" }));
    expect(useWorkspace.getState().tabs.filter((t) => t.kind === "settings")).toHaveLength(1);
    expect(await screen.findByRole("tab", { name: /Settings/ })).toHaveAttribute("aria-selected", "true");
    await user.click(within(sidebar()).getByRole("button", { name: "History" }));
    expect(await screen.findByRole("heading", { name: "History" })).toBeInTheDocument();
  });
});

describe("settings persistence", () => {
  it("writes changes to the backend and reloads them", async () => {
    await useSettings.getState().load();
    await useSettings.getState().update({ "terminal.fontSize": 17, "appearance.theme": "light" });
    expect(mockState.settings["terminal.fontSize"]).toBe(17);
    useSettings.setState({ values: DEFAULT_SETTINGS });
    await useSettings.getState().load();
    expect(useSettings.getState().values["terminal.fontSize"]).toBe(17);
    expect(useSettings.getState().values["appearance.theme"]).toBe("light");
  });

  it("ignores unknown or mistyped stored values", async () => {
    mockState.settings = { "terminal.fontSize": "huge", "unknown.key": 1 };
    await useSettings.getState().load();
    expect(useSettings.getState().values["terminal.fontSize"]).toBe(DEFAULT_SETTINGS["terminal.fontSize"]);
    expect("unknown.key" in useSettings.getState().values).toBe(false);
  });
});

describe("validateSessionInput", () => {
  it("requires a key file for key auth", () => {
    const e = validateSessionInput(emptySessionInput({ name: "x", host: "h", authMethod: "key" }));
    expect(e.privateKeyPath).toBeDefined();
  });
  it("local sessions need no host", () => {
    expect(validateSessionInput(emptySessionInput({ name: "x", protocol: "local" }))).toEqual({});
  });
  it("rejects shell metacharacters in hosts", () => {
    expect(validateSessionInput(emptySessionInput({ name: "x", host: "a;b" })).host).toBeDefined();
  });
});
