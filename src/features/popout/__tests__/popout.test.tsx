import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { mockState, resetMockBackend } from "@/lib/mock-backend";
import { useWorkspace } from "@/stores/workspace";
import { popoutSession } from "@/features/sessions/connect";
import { PopoutApp } from "@/features/popout/PopoutApp";
import { api } from "@/lib/ipc";
import { emptySessionInput } from "@/lib/sessions";

function seedLocalSession(id = "sess-local") {
  const now = new Date().toISOString();
  mockState.sessions = [
    {
      ...emptySessionInput({ name: "My Shell", protocol: "local" }),
      id,
      sortOrder: 0,
      lastConnectedAt: null,
      createdAt: now,
      updatedAt: now,
    },
  ] as typeof mockState.sessions;
  return id;
}

beforeEach(() => {
  resetMockBackend();
  useWorkspace.setState({
    tabs: [{ id: "dashboard", kind: "dashboard", title: "Dashboard" }],
    activeTabId: "dashboard",
    closedTabs: [],
  });
});

describe("popoutSession action", () => {
  it("calls the openSessionWindow ipc with the session id and title", () => {
    const spy = vi.spyOn(api, "openSessionWindow").mockResolvedValue("popout-x");
    popoutSession("sess-1", "web-01");
    expect(spy).toHaveBeenCalledWith("sess-1", "web-01");
    spy.mockRestore();
  });
});

describe("PopoutApp", () => {
  function renderPopout(sessionId: string) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <PopoutApp sessionId={sessionId} />
      </QueryClientProvider>,
    );
  }

  it("opens the referenced session as the window's sole content", async () => {
    const id = seedLocalSession();
    renderPopout(id);
    await waitFor(() => {
      const tabs = useWorkspace.getState().tabs;
      expect(tabs).toHaveLength(1);
      expect(tabs[0].kind).toBe("terminal");
      expect(tabs[0].sessionId).toBe(id);
    });
    // The window title reflects the session name, and no tab-bar chrome is shown.
    await waitFor(() => expect(document.title).toContain("My Shell"));
    expect(screen.queryByRole("tablist", { name: "Open tabs" })).not.toBeInTheDocument();
  });

  it("shows an empty state when the session id is unknown", async () => {
    renderPopout("does-not-exist");
    expect(await screen.findByText("Session not found")).toBeInTheDocument();
    expect(useWorkspace.getState().tabs).toHaveLength(0);
  });
});
