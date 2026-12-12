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
import { CWD_SETUP_SNIPPET, parseOsc7, useTerminalCwd } from "@/features/terminal/cwd";
import { useSettings } from "@/stores/settings";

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
    useTerminalCwd.setState({ byTerminal: {} });
    useSettings.setState((st) => ({ values: { ...st.values, "terminal.filesFollowCwd": true } }));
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

  it("follows the terminal's folder when the shell reports it (OSC 7)", async () => {
    useTerminalCwd.setState({ byTerminal: {} });
    const { api } = await import("@/lib/ipc");
    const write = vi.spyOn(api, "terminalWrite").mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <TooltipProvider>
        <SftpSidePanel terminalId="term-1" title="web-01" />
      </TooltipProvider>,
    );
    const panel = screen.getByRole("complementary", { name: "SSH file explorer" });
    const remote = await within(panel).findByRole("region", { name: /Remote · web-01/ });
    expect(await within(remote).findByText("app")).toBeInTheDocument();

    // No report yet: NexTerm offers to type the setup line, visibly, in this terminal.
    await user.click(within(panel).getByRole("button", { name: "Set up" }));
    expect(write).toHaveBeenCalledWith("term-1", CWD_SETUP_SNIPPET);
    write.mockRestore();

    act(() => useTerminalCwd.getState().report("term-1", "/home/deploy/app"));
    expect(await within(remote).findByText("deploy.sh")).toBeInTheDocument();

    // Another terminal's cd does not move this explorer; turning following off stops it.
    act(() => useTerminalCwd.getState().report("term-2", "/etc"));
    await user.click(within(panel).getByRole("button", { name: "Follow terminal folder" }));
    expect(useSettings.getState().values["terminal.filesFollowCwd"]).toBe(false);
    act(() => useTerminalCwd.getState().report("term-1", "/etc"));
    await new Promise((r) => setTimeout(r, 30));
    expect(within(remote).getByText("deploy.sh")).toBeInTheDocument();
  });

  it("drags files out to the OS on Windows (staged copies), never folders", async () => {
    useTerminalCwd.setState({ byTerminal: {} });
    const { api } = await import("@/lib/ipc");
    const info = await api.appInfo();
    useSettings.setState((st) => ({ values: { ...st.values, "terminal.filesFollowCwd": true } }));
    const spies: { mockRestore(): void }[] = [
      vi.spyOn(api, "appInfo").mockResolvedValue({ ...info, os: "windows" }),
      vi.spyOn(api, "dragOutStart").mockResolvedValue(true),
    ];
    const stage = vi.spyOn(api, "dragOutStage");
    spies.push(stage);
    const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
    const { Toaster } = await import("sonner");
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <Toaster />
          <SftpSidePanel terminalId="term-1" title="web-01" />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    const panel = screen.getByRole("complementary", { name: "SSH file explorer" });
    const remote = await within(panel).findByRole("region", { name: /Remote · web-01/ });
    await within(remote).findByText("app");
    await waitFor(() => expect(api.appInfo).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));

    fireEvent.dragStart(within(remote).getByText("app"), { dataTransfer: { setData: () => {}, effectAllowed: "" } });
    expect(await screen.findByText(/Folders cannot be dragged out/)).toBeInTheDocument();
    expect(stage).not.toHaveBeenCalled();

    act(() => useTerminalCwd.getState().report("term-1", "/home/deploy/app"));
    const file = await within(remote).findByText("deploy.sh");
    fireEvent.dragStart(file, { dataTransfer: { setData: () => {}, effectAllowed: "" } });
    await waitFor(() => expect(stage).toHaveBeenCalledWith("sftp-term-term-1", ["/home/deploy/app/deploy.sh"]));
    expect(await screen.findByText("deploy.sh copied")).toBeInTheDocument();
    spies.forEach((x) => x.mockRestore());
  });

  it("parses OSC 7 reports", () => {
    expect(parseOsc7("file://web-01/var/www/my%20site")).toBe("/var/www/my site");
    expect(parseOsc7("file:///tmp")).toBe("/tmp");
    expect(parseOsc7("file://host/100%")).toBe("/100%");
    expect(parseOsc7("http://x/y")).toBeNull();
    expect(parseOsc7("file://host")).toBeNull();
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
