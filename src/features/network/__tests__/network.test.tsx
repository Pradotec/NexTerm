import { beforeEach, describe, expect, it } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { mockState, resetMockBackend } from "@/lib/mock-backend";
import { emptySessionInput } from "@/lib/sessions";
import { PromptHost } from "@/components/ui/prompt";
import { TooltipProvider } from "@/components/ui/misc";
import { NetworkToolsView } from "@/features/network/NetworkToolsView";
import { MonitorView, formatUptime, memPercent } from "@/features/monitoring/MonitorView";
import { Dashboard } from "@/features/dashboard/Dashboard";
import { useMonitors } from "@/stores/monitors";
import { useSettings } from "@/stores/settings";
import type { MonitorSample, Session } from "@/types";
import type { Tab } from "@/stores/workspace";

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
  ({ ...emptySessionInput({ host: `${name}.lan`, username: "ops", authMethod: "agent" }), id, name, sortOrder: 0, lastConnectedAt: null, createdAt: "", updatedAt: "", ...p }) as Session;

beforeEach(() => {
  resetMockBackend();
  localStorage.clear();
  useMonitors.setState({ monitors: {} });
  mockState.sessions = [session("s1", "web-01"), session("s2", "kiosk", { protocol: "vnc" })];
});

describe("network tools", () => {
  it("streams ping output and remembers the target", async () => {
    const user = userEvent.setup();
    wrap(<NetworkToolsView />);
    await user.type(screen.getByLabelText("Target"), "example.org");
    await user.click(screen.getByRole("button", { name: /run/i }));
    await waitFor(() => expect(screen.getByTestId("net-output").textContent).toMatch(/0% packet loss/), { timeout: 3000 });
    expect(JSON.parse(localStorage.getItem("nexterm.net.recent.ping")!)).toEqual(["example.org"]);
  });

  it("rejects an option-looking host", async () => {
    const user = userEvent.setup();
    wrap(<NetworkToolsView />);
    await user.type(screen.getByLabelText("Target"), "-f flood");
    await user.click(screen.getByRole("button", { name: /run/i }));
    await waitFor(() => expect(screen.getByTestId("net-output").textContent).toMatch(/valid host/));
  });

  it("checks only the ports asked for and asks before large checks", async () => {
    const user = userEvent.setup();
    wrap(<NetworkToolsView />);
    await user.click(screen.getByRole("button", { name: "TCP port check" }));
    await user.type(screen.getByLabelText("Host"), "db.lan");
    const ports = screen.getByLabelText(/Ports/);
    await user.clear(ports);
    await user.type(ports, "8000-8100");
    await user.click(screen.getByRole("button", { name: /^check$/i }));
    expect(await screen.findByRole("heading", { name: /Check 101 ports on db.lan/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.clear(ports);
    await user.type(ports, "22,25");
    await user.click(screen.getByRole("button", { name: /^check$/i }));
    expect(await screen.findByText(/1 open · 1 closed/)).toBeInTheDocument();
  });

  it("asks for consent before looking up the public IP", async () => {
    const user = userEvent.setup();
    wrap(<NetworkToolsView />);
    await user.click(screen.getByRole("button", { name: "This computer" }));
    expect(await screen.findByText("ADMIN-WS01")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /public IP/ }));
    expect(await screen.findByRole("heading", { name: /Look up your public IP/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("203.0.113.77")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /public IP/ }));
    await user.click(await screen.findByRole("button", { name: "Look it up" }));
    expect(await screen.findByText("203.0.113.77")).toBeInTheDocument();
  });

  it("shows the certificate chain and trust verdict", async () => {
    const user = userEvent.setup();
    wrap(<NetworkToolsView />);
    await user.click(screen.getByRole("button", { name: "TLS certificate" }));
    await user.type(screen.getByLabelText("Host"), "example.org");
    await user.click(screen.getByRole("button", { name: /inspect/i }));
    expect(await screen.findByText("Trusted by this computer")).toBeInTheDocument();
    expect(screen.getByText("CN=example.org")).toBeInTheDocument();
  });
});

describe("monitoring", () => {
  it("formats helpers", () => {
    expect(formatUptime(90061)).toMatch(/1d/);
    expect(memPercent({ memTotalKb: 1000, memAvailableKb: 250 } as MonitorSample)).toBe(75);
  });

  it("is off until started, then shows live samples", async () => {
    const user = userEvent.setup();
    const tab = { id: "t", kind: "monitor", title: "web-01 · monitor", sessionId: "s1" } as Tab;
    wrap(<MonitorView tab={tab} />);
    const [start] = await screen.findAllByRole("button", { name: /start/i });
    expect(useMonitors.getState().monitors.s1).toBeUndefined();
    await user.click(start);
    await waitFor(() => expect(useMonitors.getState().monitors.s1?.samples.length).toBeGreaterThan(0));
    expect(await screen.findByText(/Ubuntu 24.04/)).toBeInTheDocument();
    await act(() => useMonitors.getState().stop("s1"));
    expect(useMonitors.getState().monitors.s1.status).toBe("stopped");
  });

  it("refuses non-SSH sessions", async () => {
    await act(() => useMonitors.getState().start("s2", "kiosk", 5));
    expect(useMonitors.getState().monitors.s2.status).toBe("error");
  });
});

describe("dashboard widgets", () => {
  it("hides widgets the user turned off", async () => {
    await act(() => useSettings.getState().update({ "dashboard.hiddenWidgets": ["tunnels"] }));
    wrap(<Dashboard />);
    expect(await screen.findByText("Server monitoring")).toBeInTheDocument();
    expect(screen.getByText(/Monitoring is disabled by default/)).toBeInTheDocument();
    expect(screen.queryByText("Active tunnels")).not.toBeInTheDocument();
  });
});
