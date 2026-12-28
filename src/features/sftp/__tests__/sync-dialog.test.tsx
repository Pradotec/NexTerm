import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { resetMockBackend } from "@/lib/mock-backend";
import { SftpView } from "@/features/sftp/SftpView";
import { SyncDialog, type SyncRequest } from "@/features/sftp/SyncDialog";
import { PromptHost } from "@/components/ui/prompt";
import { TooltipProvider } from "@/components/ui/misc";
import { useTransfers } from "@/stores/transfers";
import { useWorkspace } from "@/stores/workspace";

describe("Directory sync", () => {
  beforeEach(() => {
    resetMockBackend();
    useTransfers.setState({ items: {}, order: [], subscribed: false });
    useWorkspace.setState({ tabs: [], activeTabId: null, closedTabs: [] });
  });

  it("loads and shows a plan, then runs it on confirm", async () => {
    const user = userEvent.setup();
    const request: SyncRequest = {
      direction: "upload",
      localDir: "/home/user/Documents",
      remoteDir: "/home/deploy/app/releases/2.4.0",
    };
    const onClose = vi.fn();
    render(
      <TooltipProvider>
        <SyncDialog sftpId="sftp-s1" request={request} onClose={onClose} />
      </TooltipProvider>,
    );
    const dialog = await screen.findByRole("dialog", { name: "Synchronize folders" });
    // The planner compares the two folders and surfaces the counts.
    expect(await within(dialog).findByText("To copy")).toBeInTheDocument();
    expect(within(dialog).getByText("Extraneous")).toBeInTheDocument();

    // Confirm runs the sync and closes the dialog.
    const run = within(dialog).getByRole("button", { name: "Synchronize" });
    await waitFor(() => expect(run).toBeEnabled());
    await user.click(run);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("keeps the delete-extraneous option off by default", async () => {
    const request: SyncRequest = {
      direction: "upload",
      localDir: "/home/user/Documents",
      remoteDir: "/home/deploy/app/releases/2.4.0",
    };
    render(
      <TooltipProvider>
        <SyncDialog sftpId="sftp-s1" request={request} onClose={() => {}} />
      </TooltipProvider>,
    );
    const dialog = await screen.findByRole("dialog", { name: "Synchronize folders" });
    const checkbox = await within(dialog).findByRole("checkbox", { name: /Delete extraneous files/ });
    expect(checkbox).not.toBeChecked();
  });

  it("exposes one-way sync buttons in the dual-pane explorer", async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider>
        <SftpView tab={{ id: "t1", kind: "sftp", title: "web-01", sessionId: "s1" }} />
        <PromptHost />
      </TooltipProvider>,
    );
    await screen.findByRole("region", { name: /Remote · web-01/ });
    await user.click(await screen.findByRole("button", { name: /Sync →/ }));
    expect(await screen.findByRole("dialog", { name: "Synchronize folders" })).toBeInTheDocument();
  });
});
