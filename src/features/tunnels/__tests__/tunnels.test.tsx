import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { mockState, resetMockBackend } from "@/lib/mock-backend";
import { toolState } from "@/lib/mock-tools";
import { emptySessionInput } from "@/lib/sessions";
import { PromptHost } from "@/components/ui/prompt";
import { TooltipProvider } from "@/components/ui/misc";
import { TunnelsView, validateTunnel } from "@/features/tunnels/TunnelsView";
import { useTunnelStatus } from "@/stores/tunnels";
import type { Session, Tunnel, TunnelStatus } from "@/types";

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

const session = (id: string, name: string): Session =>
  ({
    ...emptySessionInput({ host: `${name}.lan`, username: "ops", authMethod: "agent" }),
    id,
    name,
    protocol: "ssh",
    sortOrder: 0,
    lastConnectedAt: null,
    createdAt: "",
    updatedAt: "",
  }) as Session;

const tunnel = (id: string): Tunnel => ({
  id,
  name: id,
  sessionId: "s1",
  kind: "local",
  bindAddress: "127.0.0.1",
  bindPort: 15432,
  targetHost: "127.0.0.1",
  targetPort: 5432,
  autoStart: false,
  createdAt: "2024-01-01T00:00:00Z",
  updatedAt: "2024-01-01T00:00:00Z",
});

const status = (over: Partial<TunnelStatus>): TunnelStatus => ({
  id: "t1",
  state: "running",
  error: null,
  activeConnections: 0,
  totalConnections: 0,
  startedAt: null,
  boundPort: 15432,
  ...over,
});

beforeEach(() => {
  resetMockBackend();
  mockState.sessions = [session("s1", "db-box")];
  toolState.tunnels = [tunnel("t1")];
  useTunnelStatus.setState({ statuses: {}, subscribed: true });
});

describe("validateTunnel", () => {
  it("rejects a local tunnel with no bound port and accepts a complete one", () => {
    expect(validateTunnel({ ...tunnel("x"), bindPort: 0 })).toBeTruthy();
    expect(validateTunnel(tunnel("x"))).toBeNull();
  });
});

describe("TunnelsView status rendering", () => {
  it("shows a running tunnel with its active-connection count", async () => {
    useTunnelStatus.setState({
      statuses: { t1: status({ state: "running", activeConnections: 3 }) },
      subscribed: true,
    });
    wrap(<TunnelsView />);
    await waitFor(() => expect(screen.getByTestId("tunnel-row")).toBeInTheDocument());
    expect(screen.getByText("running")).toBeInTheDocument();
    expect(screen.getByText("3 active")).toBeInTheDocument();
    // A running tunnel can be stopped.
    expect(screen.getByLabelText(/Stop t1/)).toBeInTheDocument();
  });

  it("surfaces the reconnecting state with its attempt detail and a non-colour label", async () => {
    useTunnelStatus.setState({
      statuses: { t1: status({ state: "reconnecting", error: "reconnecting (attempt 2/5)", activeConnections: 0 }) },
      subscribed: true,
    });
    wrap(<TunnelsView />);
    await waitFor(() => expect(screen.getByTestId("tunnel-row")).toBeInTheDocument());
    // Redundant, non-colour signal: a text label, not just the dot colour.
    expect(screen.getByText("reconnecting…")).toBeInTheDocument();
    expect(screen.getByText("reconnecting (attempt 2/5)")).toBeInTheDocument();
    // Still stoppable while it heals.
    expect(screen.getByLabelText(/Stop t1/)).toBeInTheDocument();
  });

  it("shows a terminal error with its reason", async () => {
    useTunnelStatus.setState({
      statuses: { t1: status({ state: "error", error: "reconnection failed after 5 attempts: no route to host" }) },
      subscribed: true,
    });
    wrap(<TunnelsView />);
    await waitFor(() => expect(screen.getByTestId("tunnel-row")).toBeInTheDocument());
    expect(screen.getByText("error")).toBeInTheDocument();
    expect(screen.getByText(/reconnection failed after 5 attempts/)).toBeInTheDocument();
    // A failed tunnel offers a fresh start.
    expect(screen.getByLabelText(/Start t1/)).toBeInTheDocument();
  });
});
