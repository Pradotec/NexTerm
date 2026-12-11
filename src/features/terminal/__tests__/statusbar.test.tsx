import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { resetMockBackend, mockState } from "@/lib/mock-backend";
import { emptySessionInput } from "@/lib/sessions";
import { DEFAULT_SETTINGS, useSettings } from "@/stores/settings";
import { ServerStatusBar, formatRate, formatUptime } from "@/features/terminal/ServerStatusBar";
import type { Session } from "@/types";

beforeEach(() => {
  resetMockBackend();
  mockState.sessions = [
    { ...emptySessionInput({ host: "10.0.0.5", username: "root" }), id: "s1", name: "flavor-lab-prod", sortOrder: 0, lastConnectedAt: null, createdAt: "", updatedAt: "" } as Session,
  ];
  useSettings.setState({ values: { ...DEFAULT_SETTINGS }, loaded: true });
});

describe("server status bar", () => {
  it("formats rates and uptime", () => {
    expect(formatRate(null)).toBe("—");
    expect(formatRate(20_480, "en")).toBe("20.00 KB/s");
    expect(formatRate(3 * 1024 * 1024, "fr")).toBe("3,00 MB/s");
    expect(formatUptime(528 * 86400 + 5)).toBe("528 days");
    expect(formatUptime(7200)).toBe("2 h");
  });

  it("shows the server's CPU, memory, network, user and disks, and can be hidden", async () => {
    const user = userEvent.setup();
    render(<ServerStatusBar terminalId="t1" />);
    const bar = await screen.findByRole("status", { name: "Server status" });
    await waitFor(() => expect(within(bar).getByText("flavor-lab-prod")).toBeInTheDocument());
    expect(within(bar).getByText("root")).toBeInTheDocument();
    expect(within(bar).getByText(/^\/: \d+%$/)).toBeInTheDocument();
    expect(within(bar).getByRole("img", { name: "CPU history" })).toBeInTheDocument();
    expect(bar).toHaveTextContent(/GB \/ 15[.,]6\d GB/);
    expect(bar).toHaveTextContent(/days/);
    await user.click(within(bar).getByRole("button", { name: "Hide server status bar" }));
    expect(useSettings.getState().values["terminal.serverStatusBar"]).toBe(false);
  });
});
