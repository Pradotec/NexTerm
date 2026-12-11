import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { mockState, resetMockBackend } from "@/lib/mock-backend";
import { toolState } from "@/lib/mock-tools";
import { emptySessionInput } from "@/lib/sessions";
import { PromptHost } from "@/components/ui/prompt";
import { TooltipProvider } from "@/components/ui/misc";
import { MacrosView, validateMacro } from "@/features/macros/MacrosView";
import { MultiExecView } from "@/features/multi-exec/MultiExecView";
import { TunnelsView, validateTunnel } from "@/features/tunnels/TunnelsView";
import { SshKeysView } from "@/features/ssh-keys/SshKeysView";
import { linesToSteps } from "@/features/multi-exec/targets";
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
  ({ ...emptySessionInput({ host: `${name}.lan`, username: "ops", authMethod: "agent" }), id, name, sortOrder: 0, lastConnectedAt: null, createdAt: "", updatedAt: "", ...p }) as Session;

beforeEach(() => {
  resetMockBackend();
  mockState.sessions = [session("s1", "web-01"), session("s2", "web-02"), session("s3", "pw-only", { authMethod: "password" }), session("s4", "prod-db", { environment: "production" })];
});

describe("validation helpers", () => {
  it("splits commands into steps", () => {
    expect(linesToSteps("uptime\n\n  df -h  \n")).toEqual([
      { kind: "command", value: "uptime" },
      { kind: "command", value: "  df -h" },
    ]);
  });
  it("validates tunnels", () => {
    const base = { name: "db", sessionId: "s1", kind: "local" as const, bindAddress: "127.0.0.1", bindPort: 3307, targetHost: "db", targetPort: 3306, autoStart: false };
    expect(validateTunnel(base)).toBeNull();
    expect(validateTunnel({ ...base, bindPort: 0 })).toMatch(/local port/);
    expect(validateTunnel({ ...base, targetPort: null })).toMatch(/Target port/);
    expect(validateTunnel({ ...base, kind: "dynamic", targetHost: null, targetPort: null })).toBeNull();
    expect(validateTunnel({ ...base, kind: "remote", bindPort: 0 })).toBeNull();
  });
  it("validates macros and shortcut clashes", () => {
    const m = { name: "x", description: null, shortcut: null, protocols: ["ssh"], steps: [{ kind: "command" as const, value: "ls" }] };
    expect(validateMacro(m, [], null)).toBeNull();
    expect(validateMacro({ ...m, steps: [{ kind: "delay", value: "-1" }] }, [], null)).toMatch(/delay/);
    expect(validateMacro({ ...m, shortcut: "Ctrl+K" }, [], null)).toMatch(/already used by NexTerm/);
    expect(validateMacro({ ...m, shortcut: "A" }, [], null)).toMatch(/Ctrl or Alt/);
    const other = { ...m, id: "o", name: "other", shortcut: "Ctrl+Alt+1", createdAt: "", updatedAt: "" };
    expect(validateMacro({ ...m, shortcut: "Ctrl+Alt+1" }, [other], null)).toMatch(/assigned to "other"/);
  });
});

describe("multi-execution", () => {
  it("runs on selected servers and reports skipped ones", async () => {
    const user = userEvent.setup();
    wrap(<MultiExecView />);
    await screen.findByText("web-01");
    await user.click(screen.getByText("web-01"));
    await user.click(screen.getByText("pw-only"));
    await user.click(screen.getByRole("button", { name: /Run on 2 servers/ }));
    await user.click(await screen.findByRole("button", { name: "Run" }));
    const results = await screen.findAllByTestId("exec-result");
    expect(results).toHaveLength(2);
    expect(within(results[0]).getByText(/web-01\$ uptime/)).toBeInTheDocument();
    expect(screen.getByText(/needs a password/)).toBeInTheDocument();
    expect(screen.getByText("1 ok")).toBeInTheDocument();
    expect(toolState.commands.map((c) => c.command)).toEqual(["df -h /", "uptime"]);
  });

  it("requires explicit confirmation for dangerous commands and production", async () => {
    const user = userEvent.setup();
    wrap(<MultiExecView />);
    const box = await screen.findByLabelText(/Commands/);
    await user.clear(box);
    await user.type(box, "sudo rm -rf /var/cache/app");
    await user.click(screen.getByText("prod-db"));
    await user.click(screen.getByRole("button", { name: /Run on 1 server/ }));
    expect(await screen.findByRole("heading", { name: "Potentially destructive command" })).toBeInTheDocument();
    expect(screen.getByText(/Production: prod-db/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryAllByTestId("exec-result")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: /Run on 1 server/ }));
    await user.click(await screen.findByRole("button", { name: "Run anyway" }));
    expect(await screen.findAllByTestId("exec-result")).toHaveLength(1);
  });
});

describe("macros", () => {
  it("creates a macro with a delay step and runs it", async () => {
    const user = userEvent.setup();
    wrap(<MacrosView />);
    await user.click(await screen.findByRole("button", { name: "Create your first macro" }).catch(() => screen.getAllByRole("button", { name: /New macro/ })[0]));
    await user.type(screen.getByLabelText("Name"), "Check disk");
    await user.type(screen.getByLabelText("Step 1"), "df -h");
    await user.click(screen.getByRole("button", { name: /Wait/ }));
    await user.click(screen.getByRole("button", { name: /Save/ }));
    await waitFor(() => expect(toolState.macros).toHaveLength(1));
    expect(toolState.macros[0].steps).toEqual([
      { kind: "command", value: "df -h" },
      { kind: "delay", value: "1000" },
    ]);
    await user.click(screen.getByText("web-02"));
    await user.click(screen.getByRole("button", { name: /Run on 1 server/ }));
    expect(await screen.findByText(/# wait 1000 ms/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Run" }));
    expect(await screen.findAllByTestId("exec-result")).toHaveLength(1);
  });
});

describe("conditional macro steps", () => {
  it("saves a condition, previews it and refuses to type it into terminals", async () => {
    const user = userEvent.setup();
    wrap(<MacrosView />);
    await user.click(await screen.findByRole("button", { name: "Create your first macro" }).catch(() => screen.getAllByRole("button", { name: /New macro/ })[0]));
    await user.type(screen.getByLabelText("Name"), "Deploy");
    await user.type(screen.getByLabelText("Step 1"), "make test");
    await user.click(screen.getByRole("button", { name: /Command/ }));
    await user.type(screen.getByLabelText("Step 2"), "git checkout -- .");
    await user.selectOptions(screen.getByLabelText("Step 2 condition"), "if_failed");
    await user.click(screen.getByRole("button", { name: /Save/ }));
    await waitFor(() => expect(toolState.macros).toHaveLength(1));
    expect(toolState.macros[0].steps[1]).toEqual({ kind: "command", value: "git checkout -- .", condition: "if_failed" });

    await user.click(screen.getByText("web-02"));
    await user.click(screen.getByRole("button", { name: /Run on 1 server/ }));
    expect(await screen.findByText(/only if the previous command failed/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await user.click(screen.getByRole("button", { name: /Open terminals/ }));
    expect(screen.getByRole("alert")).toHaveTextContent("conditional steps");
  });
});

describe("tunnels and keys", () => {
  it("creates a tunnel, starts and stops it", async () => {
    const user = userEvent.setup();
    wrap(<TunnelsView />);
    await user.click((await screen.findAllByRole("button", { name: /New tunnel|Create a tunnel/ }))[0]);
    await user.type(screen.getByLabelText("Name"), "MySQL");
    await user.type(screen.getByLabelText("Port", { selector: "#t-port" }), "3307");
    await user.type(screen.getByLabelText("Port", { selector: "#t-tport" }), "3306");
    await user.click(screen.getByRole("button", { name: "Create tunnel" }));
    const row = await screen.findByTestId("tunnel-row");
    expect(within(row).getByText(/local:127.0.0.1:3307/)).toBeInTheDocument();
    await user.click(within(row).getByRole("button", { name: "Start MySQL" }));
    expect(await within(row).findByText("running")).toBeInTheDocument();
    await user.click(within(row).getByRole("button", { name: "Stop MySQL" }));
    expect(await within(row).findByText("stopped")).toBeInTheDocument();
  });

  it("generates a key and never shows a private key", async () => {
    const user = userEvent.setup();
    wrap(<SshKeysView />);
    await user.click((await screen.findAllByRole("button", { name: /Generate/ }))[0]);
    await user.type(screen.getByLabelText("Name"), "ci-key");
    await user.click(screen.getByRole("button", { name: "Generate" }));
    const card = await screen.findByTestId("ssh-key");
    expect(within(card).getByText("ci-key")).toBeInTheDocument();
    expect(within(card).getByText(/SHA256:/)).toBeInTheDocument();
    expect(card.textContent).not.toMatch(/PRIVATE KEY/);
  });
});
