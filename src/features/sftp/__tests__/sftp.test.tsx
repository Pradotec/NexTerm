import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { resetMockBackend } from "@/lib/mock-backend";
import { crumbs, formatBytes, languageFor, modeString, sortEntries } from "@/features/sftp/fs";
import { SftpView } from "@/features/sftp/SftpView";
import { PromptHost } from "@/components/ui/prompt";
import { TooltipProvider } from "@/components/ui/misc";
import { useTransfers } from "@/stores/transfers";
import { useWorkspace } from "@/stores/workspace";
import type { FileEntry } from "@/types";

const e = (name: string, kind: FileEntry["kind"], size = 0, modified = 0): FileEntry => ({
  name, path: `/${name}`, kind, targetIsDir: false, size, modified, permissions: 0o644, owner: null, group: null,
  hidden: name.startsWith("."), readonly: false,
});

describe("file helpers", () => {
  it("sorts folders first, then by key", () => {
    const list = [e("b.txt", "file", 10), e("z", "dir"), e("a.txt", "file", 99), e("A", "dir")];
    expect(sortEntries(list, "name", true).map((x) => x.name)).toEqual(["A", "z", "a.txt", "b.txt"]);
    expect(sortEntries(list, "size", false).map((x) => x.name)).toEqual(["z", "A", "a.txt", "b.txt"]);
  });
  it("formats sizes and modes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(186_011_648)).toBe("177 MB");
    expect(modeString(0o755, "dir")).toBe("drwxr-xr-x");
    expect(modeString(0o640, "file")).toBe("-rw-r-----");
  });
  it("builds breadcrumbs for unix and windows paths", () => {
    expect(crumbs("/home/deploy/app", "/")).toEqual([["/", "/"], ["home", "/home"], ["deploy", "/home/deploy"], ["app", "/home/deploy/app"]]);
    expect(crumbs("C:\\Users\\me", "\\")).toEqual([["C:", "C:\\"], ["Users", "C:\\Users"], ["me", "C:\\Users\\me"]]);
  });
  it("picks editor languages", () => {
    expect(languageFor("/etc/nginx/nginx.conf")).toBe("nginx");
    expect(languageFor("Dockerfile")).toBe("dockerfile");
    expect(languageFor("docker-compose.yml")).toBe("yaml");
    expect(languageFor(".htaccess")).toBe("apache");
    expect(languageFor("deploy.sh")).toBe("shell");
    expect(languageFor("index.php")).toBe("php");
    expect(languageFor("unknown.bin")).toBe("plaintext");
  });
});

describe("SFTP explorer", () => {
  beforeEach(() => {
    resetMockBackend();
    useTransfers.setState({ items: {}, order: [], subscribed: false });
    useWorkspace.setState({ tabs: [], activeTabId: null, closedTabs: [] });
  });

  const tab = { id: "t1", kind: "sftp" as const, title: "web-01", sessionId: "s1" };

  it("lists local and remote folders and asks before overwriting", async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider>
        <SftpView tab={tab} />
        <PromptHost />
      </TooltipProvider>,
    );
    const remote = await screen.findByRole("region", { name: /Remote · web-01/ });
    const local = screen.getByRole("region", { name: "Local" });
    expect(await within(remote).findByText("app")).toBeInTheDocument();
    expect(await within(local).findByText("projects")).toBeInTheDocument();
    // Hidden files are hidden by default.
    expect(within(remote).queryByText(".bashrc")).not.toBeInTheDocument();

    // Navigate into a remote folder.
    await user.dblClick(within(remote).getByText("app"));
    expect(await within(remote).findByText("docker-compose.yml")).toBeInTheDocument();

    // Upload a local folder: no conflict → starts directly.
    await user.dblClick(within(local).getByText("projects"));
    await user.click(await within(local).findByText("infra"));
    await user.click(within(local).getByRole("button", { name: /Upload/ }));
    await waitFor(() => expect(Object.keys(useTransfers.getState().items).length).toBe(1));
    await waitFor(() => expect(Object.values(useTransfers.getState().items)[0].status).toBe("completed"), { timeout: 3000 });
    expect(await within(remote).findByText("infra")).toBeInTheDocument();

    // Upload again: a conflict dialog must appear (never silent overwrite).
    await user.click(within(local).getByText("infra"));
    await user.click(within(local).getByRole("button", { name: /Upload/ }));
    const dialog = await screen.findByRole("dialog", { name: "Files already exist" });
    await user.click(within(dialog).getByRole("button", { name: "Rename" }));
    expect(await within(remote).findByText("infra (1)", {}, { timeout: 3000 })).toBeInTheDocument();
  });

  it("creates folders through the prompt and opens files in the editor", async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider>
        <SftpView tab={tab} />
        <PromptHost />
      </TooltipProvider>,
    );
    const remote = await screen.findByRole("region", { name: /Remote · web-01/ });
    await within(remote).findByText("app");
    await user.click(within(remote).getByRole("button", { name: "New folder" }));
    const dialog = await screen.findByRole("dialog", { name: "New folder" });
    await user.type(within(dialog).getByLabelText("Folder name"), "logs");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(remote).findByText("logs")).toBeInTheDocument();

    await user.dblClick(within(remote).getByText("README.md"));
    const ws = useWorkspace.getState();
    const editorTab = ws.tabs.find((t) => t.kind === "editor");
    expect(editorTab?.file).toEqual({ sftpId: "sftp-s1", path: "/home/deploy/README.md", name: "README.md" });
  });
});
