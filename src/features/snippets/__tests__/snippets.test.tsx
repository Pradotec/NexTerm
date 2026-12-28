import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { resetMockBackend } from "@/lib/mock-backend";
import { toolState } from "@/lib/mock-tools";
import { PromptHost } from "@/components/ui/prompt";
import { TooltipProvider } from "@/components/ui/misc";
import { SnippetsView, validateSnippet } from "@/features/snippets/SnippetsView";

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

describe("validateSnippet", () => {
  it("requires a name and a command", () => {
    expect(validateSnippet({ name: "List", command: "ls", description: null, folder: null })).toBeNull();
    expect(validateSnippet({ name: "  ", command: "ls", description: null, folder: null })).toMatch(/name/i);
    expect(validateSnippet({ name: "x", command: "   ", description: null, folder: null })).toMatch(/command/i);
  });
});

describe("SnippetsView", () => {
  it("creates a snippet and shows it grouped by folder", async () => {
    const user = userEvent.setup();
    wrap(<SnippetsView />);

    await user.click(await screen.findByRole("button", { name: "Create your first snippet" }));
    await user.type(screen.getByLabelText("Name"), "Tail nginx");
    await user.type(screen.getByLabelText("Command"), "sudo tail -f /var/log/nginx/error.log");
    await user.type(screen.getByLabelText("Folder"), "Web");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(toolState.snippets).toHaveLength(1));
    expect(toolState.snippets[0]).toMatchObject({ name: "Tail nginx", folder: "Web" });

    const card = await screen.findByTestId("snippet");
    expect(within(card).getByText("Tail nginx")).toBeInTheDocument();
    expect(screen.getByText("Web")).toBeInTheDocument();
  });

  it("filters snippets by search and supports delete", async () => {
    toolState.snippets = [
      { id: "s1", name: "Disk usage", command: "df -h", description: null, folder: null, createdAt: "", updatedAt: "" },
      { id: "s2", name: "Memory", command: "free -m", description: null, folder: null, createdAt: "", updatedAt: "" },
    ];
    const user = userEvent.setup();
    wrap(<SnippetsView />);

    expect(await screen.findAllByTestId("snippet")).toHaveLength(2);
    await user.type(screen.getByLabelText("Search snippets"), "disk");
    await waitFor(() => expect(screen.getAllByTestId("snippet")).toHaveLength(1));
    expect(screen.getByText("Disk usage")).toBeInTheDocument();

    await user.clear(screen.getByLabelText("Search snippets"));
    await user.click((await screen.findAllByRole("button", { name: /^Delete Memory$/ }))[0]);
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(toolState.snippets).toHaveLength(1));
  });
});
