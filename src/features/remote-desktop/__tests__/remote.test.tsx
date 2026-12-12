import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { mockState, resetMockBackend } from "@/lib/mock-backend";
import { toolState } from "@/lib/mock-tools";
import { emptySessionInput } from "@/lib/sessions";
import { TooltipProvider } from "@/components/ui/misc";
import { applyFrame, encodeFrame } from "@/features/remote-desktop/frames";
import { keysymFor } from "@/features/remote-desktop/keysym";
import { RemoteDesktopView } from "@/features/remote-desktop/RemoteDesktopView";
import type { Session } from "@/types";

describe("frame batches", () => {
  it("round-trips pixels, copies and resizes", () => {
    const rgba = new Uint8Array(2 * 1 * 4).fill(7);
    const buf = encodeFrame([
      { kind: 2, w: 640, h: 480 },
      { kind: 0, x: 3, y: 4, w: 2, h: 1, rgba },
      { kind: 1, x: 10, y: 11, w: 5, h: 6, sx: 1, sy: 2 },
    ]);
    const calls: string[] = [];
    const n = applyFrame(buf, {
      resize: (w, h) => calls.push(`resize ${w}x${h}`),
      pixels: (x, y, w, h, px) => calls.push(`pixels ${x},${y} ${w}x${h} ${px.length} ${px[0]}`),
      copy: (x, y, w, h, sx, sy) => calls.push(`copy ${x},${y} ${w}x${h} from ${sx},${sy}`),
    });
    expect(n).toBe(3);
    expect(calls).toEqual(["resize 640x480", "pixels 3,4 2x1 8 7", "copy 10,11 5x6 from 1,2"]);
  });
  it("rejects truncated data", () => {
    const buf = encodeFrame([{ kind: 0, x: 0, y: 0, w: 2, h: 2, rgba: new Uint8Array(16) }]);
    expect(() => applyFrame(buf.slice(0, 20), { resize() {}, pixels() {}, copy() {} })).toThrow();
  });
});

describe("keysyms", () => {
  const k = (key: string, code = "", location = 0) => keysymFor({ key, code, location });
  it("maps printable, special and modifier keys", () => {
    expect(k("a")).toBe(0x61);
    expect(k("é")).toBe(0xe9);
    expect(k("€")).toBe(0x010020ac);
    expect(k("Enter")).toBe(0xff0d);
    expect(k("Shift", "ShiftRight", 2)).toBe(0xffe2);
    expect(k("F5")).toBe(0xffc2);
    expect(k("Dead")).toBeNull();
  });
});

const session = (p: Partial<Session>): Session =>
  ({ ...emptySessionInput({ host: "win.lan", username: "admin", authMethod: "password" }), id: "rd", name: "win-01", sortOrder: 0, lastConnectedAt: null, createdAt: "", updatedAt: "", ...p }) as Session;

function wrap(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>{ui}</TooltipProvider>
    </QueryClientProvider>,
  );
}

describe("remote desktop tab", () => {
  beforeEach(() => resetMockBackend());

  it("shows RDP in the tab, and can hand it to the native client", async () => {
    mockState.sessions = [session({ protocol: "rdp", options: { ...emptySessionInput().options, domain: "CORP", resolution: "1600x900" } })];
    wrap(<RemoteDesktopView tab={{ id: "t", kind: "remote-desktop", title: "win-01", sessionId: "rd" }} />);
    expect(await screen.findByText(/CORP\\admin@win.lan:3389 · 1600×900/)).toBeInTheDocument();
    expect(screen.getByTestId("rdp-canvas")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open in external client" }));
    expect(await screen.findByText(/Running in the Remote Desktop Connection \(mstsc\) window/)).toBeInTheDocument();
    expect(screen.getByText(/CORP\\admin@win.lan:3389 · 1600x900/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /End session/ })).toBeInTheDocument();
  });

  it("shares the clipboard with the RDP desktop both ways, and can stop", async () => {
    const clip = { readText: vi.fn().mockResolvedValue("local-text"), writeText: vi.fn().mockResolvedValue(undefined) };
    Object.defineProperty(navigator, "clipboard", { value: clip, configurable: true });
    mockState.sessions = [session({ protocol: "rdp" })];
    wrap(<RemoteDesktopView tab={{ id: "t", kind: "remote-desktop", title: "win-01", sessionId: "rd" }} />);
    await screen.findByText(/admin@win.lan:3389/);
    // Local -> remote once connected.
    await waitFor(() => expect(toolState.rdpInputs).toContainEqual({ type: "clipboard", text: "local-text" }));
    // Remote -> local, and not echoed back.
    toolState.rdpEvents!.onmessage({ type: "clipboard", text: "from-remote" });
    await waitFor(() => expect(clip.writeText).toHaveBeenCalledWith("from-remote"));
    clip.readText.mockResolvedValue("from-remote");
    fireEvent.focus(window);
    await new Promise((r) => setTimeout(r, 20));
    expect(toolState.rdpInputs.filter((i) => i.type === "clipboard")).toHaveLength(1);
    // Turned off: nothing is written locally, and sending is manual.
    const toggle = screen.getByRole("button", { name: "Share clipboard" });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    toolState.rdpEvents!.onmessage({ type: "clipboard", text: "secret-ish" });
    await new Promise((r) => setTimeout(r, 20));
    expect(clip.writeText).not.toHaveBeenCalledWith("secret-ish");
    expect(screen.getByRole("button", { name: "Send clipboard" })).toBeInTheDocument();
  });

  it("connects a VNC session", async () => {
    mockState.sessions = [session({ protocol: "vnc", name: "kiosk", authMethod: "none" })];
    wrap(<RemoteDesktopView tab={{ id: "t", kind: "remote-desktop", title: "kiosk", sessionId: "rd" }} />);
    expect(await screen.findByText("kiosk (preview)")).toBeInTheDocument();
    expect(screen.getByText(/1280×720/)).toBeInTheDocument();
    expect(screen.getByTestId("vnc-canvas")).toBeInTheDocument();
  });
});
