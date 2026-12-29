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
  useWorkspace.setState({ tabs: [{ id: "dashboard", kind: "dashboard", title: "Dashboard" }], activeTabId: "dashboard", closedTabs: [] });
  useUi.setState({ editor: null, sessionFilter: "", selectedSessionIds: [], sidebarCollapsed: false, sidebarSection: "all", paletteOpen: false });
  useSettings.setState({ values: DEFAULT_SETTINGS, loaded: false });
  useDock.getState().reset(LAYOUTS[0]);
  useDock.setState((s) => ({ docks: { ...s.docks, hidden: ["details"] } }));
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

  it("adds and removes a ProxyJump hop and toggles compression", async () => {
    const user = userEvent.setup();
    renderApp();
    await createSession(user, "bastion", "b.lan");
    await createSession(user, "app", "app.lan");
    const app = mockState.sessions.find((s) => s.name === "app")!;
    const bastion = mockState.sessions.find((s) => s.name === "bastion")!;

    useUi.getState().openEditor({ mode: "edit", id: app.id });
    let dialog = await screen.findByRole("dialog");
    // Adding a hop defaults it to the first saved SSH session (bastion).
    await user.click(within(dialog).getByRole("button", { name: "Add a jump host" }));
    await user.click(within(dialog).getByRole("switch", { name: "Compression" }));
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    let saved = mockState.sessions.find((s) => s.id === app.id)!;
    expect(saved.options.jumpChain?.map((h) => h.sessionId)).toEqual([bastion.id]);
    expect(saved.options.compression).toBe(true);

    // Reopening shows the hop; removing it clears the chain.
    useUi.getState().openEditor({ mode: "edit", id: app.id });
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Remove this hop" }));
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    saved = mockState.sessions.find((s) => s.id === app.id)!;
    expect(saved.options.jumpChain ?? null).toBeNull();
  });

  it("saves a per-session note and finds the session by its note text", async () => {
    const user = userEvent.setup();
    renderApp();
    await createSession(user, "edge", "edge.lan");
    useUi.getState().openEditor({ mode: "edit", id: mockState.sessions[0].id });
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Notes"), "runbook: systemctl restart haproxy");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mockState.sessions[0].options.notes).toBe("runbook: systemctl restart haproxy");

    const tree = await screen.findByRole("tree", { name: "Sessions" });
    await user.type(screen.getByLabelText("Filter sessions"), "haproxy");
    expect(await within(tree).findByText("edge")).toBeInTheDocument();
    await user.clear(screen.getByLabelText("Filter sessions"));
    await user.type(screen.getByLabelText("Filter sessions"), "nonexistentnote");
    await waitFor(() => expect(within(tree).queryByText("edge")).not.toBeInTheDocument());
  });

  it("round-trips the per-session mount options into SessionOptions", async () => {
    const user = userEvent.setup();
    renderApp();
    // The default new session is SSH, which shows the "Mount as drive" section.
    await createSession(user, "deploy-box", "deploy.lan");
    useUi.getState().openEditor({ mode: "edit", id: mockState.sessions[0].id });
    const dialog = await screen.findByRole("dialog");

    // Non-Windows test env shows the mount path + remote path + mount-user fields.
    await user.type(within(dialog).getByLabelText("Mount letter/path"), "/mnt/deploy");
    await user.type(within(dialog).getByLabelText("Remote path"), "/home/deploy");
    await user.type(within(dialog).getByLabelText("Mount as user"), "deploy");
    await user.click(within(dialog).getByRole("switch", { name: "Mount automatically at startup" }));
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    const saved = mockState.sessions[0];
    expect(saved.options.mountPath).toBe("/mnt/deploy");
    expect(saved.options.mountRemotePath).toBe("/home/deploy");
    expect(saved.options.mountUser).toBe("deploy");
    expect(saved.options.mountAtStartup).toBe(true);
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

  it("renders only the visible rows of a very large tree, and still finds any session", async () => {
    const user = userEvent.setup();
    const t = new Date().toISOString();
    mockState.sessions = Array.from({ length: 1000 }, (_, i) => ({
      ...emptySessionInput({ name: `srv-${String(i).padStart(4, "0")}`, host: `10.1.${i >> 8}.${i & 255}` }),
      id: `s${i}`,
      sortOrder: i,
      lastConnectedAt: null,
      createdAt: t,
      updatedAt: t,
    })) as typeof mockState.sessions;
    renderApp();
    const tree = await screen.findByRole("tree", { name: "Sessions" });
    await within(tree).findByText("srv-0000");
    const shown = within(tree).getAllByRole("treeitem").length;
    expect(shown).toBeGreaterThan(10);
    expect(shown).toBeLessThan(200);
    expect(within(tree).queryByText("srv-0999")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Filter sessions"), "srv-0999");
    expect(await within(tree).findByText("srv-0999")).toBeInTheDocument();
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

describe("OpenSSH config import", () => {
  it("previews the hosts, skips existing ones and imports the selection", async () => {
    const user = userEvent.setup();
    renderApp();
    await createSession(user, "bastion", "bastion.example.com");
    await user.click(within(sidebar()).getByRole("button", { name: "Sort and import/export" }));
    await user.click(await screen.findByRole("menuitem", { name: "Import from ~/.ssh/config…" }));
    const dialog = await screen.findByRole("dialog", { name: "Import from OpenSSH config" });
    expect(await within(dialog).findByText("app-01")).toBeInTheDocument();
    // Already present: disabled and unchecked.
    expect(within(dialog).getByRole("checkbox", { name: "Import bastion" })).toBeDisabled();
    expect(within(dialog).getByText("Already in NexTerm")).toBeInTheDocument();
    // Unsupported settings are reported, not silently dropped.
    expect(within(dialog).getByText(/Not imported: ProxyCommand, LocalForward/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("checkbox", { name: "Import legacy-nas" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Import gw-chain" }));
    await user.click(within(dialog).getByRole("button", { name: "Import 2 hosts" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const names = mockState.sessions.map((s) => s.name);
    expect(names).toEqual(expect.arrayContaining(["bastion", "app-01", "app-02"]));
    expect(names).not.toContain("legacy-nas");
    expect(names).not.toContain("gw-chain");
    expect(mockState.sessions.find((s) => s.name === "app-01")?.tags).toEqual(["ssh-config"]);
    // A single-hop ProxyJump is linked as the legacy single bastion.
    const bastion = mockState.sessions.find((s) => s.name === "bastion")!;
    expect(mockState.sessions.find((s) => s.name === "app-01")?.options.jumpHost?.sessionId).toBe(bastion.id);
  });

  it("imports a multi-hop ProxyJump chain (a,b) as an ordered jumpChain", async () => {
    const user = userEvent.setup();
    renderApp();
    await createSession(user, "bastion", "bastion.example.com");
    await user.click(within(sidebar()).getByRole("button", { name: "Sort and import/export" }));
    await user.click(await screen.findByRole("menuitem", { name: "Import from ~/.ssh/config…" }));
    const dialog = await screen.findByRole("dialog", { name: "Import from OpenSSH config" });
    // Import only app-01 and gw-chain (gw-chain jumps through bastion,app-01).
    await user.click(within(dialog).getByRole("checkbox", { name: "Import app-02" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Import legacy-nas" }));
    await user.click(within(dialog).getByRole("button", { name: "Import 2 hosts" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const bastion = mockState.sessions.find((s) => s.name === "bastion")!;
    const app01 = mockState.sessions.find((s) => s.name === "app-01")!;
    const gw = mockState.sessions.find((s) => s.name === "gw-chain")!;
    expect(gw.options.jumpChain?.map((h) => h.sessionId)).toEqual([bastion.id, app01.id]);
  });
});

describe("Bulk editing", () => {
  it("changes environment and tags of the selected sessions only", async () => {
    const user = userEvent.setup();
    renderApp();
    await createSession(user, "web-a", "10.0.0.1");
    await createSession(user, "web-b", "10.0.0.2");
    await createSession(user, "db-c", "10.0.0.3");
    const tree = within(sidebar()).getByRole("tree", { name: "Sessions" });
    await user.click(within(tree).getByText("web-a"));
    await user.keyboard("{Control>}");
    await user.click(within(tree).getByText("web-b"));
    await user.keyboard("{/Control}");
    await user.pointer({ keys: "[MouseRight]", target: within(tree).getByText("web-b") });
    await user.click(await screen.findByRole("menuitem", { name: "Edit 2 sessions…" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit 2 sessions" });
    expect(within(dialog).getByRole("button", { name: "Apply to 2 sessions" })).toBeDisabled();
    await user.selectOptions(within(dialog).getByLabelText("Environment"), "staging");
    await user.type(within(dialog).getByLabelText("Add tags"), "web, eu-west");
    await user.click(within(dialog).getByRole("button", { name: "Apply to 2 sessions" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const byName = (n: string) => mockState.sessions.find((s) => s.name === n)!;
    expect(byName("web-a").environment).toBe("staging");
    expect(byName("web-b").tags).toEqual(["eu-west", "web"]);
    expect(byName("db-c").environment).toBe("other");
    expect(byName("db-c").tags).toEqual([]);
  });
});

describe("Custom keyboard shortcuts", () => {
  it("records, rejects conflicts, persists and resets a binding", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(within(sidebar()).getByRole("button", { name: "Settings" }));
    await user.click(await screen.findByRole("button", { name: "Keyboard shortcuts" }));

    await user.click(screen.getByRole("button", { name: "Change shortcut for New terminal" }));
    expect(screen.getByText("Press keys…")).toBeInTheDocument();
    await user.keyboard("{Control>}k{/Control}");
    expect(await screen.findByRole("alert")).toHaveTextContent("already used by “Global search”");

    await user.keyboard("{Control>}{Alt>}j{/Alt}{/Control}");
    await waitFor(() => expect(useSettings.getState().values["keyboard.shortcuts"]).toEqual({ newTerminal: "Ctrl+Alt+J" }));
    expect(mockState.settings["keyboard.shortcuts"]).toEqual({ newTerminal: "Ctrl+Alt+J" });

    await user.click(screen.getByRole("button", { name: "Reset New terminal" }));
    await waitFor(() => expect(useSettings.getState().values["keyboard.shortcuts"]).toEqual({}));
  });
});

describe("Designs", () => {
  it("applies a design and its accent, and lets the accent be changed", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(within(sidebar()).getByRole("button", { name: "Settings" }));
    const group = await screen.findByRole("radiogroup", { name: "Design" });
    expect(within(group).getAllByRole("radio")).toHaveLength(9);
    await user.click(within(group).getByRole("radio", { name: "Design Ember" }));
    await waitFor(() => expect(document.documentElement.dataset.design).toBe("ember"));
    expect(useSettings.getState().values["appearance.accent"]).toBe("#F0A34A");
    expect(document.documentElement.style.getPropertyValue("--nx-bg")).toBe("#16110E");
    expect(within(group).getByRole("radio", { name: "Design Ember" })).toHaveAttribute("aria-checked", "true");

    await user.click(screen.getByRole("button", { name: "Accent #7FC8A9" }));
    expect(useSettings.getState().values["appearance.accent"]).toBe("#7FC8A9");

    await user.click(within(group).getByRole("radio", { name: "Design Paper" }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("light"));
    expect(mockState.settings["appearance.theme"]).toBe("paper");
  });
});

describe("Layouts", () => {
  async function withLayout(layout: string) {
    mockState.settings["appearance.layout"] = layout;
    useSettings.setState({ values: { ...DEFAULT_SETTINGS, "appearance.layout": layout as never }, loaded: false });
    renderApp();
    await waitFor(() => expect(document.documentElement.dataset.layout).toBe(layout));
  }

  it("switches layout from settings", async () => {
    const user = userEvent.setup();
    renderApp();
    expect(await screen.findByRole("tablist", { name: "Open tabs" })).toBeInTheDocument();
    await user.click(within(sidebar()).getByRole("button", { name: "Settings" }));
    const group = await screen.findByRole("radiogroup", { name: "Layout" });
    expect(within(group).getAllByRole("radio")).toHaveLength(6);
    await user.click(within(group).getByRole("radio", { name: "Layout Classic" }));
    await waitFor(() => expect(document.documentElement.dataset.layout).toBe("classic"));
    expect(mockState.settings["appearance.layout"]).toBe("classic");
    expect(screen.getByRole("toolbar", { name: "Ribbon" })).toBeInTheDocument();
    expect(screen.getByRole("tablist", { name: "Sidebar panes" })).toBeInTheDocument();
  });

  it("classic side tabs swap the sessions tree for the tools list", async () => {
    const user = userEvent.setup();
    await withLayout("classic");
    expect(await screen.findByRole("tree", { name: "Sessions" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Tools" }));
    expect(screen.queryByRole("tree", { name: "Sessions" })).not.toBeInTheDocument();
    expect(within(sidebar()).getByRole("button", { name: "History" })).toBeInTheDocument();
  });

  it("vertical tabs list open tabs in the sidebar", async () => {
    await withLayout("vertical");
    const tabs = await within(sidebar()).findByRole("tablist", { name: "Open tabs" });
    expect(within(tabs).getByRole("tab", { name: /Dashboard/ })).toBeInTheDocument();
    expect(screen.getAllByRole("tablist", { name: "Open tabs" })).toHaveLength(1);
  });

  it("focus shows a rail whose sessions panel opens and closes", async () => {
    const user = userEvent.setup();
    await withLayout("focus");
    expect(screen.queryByRole("tree", { name: "Sessions" })).not.toBeInTheDocument();
    await user.click(within(sidebar()).getByRole("button", { name: "Sessions" }));
    const panel = await screen.findByRole("dialog", { name: "Sessions panel" });
    expect(within(panel).getByRole("tree", { name: "Sessions" })).toBeInTheDocument();
    await user.click(within(sidebar()).getByRole("button", { name: "Sessions" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Sessions panel" })).not.toBeInTheDocument());
  });

  it("mirrored puts the sidebar after the workspace", async () => {
    await withLayout("mirrored");
    const nav = sidebar();
    expect(nav.closest(".flex-row-reverse")).not.toBeNull();
  });
});

describe("Dockable panels", () => {
  it("moves the Sessions panel to the right and to the bottom from its menu", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("tree", { name: "Sessions" });
    await user.click(screen.getByRole("button", { name: "Sessions panel options" }));
    await user.click(await screen.findByRole("menuitem", { name: "Move to the right" }));
    expect(useDock.getState().docks.right[0].panels).toEqual(["sessions"]);
    expect(screen.getByRole("tablist", { name: "right dock" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sessions panel options" }));
    await user.click(await screen.findByRole("menuitem", { name: "Move to the bottom" }));
    expect(screen.getByRole("tablist", { name: "bottom dock" })).toBeInTheDocument();
    expect(screen.getByRole("tree", { name: "Sessions" })).toBeInTheDocument();
  });

  it("shows and hides the details panel", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("tree", { name: "Sessions" });
    expect(screen.queryByRole("complementary", { name: "Details" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Toggle details panel" }));
    expect(await screen.findByRole("complementary", { name: "Details" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Details panel options" }));
    await user.click(await screen.findByRole("menuitem", { name: "Hide" }));
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "Details" })).not.toBeInTheDocument());
  });
});

describe("Encrypted file vault", () => {
  it("asks for a master password, creates the vault, and reports wrong passwords", async () => {
    const user = userEvent.setup();
    mockState.fileVault = { password: null, unlocked: false };
    renderApp();
    const create = await screen.findByRole("dialog", { name: "Create the encrypted vault" });
    await user.type(within(create).getByLabelText("Master password"), "correct horse");
    await user.type(within(create).getByLabelText("Confirm master password"), "different!");
    await user.click(within(create).getByRole("button", { name: /Create vault/ }));
    expect(await within(create).findByText("The two passwords differ.")).toBeInTheDocument();
    await user.clear(within(create).getByLabelText("Confirm master password"));
    await user.type(within(create).getByLabelText("Confirm master password"), "correct horse");
    await user.click(within(create).getByRole("button", { name: /Create vault/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mockState.fileVault).toEqual({ password: "correct horse", unlocked: true });

    mockState.fileVault.unlocked = false;
    await user.click(within(sidebar()).getByRole("button", { name: "Credential Vault" }));
    await user.click(await screen.findByRole("button", { name: /Lock/ }));
    await user.click(await screen.findByRole("button", { name: /^Unlock$/ }));
    const unlock = await screen.findByRole("dialog", { name: "Unlock the vault" });
    await user.type(within(unlock).getByLabelText("Master password"), "wrong one");
    await user.click(within(unlock).getByRole("button", { name: /Unlock/ }));
    expect(await within(unlock).findByText("wrong master password")).toBeInTheDocument();
  });
});
