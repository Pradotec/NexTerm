import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { resetMockBackend } from "@/lib/mock-backend";
import { useTerminals } from "@/stores/terminals";
import { useWorkspace, type TerminalSpec } from "@/stores/workspace";

// xterm needs a real canvas, so the pane session is mocked. This test covers the
// "All panes" toggle and the cross-pane search dispatch in TerminalView only.
const PANE = "pane-1";
let searchRequest: (() => void) | undefined;

const makeSession = (paneId: string) => ({
  paneId,
  setHandlers: vi.fn((h: { onSearchRequest?: () => void }) => {
    searchRequest = h.onSearchRequest;
  }),
  attach: vi.fn(),
  refit: vi.fn(),
  connect: vi.fn(),
  copySelection: vi.fn(),
  paste: vi.fn(),
  cancelPrompt: vi.fn(),
  submitSecret: vi.fn(),
  trustHostKeyAndConnect: vi.fn(),
  search: {
    findNext: vi.fn((_term: string, _opts?: object) => true),
    findPrevious: vi.fn((_term: string, _opts?: object) => true),
    clearDecorations: vi.fn(),
  },
  term: {
    focus: vi.fn(),
    selectAll: vi.fn(),
    clear: vi.fn(),
    clearSelection: vi.fn(),
    getSelectionPosition: () => undefined,
  },
});

let fakeSession = makeSession(PANE);

vi.mock("@/features/terminal/session", () => ({
  getPaneSession: () => fakeSession,
  tabPaneSessions: () => [fakeSession],
}));

import { TerminalView } from "@/features/terminal/TerminalView";

const spec: TerminalSpec = { kind: "local" };

function renderView() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <TerminalView tabId="tab-1" paneId={PANE} spec={spec} visible focused />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  resetMockBackend();
  searchRequest = undefined;
  fakeSession = makeSession(PANE);
  useTerminals.setState({ panes: {} });
  useWorkspace.setState({
    tabs: [
      { id: "tab-1", kind: "terminal", title: "Local", root: { type: "leaf", id: PANE, spec }, activePaneId: PANE },
    ],
    activeTabId: "tab-1",
    closedTabs: [],
  });
});

async function openSearch() {
  renderView();
  await act(async () => searchRequest?.());
  return screen.getByLabelText("Find in terminal");
}

describe("cross-pane search toggle", () => {
  it("defaults to single-pane: next uses findNext without decorations", async () => {
    const user = userEvent.setup();
    const input = await openSearch();
    await user.type(input, "needle");
    await user.click(screen.getByRole("button", { name: "Next match" }));

    // Single-pane path passes no decoration options.
    const last = fakeSession.search.findNext.mock.calls.at(-1);
    expect(last?.[0]).toBe("needle");
    expect(last?.[1]).toBeUndefined();
    expect(screen.queryByTestId("search-pane-indicator")).toBeNull();
  });

  it("toggling 'All panes' switches the button's pressed state", async () => {
    const user = userEvent.setup();
    await openSearch();
    const toggle = screen.getByRole("button", { name: "All panes" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
  });

  it("all-panes mode: next searches with decorations and shows the pane indicator", async () => {
    const user = userEvent.setup();
    const input = await openSearch();
    await user.click(screen.getByRole("button", { name: "All panes" }));
    await user.type(input, "needle");
    await user.click(screen.getByRole("button", { name: "Next match" }));

    // Cross-pane path enables decorations (object arg) to highlight matches.
    const lastCall = fakeSession.search.findNext.mock.calls.at(-1);
    expect(lastCall?.[0]).toBe("needle");
    expect(lastCall?.[1]).toMatchObject({ decorations: expect.any(Object) });
    expect(screen.getByTestId("search-pane-indicator")).toHaveTextContent("Pane 1/1");
  });
});
