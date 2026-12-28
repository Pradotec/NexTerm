import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { resetMockBackend } from "@/lib/mock-backend";
import { toolState } from "@/lib/mock-tools";
import { PromptHost } from "@/components/ui/prompt";
import { TooltipProvider } from "@/components/ui/misc";
import { api } from "@/lib/ipc";
import { AuditView } from "@/features/audit/AuditView";

function wrap(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        {ui}
        <PromptHost />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  resetMockBackend();
});

describe("AuditView", () => {
  it("renders the seeded audit entries", async () => {
    wrap(<AuditView />);
    await waitFor(() => expect(screen.getAllByTestId("audit-row").length).toBe(toolState.activity.length));
    expect(screen.getByText("Tunnel 'Postgres prod' started")).toBeInTheDocument();
    expect(screen.getByText("Uploaded release.tar.gz")).toBeInTheDocument();
  });

  it("filters by category when a chip is toggled", async () => {
    const user = userEvent.setup();
    wrap(<AuditView />);
    await waitFor(() => expect(screen.getAllByTestId("audit-row").length).toBeGreaterThan(1));

    await user.click(screen.getByRole("button", { name: "Transfer", pressed: false }));
    await waitFor(() => {
      const rows = screen.getAllByTestId("audit-row");
      expect(rows).toHaveLength(2); // two seeded transfer rows
    });
    expect(screen.getByText("Uploaded release.tar.gz")).toBeInTheDocument();
    expect(screen.queryByText("Tunnel 'Postgres prod' started")).not.toBeInTheDocument();
  });

  it("filters by free-text search", async () => {
    const user = userEvent.setup();
    wrap(<AuditView />);
    await waitFor(() => expect(screen.getAllByTestId("audit-row").length).toBeGreaterThan(1));

    await user.type(screen.getByLabelText("Search the audit log"), "release");
    await waitFor(() => expect(screen.getAllByTestId("audit-row")).toHaveLength(1));
    expect(screen.getByText("Uploaded release.tar.gz")).toBeInTheDocument();
  });

  it("exports via the export_activity command for each format", async () => {
    const user = userEvent.setup();
    const spy = vi.spyOn(api, "exportActivity");
    wrap(<AuditView />);
    await waitFor(() => expect(screen.getAllByTestId("audit-row").length).toBeGreaterThan(0));

    await user.click(screen.getByRole("button", { name: "Export CSV" }));
    await waitFor(() => expect(spy).toHaveBeenCalledWith(expect.anything(), "csv", null));

    await user.click(screen.getByRole("button", { name: "Export JSON" }));
    await waitFor(() => expect(spy).toHaveBeenCalledWith(expect.anything(), "json", null));
    spy.mockRestore();
  });

  it("shows an empty state when filters match nothing", async () => {
    const user = userEvent.setup();
    wrap(<AuditView />);
    await waitFor(() => expect(screen.getAllByTestId("audit-row").length).toBeGreaterThan(0));

    await user.type(screen.getByLabelText("Search the audit log"), "no-such-event-xyz");
    await waitFor(() => expect(screen.getByText("Nothing matches the current filters.")).toBeInTheDocument());
    expect(screen.queryByTestId("audit-row")).not.toBeInTheDocument();
  });
});
