import { beforeEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { resetMockBackend } from "@/lib/mock-backend";
import { PromptHost } from "@/components/ui/prompt";
import {
  BackupSettings,
  FullBackupSettings,
  ViewErrorBoundary,
  restoreFrom,
  restoreFullFrom,
} from "@/features/maintenance/Maintenance";

function Boom(): React.ReactNode {
  throw new Error("kaboom");
}

function wrap(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      {ui}
      <PromptHost />
    </QueryClientProvider>,
  );
}

beforeEach(() => resetMockBackend());

describe("maintenance", () => {
  it("contains a crashing view", () => {
    const quiet = console.error;
    console.error = () => {};
    render(
      <ViewErrorBoundary name="test">
        <Boom />
      </ViewErrorBoundary>,
    );
    console.error = quiet;
    expect(screen.getByText("This view stopped working")).toBeInTheDocument();
    expect(screen.getByText("kaboom")).toBeInTheDocument();
  });

  it("lists automatic backups", async () => {
    wrap(<BackupSettings />);
    expect(await screen.findByText("auto-2026-12-10.ntbak")).toBeInTheDocument();
    expect(screen.getByText(/Passwords and passphrases are never included/)).toBeInTheDocument();
  });

  it("asks before restoring and does nothing when cancelled", async () => {
    const user = userEvent.setup();
    wrap(null);
    const p = restoreFrom("/backups/x.ntbak");
    expect(await screen.findByRole("heading", { name: "Restore this backup?" })).toBeInTheDocument();
    expect(screen.getByText(/current database is kept/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await p).toBe(false);
  });

  it("renders the full encrypted backup controls", () => {
    wrap(<FullBackupSettings />);
    expect(screen.getByRole("heading", { name: "Full encrypted backup" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Create full backup/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Restore full backup/ })).toBeInTheDocument();
    expect(screen.getByText(/encrypted with a separate backup password/)).toBeInTheDocument();
  });

  it("full restore asks for the password, inspects, confirms and calls the ipc wrappers", async () => {
    const user = userEvent.setup();
    wrap(null);
    const p = restoreFullFrom("/backups/full.nxbackup");
    // Password prompt (inspect is blocked until the password is entered).
    const field = await screen.findByLabelText("Backup password");
    await user.type(field, "correct horse");
    await user.click(screen.getByRole("button", { name: "OK" }));
    // Confirmation lists the counts from full_backup_inspect (mock) and warns.
    expect(await screen.findByRole("heading", { name: "Restore this full backup?" })).toBeInTheDocument();
    expect(screen.getByText(/replaces ALL current data/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Restore and restart" }));
    expect(await p).toBe(true);
  });

  it("full restore stops when the password prompt is cancelled", async () => {
    const user = userEvent.setup();
    wrap(null);
    const p = restoreFullFrom("/backups/full.nxbackup");
    await screen.findByLabelText("Backup password");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await p).toBe(false);
  });
});
