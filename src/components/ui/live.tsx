import { create } from "zustand";
import type { TFunction, MessageKey } from "@/lib/i18n";
import type { TransferInfo } from "@/types";
import type { PaneRuntime } from "@/stores/terminals";

/**
 * Screen-reader live announcements.
 *
 * A single pair of visually-hidden ARIA live regions (one `polite`, one
 * `assertive`) is mounted once near the app root via <LiveRegion>. Any code —
 * React or not — pushes a message through `announce()`.
 *
 * Throttling is the *caller's* responsibility: announce only on genuine state
 * *transitions* (connect → connected, transfer → completed), never on every
 * progress tick, so the SR queue is not flooded. The message builders below are
 * pure and unit-tested; the region component is a thin renderer.
 */

interface AnnouncerState {
  polite: string;
  assertive: string;
  /** Bumped on every announcement so an identical consecutive message still
   * mutates the DOM text (via an alternating trailing space) and is re-read. */
  nonce: number;
  announce: (message: string, opts?: { assertive?: boolean }) => void;
}

export const useAnnouncer = create<AnnouncerState>((set, get) => ({
  polite: "",
  assertive: "",
  nonce: 0,
  announce: (message, opts) => {
    const message2 = message.trim();
    if (!message2) return;
    const nonce = get().nonce + 1;
    if (opts?.assertive) set({ assertive: message2, nonce });
    else set({ polite: message2, nonce });
  },
}));

/** Non-reactive announce, for stores and other code outside React. */
export function announce(message: string, opts?: { assertive?: boolean }) {
  useAnnouncer.getState().announce(message, opts);
}

/** Alternate a trailing no-break space by parity so repeat messages re-read. */
function withNonce(text: string, nonce: number): string {
  if (!text) return "";
  return nonce % 2 === 1 ? `${text}\u00a0` : text;
}

/**
 * Visually-hidden polite + assertive live regions. Mount once at the app root.
 */
export function LiveRegion() {
  const polite = useAnnouncer((s) => s.polite);
  const assertive = useAnnouncer((s) => s.assertive);
  const nonce = useAnnouncer((s) => s.nonce);
  // `aria-live` alone makes these announcers; we intentionally omit the implicit
  // `status`/`alert` roles so these hidden regions don't pollute role-based
  // queries elsewhere (and the app's own visible status/alert elements stay the
  // only ones of their role).
  return (
    <>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {withNonce(polite, nonce)}
      </div>
      <div className="sr-only" aria-live="assertive" aria-atomic="true">
        {withNonce(assertive, nonce)}
      </div>
    </>
  );
}

// --- Pure message builders (unit-tested) -----------------------------------

/** Connection states worth announcing; everything else (idle) is silent. */
const TERM_STATUS_KEY: Partial<Record<PaneRuntime["status"], MessageKey>> = {
  connecting: "a11y.termConnecting",
  connected: "a11y.termConnected",
  error: "a11y.termError",
  disconnected: "a11y.termDisconnected",
};

/**
 * Builds the announcement for a terminal connection-status transition, or null
 * for a status that should not be announced (e.g. idle). `error` is announced
 * assertively; other transitions politely. `name` identifies the terminal.
 */
export function terminalStatusAnnouncement(
  t: TFunction,
  status: PaneRuntime["status"],
  name: string,
): { message: string; assertive: boolean } | null {
  const key = TERM_STATUS_KEY[status];
  if (!key) return null;
  return { message: t(key, { name }), assertive: status === "error" };
}

/**
 * Builds the announcement for a transfer reaching a final state. Only
 * completions and failures are announced (cancellations are user-initiated and
 * stay silent). Failures are assertive and include the error when present.
 */
export function transferAnnouncement(
  t: TFunction,
  transfer: Pick<TransferInfo, "status" | "name" | "error">,
): { message: string; assertive: boolean } | null {
  if (transfer.status === "completed")
    return { message: t("a11y.transferComplete", { name: transfer.name }), assertive: false };
  if (transfer.status === "failed")
    return {
      message: transfer.error
        ? t("a11y.transferFailedReason", { name: transfer.name, error: transfer.error })
        : t("a11y.transferFailed", { name: transfer.name }),
      assertive: true,
    };
  return null;
}
