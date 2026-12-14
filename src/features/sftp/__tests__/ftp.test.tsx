import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { resetMockBackend } from "@/lib/mock-backend";
import { api } from "@/lib/ipc";
import { defaultPort, PROTOCOLS } from "@/lib/sessions";
import { emptySessionInput } from "@/lib/sessions";
import { SftpView } from "@/features/sftp/SftpView";
import { PromptHost } from "@/components/ui/prompt";
import { TooltipProvider } from "@/components/ui/misc";
import { useTransfers } from "@/stores/transfers";
import { useWorkspace } from "@/stores/workspace";

describe("FTP protocol wiring", () => {
  it("is a known protocol on port 21", () => {
    expect(defaultPort("ftp")).toBe(21);
    expect(PROTOCOLS.find((p) => p.value === "ftp")?.available).toBe(true);
  });
});

describe("FTP explorer", () => {
  beforeEach(() => {
    resetMockBackend();
    useTransfers.setState({ items: {}, order: [], subscribed: false });
    useWorkspace.setState({ tabs: [], activeTabId: null, closedTabs: [] });
  });

  it("creates an FTP session and opens its file explorer", async () => {
    const user = userEvent.setup();
    // An FTP session is accepted by the backend (host required, like other network protocols).
    const session = await api.createSession(
      emptySessionInput({ name: "files-01", protocol: "ftp", host: "ftp.example.com", username: "anonymous" }),
    );
    expect(session.protocol).toBe("ftp");

    // The explorer uses the same view and command surface as SFTP.
    render(
      <TooltipProvider>
        <SftpView tab={{ id: "t1", kind: "sftp", title: "files-01", sessionId: session.id }} />
        <PromptHost />
      </TooltipProvider>,
    );

    const remote = await screen.findByRole("region", { name: /Remote · web-01/ });
    const local = screen.getByRole("region", { name: "Local" });
    expect(await within(remote).findByText("app")).toBeInTheDocument();
    expect(await within(local).findByText("projects")).toBeInTheDocument();

    // Navigate into a remote folder — the FTP connection drives the pane.
    await user.dblClick(within(remote).getByText("app"));
    expect(await within(remote).findByText("docker-compose.yml")).toBeInTheDocument();
  });
});
