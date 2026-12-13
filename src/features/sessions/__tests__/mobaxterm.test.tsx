import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MobaXtermImportDialog } from "@/features/sessions/MobaXtermImport";
import { resetMockBackend } from "@/lib/mock-backend";

function renderDialog() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MobaXtermImportDialog open onOpenChange={() => {}} />
    </QueryClientProvider>,
  );
}

beforeEach(() => resetMockBackend());

describe("MobaXterm import", () => {
  it("loads a preview and selects only supported sessions", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.type(screen.getByLabelText(/MobaXterm configuration file/), "/tmp/cfg.mobaconf");
    await user.click(screen.getByRole("button", { name: "Load" }));

    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(within(dialog).getByText("Web server")).toBeInTheDocument());

    // SSH + RDP are importable (checked); the FTP row is unsupported (disabled, unchecked).
    expect(within(dialog).getByRole("checkbox", { name: "Import Web server" })).toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: "Import Gateway" })).toBeChecked();
    const ftp = within(dialog).getByRole("checkbox", { name: "Import Legacy FTP" });
    expect(ftp).toBeDisabled();
    expect(ftp).not.toBeChecked();
    expect(within(dialog).getByText(/FTP is not supported/)).toBeInTheDocument();

    // The import button counts the two supported, non-existing sessions.
    expect(within(dialog).getByRole("button", { name: /Import 2 sessions/ })).toBeEnabled();
  });

  it("surfaces that a master password is needed when a saved password is selected", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.type(screen.getByLabelText(/MobaXterm configuration file/), "/tmp/cfg.mobaconf");
    await user.click(screen.getByRole("button", { name: "Load" }));
    await screen.findByText("Web server");
    // The master-password field prompts that it is required for the saved passwords.
    expect(screen.getByPlaceholderText(/Required for the saved passwords/)).toBeInTheDocument();
  });
});
