import { beforeEach, describe, expect, it } from "vitest";
import { act, render } from "@testing-library/react";
import {
  LiveRegion,
  announce,
  terminalStatusAnnouncement,
  transferAnnouncement,
  useAnnouncer,
} from "@/components/ui/live";
import { translate, type MessageKey, type TVars } from "@/lib/i18n";
import type { TransferInfo } from "@/types";

const t = (key: MessageKey, vars?: TVars) => translate("en", key, vars);

const transfer = (patch: Partial<TransferInfo>): TransferInfo =>
  ({ status: "running", name: "report.pdf", error: null, ...patch }) as TransferInfo;

beforeEach(() => {
  useAnnouncer.setState({ polite: "", assertive: "", nonce: 0 });
});

describe("terminalStatusAnnouncement", () => {
  it("announces connecting/connected/disconnected politely", () => {
    expect(terminalStatusAnnouncement(t, "connecting", "web-01")).toEqual({
      message: "web-01: connecting",
      assertive: false,
    });
    expect(terminalStatusAnnouncement(t, "connected", "web-01")).toEqual({
      message: "web-01: connected",
      assertive: false,
    });
    expect(terminalStatusAnnouncement(t, "disconnected", "web-01")).toEqual({
      message: "web-01: disconnected",
      assertive: false,
    });
  });

  it("announces errors assertively", () => {
    expect(terminalStatusAnnouncement(t, "error", "web-01")).toEqual({
      message: "web-01: connection failed",
      assertive: true,
    });
  });

  it("stays silent for idle", () => {
    expect(terminalStatusAnnouncement(t, "idle", "web-01")).toBeNull();
  });
});

describe("transferAnnouncement", () => {
  it("announces completion politely", () => {
    expect(transferAnnouncement(t, transfer({ status: "completed" }))).toEqual({
      message: "Transfer complete: report.pdf",
      assertive: false,
    });
  });

  it("announces failure assertively, with the error when present", () => {
    expect(transferAnnouncement(t, transfer({ status: "failed", error: "timeout" }))).toEqual({
      message: "Transfer failed: report.pdf — timeout",
      assertive: true,
    });
    expect(transferAnnouncement(t, transfer({ status: "failed", error: null }))).toEqual({
      message: "Transfer failed: report.pdf",
      assertive: true,
    });
  });

  it("stays silent for non-final states and cancellations", () => {
    expect(transferAnnouncement(t, transfer({ status: "running" }))).toBeNull();
    expect(transferAnnouncement(t, transfer({ status: "queued" }))).toBeNull();
    expect(transferAnnouncement(t, transfer({ status: "cancelled" }))).toBeNull();
  });
});

describe("LiveRegion", () => {
  it("renders a polite and an assertive live region", () => {
    render(<LiveRegion />);
    const polite = document.querySelector('[aria-live="polite"]');
    const assertive = document.querySelector('[aria-live="assertive"]');
    expect(polite).toBeInTheDocument();
    expect(assertive).toBeInTheDocument();
  });

  it("surfaces polite and assertive announcements", () => {
    render(<LiveRegion />);
    act(() => announce("web-01: connected"));
    expect(document.querySelector('[aria-live="polite"]')).toHaveTextContent("web-01: connected");

    act(() => announce("web-01: connection failed", { assertive: true }));
    expect(document.querySelector('[aria-live="assertive"]')).toHaveTextContent("web-01: connection failed");
  });

  it("re-reads an identical consecutive message by mutating the text", () => {
    render(<LiveRegion />);
    act(() => announce("Transfer complete: a.txt"));
    const first = document.querySelector('[aria-live="polite"]')!.textContent;
    act(() => announce("Transfer complete: a.txt"));
    const second = document.querySelector('[aria-live="polite"]')!.textContent;
    // Same visible words, but the DOM text differs (trailing NBSP toggles) so a
    // screen reader announces the repeat.
    expect(first).not.toEqual(second);
    expect(first!.trim()).toEqual(second!.trim());
  });

  it("ignores empty announcements", () => {
    render(<LiveRegion />);
    act(() => announce("   "));
    expect(document.querySelector('[aria-live="polite"]')).toHaveTextContent("");
  });
});
