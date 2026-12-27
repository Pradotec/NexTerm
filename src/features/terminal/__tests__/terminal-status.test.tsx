import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { resetMockBackend } from "@/lib/mock-backend";
import { useTerminals } from "@/stores/terminals";
import type { TerminalSpec } from "@/stores/workspace";

// xterm needs a real canvas, so the pane session (which owns the xterm instance)
// is mocked: this test covers the connection-status UI in TerminalView only.
const connect = vi.fn();
const fakeSession = {
  setHandlers: vi.fn(),
  attach: vi.fn(),
  refit: vi.fn(),
  connect,
  copySelection: vi.fn(),
  paste: vi.fn(),
  cancelPrompt: vi.fn(),
  submitSecret: vi.fn(),
  trustHostKeyAndConnect: vi.fn(),
  search: { findNext: vi.fn(), findPrevious: vi.fn(), clearDecorations: vi.fn() },
  term: { focus: vi.fn(), selectAll: vi.fn(), clear: vi.fn() },
};
vi.mock("@/features/terminal/session", () => ({
  getPaneSession: () => fakeSession,
}));

import { TerminalView } from "@/features/terminal/TerminalView";

const PANE = "pane-1";
const spec: TerminalSpec = { kind: "local" };

function renderView() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <TerminalView tabId="tab-1" paneId={PANE} spec={spec} visible focused={false} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  resetMockBackend();
  connect.mockClear();
  useTerminals.setState({ panes: {} });
});

describe("terminal connection status UI", () => {
  it("shows a red error banner with a Reconnect button that calls connect()", async () => {
    const user = userEvent.setup();
    useTerminals.getState().setPane(PANE, { status: "error", message: "Connection refused" });
    renderView();

    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent("Connection refused");
    const pill = screen.getByRole("status", { name: "Connection status" });
    expect(pill).toHaveTextContent("Connection failed");

    await user.click(screen.getByRole("button", { name: "Reconnect" }));
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("shows an amber connecting pill and no error banner while connecting", () => {
    useTerminals.getState().setPane(PANE, { status: "connecting" });
    renderView();
    expect(screen.getByRole("status", { name: "Connection status" })).toHaveTextContent("Connecting…");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
