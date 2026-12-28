import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PuttyImportDialog } from "@/features/sessions/PuttyImport";
import { mockState, resetMockBackend } from "@/lib/mock-backend";

function renderDialog() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <PuttyImportDialog open onOpenChange={() => {}} />
    </QueryClientProvider>,
  );
}

beforeEach(() => resetMockBackend());

describe("PuTTY import", () => {
  it("loads a preview and selects only supported sessions", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.type(screen.getByLabelText(/PuTTY registry export/), "/tmp/putty.reg");
    await user.click(screen.getByRole("button", { name: "Load" }));

    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(within(dialog).getByText("Web Server")).toBeInTheDocument());

    // SSH and Telnet are importable (checked and enabled).
    expect(within(dialog).getByRole("checkbox", { name: "Import Web Server" })).toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: "Import Old Box" })).toBeChecked();
    // The raw session is unsupported: disabled and unchecked.
    const bare = within(dialog).getByRole("checkbox", { name: "Import Bare" });
    expect(bare).toBeDisabled();
    expect(bare).not.toBeChecked();

    // The import button counts the two supported sessions.
    expect(within(dialog).getByRole("button", { name: /Import 2 sessions/ })).toBeEnabled();
  });

  it("creates the selected sessions", async () => {
    const user = userEvent.setup();
    const before = mockState.sessions.length;
    renderDialog();
    await user.type(screen.getByLabelText(/PuTTY registry export/), "/tmp/putty.reg");
    await user.click(screen.getByRole("button", { name: "Load" }));
    await screen.findByText("Web Server");

    await user.click(screen.getByRole("button", { name: /Import 2 sessions/ }));
    await waitFor(() => expect(mockState.sessions.length).toBe(before + 2));
    expect(mockState.sessions.some((s) => s.name === "Web Server" && s.tags.includes("putty"))).toBe(true);
  });
});
