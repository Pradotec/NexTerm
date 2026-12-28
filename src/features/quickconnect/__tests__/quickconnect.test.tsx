import { beforeEach, describe, expect, it } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { QuickConnectHost, QUICK_FOLDER, QUICK_TAG, openQuickConnect } from "../QuickConnect";
import { mockState, resetMockBackend } from "@/lib/mock-backend";
import { useWorkspace } from "@/stores/workspace";
import { DEFAULT_SETTINGS, useSettings } from "@/stores/settings";

function renderHost() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <QuickConnectHost />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  resetMockBackend();
  useWorkspace.setState({ tabs: [], activeTabId: null, closedTabs: [] });
  useSettings.setState({ values: DEFAULT_SETTINGS, loaded: true });
});

describe("Quick connect omnibar", () => {
  it("parses an ad-hoc entry, creates a tagged session in the Quick connections folder, and opens a terminal", async () => {
    const user = userEvent.setup();
    renderHost();
    act(() => openQuickConnect());

    const field = await screen.findByRole("textbox", { name: "Quick connect" });
    await user.type(field, "root@10.0.0.9:2222");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    await waitFor(() => expect(mockState.sessions).toHaveLength(1));
    const session = mockState.sessions[0];
    expect(session).toMatchObject({
      name: "root@10.0.0.9",
      protocol: "ssh",
      host: "10.0.0.9",
      port: 2222,
      username: "root",
      authMethod: "password",
      tags: [QUICK_TAG],
    });

    // The session lives in an auto-created "Quick connections" folder.
    const folder = mockState.folders.find((f) => f.name === QUICK_FOLDER);
    expect(folder).toBeDefined();
    expect(session.folderId).toBe(folder!.id);

    // A real terminal tab was opened for the quick connection.
    await waitFor(() => {
      const tab = useWorkspace.getState().tabs.find((t) => t.kind === "terminal");
      expect(tab).toBeDefined();
      expect(tab!.title).toBe("root@10.0.0.9");
    });

    // The modal closes after connecting.
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Quick connect" })).not.toBeInTheDocument());
  });

  it("reuses the existing Quick connections folder instead of creating a second one", async () => {
    const user = userEvent.setup();
    renderHost();

    act(() => openQuickConnect());
    await user.type(await screen.findByRole("textbox", { name: "Quick connect" }), "a@h1");
    await user.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(mockState.sessions).toHaveLength(1));

    act(() => openQuickConnect());
    await user.type(await screen.findByRole("textbox", { name: "Quick connect" }), "b@h2");
    await user.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(mockState.sessions).toHaveLength(2));

    expect(mockState.folders.filter((f) => f.name === QUICK_FOLDER)).toHaveLength(1);
  });

  it("keeps the Connect button disabled and shows an error for an invalid entry", async () => {
    const user = userEvent.setup();
    renderHost();
    act(() => openQuickConnect());

    await user.type(await screen.findByRole("textbox", { name: "Quick connect" }), "nouser");
    expect(screen.getByText("Enter a username, e.g. user@host.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect" })).toBeDisabled();
    expect(mockState.sessions).toHaveLength(0);
  });
});
