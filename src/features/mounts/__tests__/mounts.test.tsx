import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "@/lib/ipc";
import { mockState, resetMockBackend } from "@/lib/mock-backend";
import { toolState } from "@/lib/mock-tools";
import { emptySessionInput } from "@/lib/sessions";
import { PromptHost } from "@/components/ui/prompt";
import { TooltipProvider } from "@/components/ui/misc";
import { MountsView } from "@/features/mounts/MountsView";
import { mountOptionsFromSettings, mountSessionAsDrive } from "@/features/mounts/mount";
import { useMountStatus } from "@/stores/mounts";
import { useSettings, DEFAULT_SETTINGS } from "@/stores/settings";
import { useWorkspace } from "@/stores/workspace";
import type { Session } from "@/types";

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

const session = (id: string, name: string, p: Partial<Session> = {}): Session =>
  ({
    ...emptySessionInput({ host: `${name}.lan`, username: "ops", authMethod: "agent" }),
    id,
    name,
    sortOrder: 0,
    lastConnectedAt: null,
    createdAt: "",
    updatedAt: "",
    ...p,
  }) as Session;

beforeEach(() => {
  resetMockBackend();
  mockState.sessions = [
    session("s1", "sftp-box", { protocol: "sftp" }),
    session("s2", "aws", { protocol: "s3", username: "AKIA" }),
  ];
  useMountStatus.setState({ statuses: {}, subscribed: false });
  useSettings.setState({ values: { ...DEFAULT_SETTINGS }, loaded: true });
  useWorkspace.setState({
    tabs: [{ id: "dashboard", kind: "dashboard", title: "Dashboard" }],
    activeTabId: "dashboard",
    closedTabs: [],
  });
});

describe("mountOptionsFromSettings", () => {
  it("maps the VFS settings to the backend override shape", () => {
    useSettings.setState({
      values: {
        ...DEFAULT_SETTINGS,
        "mount.cacheMode": "writes",
        "mount.cacheMaxSize": "20G",
        "mount.readAhead": "256M",
      },
      loaded: true,
    });
    expect(mountOptionsFromSettings()).toEqual({ cacheMode: "writes", cacheMaxSize: "20G", readAhead: "256M" });
  });
});

describe("MountsView", () => {
  it("shows the empty state when nothing is mounted", async () => {
    wrap(<MountsView />);
    expect(await screen.findByText("No drives mounted")).toBeInTheDocument();
  });

  it("mounts a session and lists it as mounted", async () => {
    await mountSessionAsDrive(mockState.sessions[0]);
    // Opened the Mounts view.
    expect(useWorkspace.getState().tabs.some((t) => t.kind === "mounts")).toBe(true);
    wrap(<MountsView />);
    await waitFor(() => expect(screen.getByTestId("mount-row")).toBeInTheDocument());
    // Scope to the active-mounts row: the session name now also appears in the
    // per-session management table below it.
    expect(within(screen.getByTestId("mount-row")).getByText("sftp-box")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Mounted")).toBeInTheDocument());
    // The mount is tracked in the mock backend.
    expect(Object.values(toolState.mounts)).toHaveLength(1);
  });

  it("applies a cache preset to the underlying settings", async () => {
    wrap(<MountsView />);
    // Default settings match the "Low latency" preset.
    const throughput = await screen.findByRole("radio", { name: "Throughput" });
    expect(throughput).toHaveAttribute("aria-checked", "false");
    await userEvent.click(throughput);
    await waitFor(() => {
      const v = useSettings.getState().values;
      expect(v["mount.cacheMode"]).toBe("full");
      expect(v["mount.readAhead"]).toBe("512M");
      expect(v["mount.cacheMaxSize"]).toBe("20G");
    });
    expect(screen.getByRole("radio", { name: "Throughput" })).toHaveAttribute("aria-checked", "true");
  });

  it("expands and copies a failed mount's error", async () => {
    const longError = "rclone mount failed: " + "connection reset by peer; ".repeat(10);
    useMountStatus.setState({
      statuses: {
        m1: {
          id: "m1",
          sessionId: "s1",
          sessionName: "sftp-box",
          state: "error",
          target: "Z:",
          pid: null,
          startedAt: null,
          error: longError,
        },
      },
      subscribed: true,
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    wrap(<MountsView />);
    const details = await screen.findByRole("button", { name: "Details" });
    await userEvent.click(details);
    expect(await screen.findByRole("button", { name: "Hide" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Copy error" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(longError));
  });

  it("retries and dismisses a failed mount", async () => {
    useMountStatus.setState({
      statuses: {
        m1: {
          id: "m1",
          sessionId: "s1",
          sessionName: "sftp-box",
          state: "error",
          target: "Z:",
          pid: null,
          startedAt: null,
          error: "rclone mount failed: connection reset",
        },
      },
      subscribed: true,
    });
    const remount = vi.spyOn(api, "remount").mockResolvedValue(undefined as never);
    const unmount = vi.spyOn(api, "unmount").mockResolvedValue(undefined);

    wrap(<MountsView />);

    // A failed row offers Retry...
    const retry = await screen.findByRole("button", { name: "Retry" });
    await userEvent.click(retry);
    expect(remount).toHaveBeenCalledWith("m1");

    // ...and a working Stop/Dismiss that clears it (no detach prompt on error).
    await userEvent.click(screen.getByLabelText(/Dismiss sftp-box/));
    expect(unmount).toHaveBeenCalledWith("m1");

    remount.mockRestore();
    unmount.mockRestore();
  });

  it("opens the Mount dialog and mounts with a per-mount remote-path override", async () => {
    const spy = vi.spyOn(api, "mountSession");
    wrap(<MountsView />);

    // Open the "Mount options" dialog from the header action.
    await userEvent.click(await screen.findByRole("button", { name: "Mount a session" }));

    // The SFTP session is selected first, so the remote-path field is shown.
    const remote = await screen.findByLabelText("Remote path");
    await userEvent.clear(remote);
    await userEvent.type(remote, "/var/www");

    // Confirm: the mount ipc is called with the one-off override.
    await userEvent.click(screen.getByRole("button", { name: "Mount" }));
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(
        "s1",
        null,
        expect.anything(),
        expect.objectContaining({ remotePath: "/var/www" }),
      ),
    );
    spy.mockRestore();
  });

  it("persists a per-session remote-path edit from the management section", async () => {
    wrap(<MountsView />);
    // The SFTP session exposes a remote-path field (S3 does not).
    const input = await screen.findByLabelText("Remote path · sftp-box");
    await userEvent.clear(input);
    await userEvent.type(input, "/");
    await userEvent.tab(); // blur -> save through the normal session-update path
    await waitFor(() => expect(mockState.sessions.find((s) => s.id === "s1")?.options.mountRemotePath).toBe("/"));
  });

  it("persists the auto-mount-at-startup toggle from the management section", async () => {
    wrap(<MountsView />);
    const toggle = await screen.findByLabelText("Mount aws automatically at startup");
    await userEvent.click(toggle);
    await waitFor(() => expect(mockState.sessions.find((s) => s.id === "s2")?.options.mountAtStartup).toBe(true));
  });

  it("mounts a session with its saved defaults from the management section", async () => {
    const spy = vi.spyOn(api, "mountSession");
    wrap(<MountsView />);
    const rows = await screen.findAllByTestId("session-mount-row");
    const row = rows.find((r) => within(r).queryByText("sftp-box"))!;
    // The row's Mount button uses the SAVED defaults — no one-off overrides (null).
    await userEvent.click(within(row).getByRole("button", { name: "Mount sftp-box" }));
    await waitFor(() => expect(spy).toHaveBeenCalledWith("s1", null, expect.anything(), null));
    spy.mockRestore();
  });

  it("adds a standalone network drive and mounts it from the Network drives section", async () => {
    const save = vi.spyOn(api, "saveNetworkMount");
    const mount = vi.spyOn(api, "mountNetworkDrive");
    wrap(<MountsView />);

    // Open the "Add network drive" dialog from the header action.
    const addButtons = await screen.findAllByRole("button", { name: "Add network drive" });
    await userEvent.click(addButtons[0]);

    // SMB is the default type: fill name, server and share.
    await userEvent.type(await screen.findByLabelText("Name"), "Fileserver");
    await userEvent.type(screen.getByLabelText("Server"), "fileserver.lan");
    await userEvent.type(screen.getByLabelText("Share"), "public");

    // Save (no mount): the save ipc is called with the typed fields.
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        null,
        expect.objectContaining({ name: "Fileserver", type: "smb", host: "fileserver.lan", share: "public" }),
      ),
    );

    // It appears in the Network drives section...
    const row = await screen.findByTestId("network-drive-row");
    expect(within(row).getByText("Fileserver")).toBeInTheDocument();

    // ...and the row's Mount button calls the mount ipc.
    await userEvent.click(within(row).getByRole("button", { name: "Mount Fileserver" }));
    await waitFor(() => expect(mount).toHaveBeenCalledTimes(1));

    save.mockRestore();
    mount.mockRestore();
  });

  it("unmounts a mounted drive", async () => {
    await mountSessionAsDrive(mockState.sessions[1]);
    wrap(<MountsView />);
    await waitFor(() => expect(screen.getByTestId("mount-row")).toBeInTheDocument());
    const unmount = await screen.findByLabelText(/Unmount aws/);
    await userEvent.click(unmount);
    // confirmDialog -> confirm
    const confirm = await screen.findByRole("button", { name: "Unmount" });
    await userEvent.click(confirm);
    await waitFor(() => expect(screen.queryByTestId("mount-row")).not.toBeInTheDocument());
  });
});
