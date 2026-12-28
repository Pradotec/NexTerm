// Orchestration for the "Save scrollback…" and "Copy all" terminal actions.
// Kept out of the React tree so both the pane context menu and the command
// palette can call the same code. The buffer→string transform lives in
// scrollback.ts (pure, unit-tested); here we only glue it to the save dialog,
// the backend write command and user feedback.

import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { writeClipboard } from "@/lib/clipboard";
import { pickSavePath } from "@/lib/dialogs";
import { errorMessage } from "@/lib/errors";
import { t } from "@/lib/i18n";
import { serializeBuffer } from "./scrollback";
import type { PaneSession } from "./session";

const baseName = (path: string): string => path.split(/[\\/]/).pop() || path;

/** A filesystem-safe default file name for a scrollback export. */
export function scrollbackFileName(title: string | undefined, now = new Date()): string {
  const slug = (title ?? "terminal")
    .trim()
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const stamp = now.toISOString().replace(/[:T]/g, "-").slice(0, 19);
  return `${slug || "terminal"}-scrollback-${stamp}.txt`;
}

/** Serialises a pane's full scrollback buffer to plain UTF-8 text. */
export function paneScrollbackText(session: PaneSession): string {
  return serializeBuffer(session.term.buffer.active);
}

/**
 * Saves a pane's scrollback to a file chosen through the native save dialog.
 * With no filesystem plugin (webview/preview) the dialog returns null and we
 * fall back to copying the text to the clipboard, mirroring the audit export.
 */
export async function saveScrollback(session: PaneSession, title?: string): Promise<void> {
  const text = paneScrollbackText(session);
  if (!text) {
    toast.info(t("term.scrollbackEmpty"));
    return;
  }
  try {
    const path = await pickSavePath(scrollbackFileName(title), t("term.saveScrollback"));
    if (path) {
      await api.writeTextFile(path, text);
      toast.success(t("term.scrollbackSaved", { name: baseName(path) }));
    } else {
      await writeClipboard(text);
      toast.success(t("term.scrollbackCopied"));
    }
  } catch (e) {
    toast.error(t("term.scrollbackSaveFailed"), { description: errorMessage(e) });
  }
}

/** Copies a pane's full scrollback buffer to the clipboard. */
export async function copyScrollback(session: PaneSession): Promise<void> {
  const text = paneScrollbackText(session);
  if (!text) {
    toast.info(t("term.scrollbackEmpty"));
    return;
  }
  await writeClipboard(text);
  toast.success(t("term.scrollbackCopied"));
}
