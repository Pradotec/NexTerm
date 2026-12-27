import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@/components/ui/misc";
import { BrowserView, normalizeUrl } from "@/features/browser/BrowserView";
import { useWorkspace, type Tab } from "@/stores/workspace";

const tab: Tab = { id: "browser-1", kind: "browser", title: "Browser", url: "" };

function wrap() {
  return render(
    <TooltipProvider>
      <BrowserView tab={tab} />
    </TooltipProvider>,
  );
}

const frame = () => screen.getByTitle("Embedded web page") as HTMLIFrameElement;

beforeEach(() => {
  useWorkspace.setState({ tabs: [tab], activeTabId: tab.id, closedTabs: [] });
});

describe("normalizeUrl", () => {
  it("prepends https:// to a bare host and keeps explicit schemes", () => {
    expect(normalizeUrl("example.com")).toBe("https://example.com");
    expect(normalizeUrl("  example.com/path  ")).toBe("https://example.com/path");
    expect(normalizeUrl("http://plain.test")).toBe("http://plain.test");
    expect(normalizeUrl("https://secure.test")).toBe("https://secure.test");
    expect(normalizeUrl("about:blank")).toBe("about:blank");
    expect(normalizeUrl("")).toBe("");
  });
});

describe("BrowserView", () => {
  it("renders the toolbar and no frame until a URL is entered", () => {
    wrap();
    expect(screen.getByLabelText("Back")).toBeTruthy();
    expect(screen.getByLabelText("Forward")).toBeTruthy();
    expect(screen.getByLabelText("Reload")).toBeTruthy();
    expect(screen.getByLabelText("Address")).toBeTruthy();
    expect(screen.queryByTitle("Embedded web page")).toBeNull();
  });

  it("navigates on Enter, prepending https:// for a bare host", async () => {
    const user = userEvent.setup();
    wrap();
    await user.type(screen.getByLabelText("Address"), "example.com{Enter}");
    expect(frame().getAttribute("src")).toBe("https://example.com");
  });

  it("moves through the history stack with Back and Forward", async () => {
    const user = userEvent.setup();
    wrap();
    const address = screen.getByLabelText("Address");
    await user.type(address, "one.test{Enter}");
    await user.clear(address);
    await user.type(address, "two.test{Enter}");
    expect(frame().getAttribute("src")).toBe("https://two.test");

    await user.click(screen.getByLabelText("Back"));
    expect(frame().getAttribute("src")).toBe("https://one.test");

    await user.click(screen.getByLabelText("Forward"));
    expect(frame().getAttribute("src")).toBe("https://two.test");
  });

  it("opens the current URL in the system browser", async () => {
    const user = userEvent.setup();
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    wrap();
    await user.type(screen.getByLabelText("Address"), "example.com{Enter}");
    await user.click(screen.getByLabelText("Open in system browser"));
    expect(openSpy).toHaveBeenCalledWith("https://example.com", "_blank", "noopener,noreferrer");
    openSpy.mockRestore();
  });
});
