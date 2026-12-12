import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { mockInvoke, resetMockBackend } from "@/lib/mock-backend";
import { PromptHost } from "@/components/ui/prompt";
import { TooltipProvider } from "@/components/ui/misc";
import { SftpSidePanel } from "@/features/terminal/SftpSidePanel";
import { TerminalWorkspace } from "@/features/terminal/TerminalWorkspace";
import { useTerminals } from "@/stores/terminals";
import { useTransfers } from "@/stores/transfers";
import { useWorkspace, type Tab } from "@/stores/workspace";
import { findPanel, useDock } from "@/stores/dock";
import { LAYOUTS } from "@/lib/layouts";
import { DockArea } from "@/layouts/dock/DockArea";
import { FilesHost } from "@/layouts/dock/FilesDock";
import type { DirListing } from "@/types";

// xterm needs a real canvas; the workspace layout is what is under test here.
vi.mock("@/features/terminal/TerminalView", () => ({
  TerminalView: () => <div>terminal</div>,
}));

function osDrop(target: Element, files: File[]) {
  const dataTransfer = {
    types: ["Files"],
    files,
    items: undefined,
    getData: () => "",
    dropEffect: "none",
  };
  fireEvent.dragOver(target, { dataTransfer });
  fireEvent.drop(target, { dataTransfer });
}

const dropDir = () => mockInvoke<DirListing>("fs_list", { path: "/tmp/nexterm-drop" });

describe("SSH file explorer beside the terminal", () => {
  beforeEach(() => {
    resetMockBackend();
    localStorage.clear();
    useTransfers.setState({ items: {}, order: [], subscribed: false });
    useTerminals.setState({ panes: {} });
    useDock.getState().reset(LAYOUTS[0]);
    useDock.setState((s) => ({ docks: { ...s.docks, hidden: ["details"] } }));
  });

  it("lists the remote home over the terminal's connection and can move or hide", async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider>
        <SftpSidePanel terminalId="term-1" title="web-01" />
      </TooltipProvider>,
    );
    const panel = screen.getByRole("complementary", {
      name: "SSH file explorer",
    });
    const remote = await within(panel).findByRole("region", {
      name: /Remote · web-01/,
    });
    expect(await within(remote).findByText("app")).toBeInTheDocument();

    await user.click(
      within(panel).getByRole("button", {
        name: "Move file explorer to the other side",
      }),
    );
    expect(findPanel(useDock.getState().docks, "files")).toMatchObject({ side: "right", index: 0 });

    await user.click(within(panel).getByRole("button", { name: "Hide file explorer" }));
    expect(useDock.getState().docks.hidden).toContain("files");
  });

  it("uploads files dropped from the operating system, then removes the staged copy", async () => {
    render(
      <TooltipProvider>
        <SftpSidePanel terminalId="term-1" title="web-01" />
        <PromptHost />
      </TooltipProvider>,
    );
    const remote = await screen.findByRole("region", {
      name: /Remote · web-01/,
    });
    await within(remote).findByText("app");
    const rows = remote.querySelector(".overflow-auto")!;
    osDrop(rows, [new File(["hello from windows"], "notes.txt", { type: "text/plain" })]);

    await waitFor(() => expect(Object.keys(useTransfers.getState().items).length).toBe(1));
    const t = Object.values(useTransfers.getState().items)[0];
    expect(t.direction).toBe("upload");
    expect(t.source).toMatch(/^\/tmp\/nexterm-drop\/stage-\d+\/notes\.txt$/);
    expect(t.destination).toBe("/home/deploy/notes.txt");
    await waitFor(() => expect(Object.values(useTransfers.getState().items)[0].status).toBe("completed"), {
      timeout: 3000,
    });
    const home = await mockInvoke<DirListing>("sftp_list", {
      id: t.sftpId,
      path: "/home/deploy",
    });
    expect(home.entries.map((e) => e.name)).toContain("notes.txt");
    await waitFor(async () => expect((await dropDir()).entries).toHaveLength(0));
  });

  it("appears only next to a connected SSH terminal", async () => {
    const tab = {
      id: "t1",
      kind: "terminal",
      title: "web-01",
      activePaneId: "p1",
      root: { type: "leaf", id: "p1", spec: { kind: "ssh", sessionId: "s1" } },
    } as Tab;
    useWorkspace.setState({ tabs: [tab], activeTabId: "t1", closedTabs: [] });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <DockArea layout={LAYOUTS[0]}>
            <TerminalWorkspace tab={tab} visible />
          </DockArea>
          <FilesHost />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    expect(screen.queryByRole("complementary", { name: "SSH file explorer" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show file explorer" })).not.toBeInTheDocument();
    useTerminals.getState().setPane("p1", { status: "connected", terminalId: "term-9" });
    expect(await screen.findByRole("complementary", { name: "SSH file explorer" })).toBeInTheDocument();

    act(() => useDock.getState().hide("files"));
    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "SSH file explorer" })).not.toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Show file explorer" }));
    expect(await screen.findByRole("complementary", { name: "SSH file explorer" })).toBeInTheDocument();
  });
});
