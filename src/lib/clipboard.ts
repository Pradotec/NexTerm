import { isTauri } from "./transport";

/** Clipboard access through the native clipboard plugin in the desktop app. */
export async function writeClipboard(text: string) {
  if (isTauri()) {
    const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
    await writeText(text);
  } else {
    await navigator.clipboard?.writeText(text);
  }
}

export async function readClipboard(): Promise<string> {
  if (isTauri()) {
    const { readText } = await import("@tauri-apps/plugin-clipboard-manager");
    return (await readText()) ?? "";
  }
  return (await navigator.clipboard?.readText()) ?? "";
}
