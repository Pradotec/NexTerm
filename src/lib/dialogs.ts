import { isTauri } from "./transport";

export async function pickSaveJson(defaultName: string): Promise<string | null> {
  if (!isTauri()) return null;
  const { save } = await import("@tauri-apps/plugin-dialog");
  return save({ defaultPath: defaultName, filters: [{ name: "JSON", extensions: ["json"] }] });
}

export async function pickOpenJson(): Promise<string | null> {
  if (!isTauri()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ multiple: false, filters: [{ name: "JSON", extensions: ["json"] }] });
  return typeof r === "string" ? r : null;
}

export async function pickFile(title: string): Promise<string | null> {
  if (!isTauri()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ multiple: false, title });
  return typeof r === "string" ? r : null;
}

export async function notify(title: string, body: string) {
  if (!isTauri()) return;
  const n = await import("@tauri-apps/plugin-notification");
  let granted = await n.isPermissionGranted();
  if (!granted) granted = (await n.requestPermission()) === "granted";
  if (granted) n.sendNotification({ title, body });
}

/** Native picker for files (or a folder) to upload. */
export async function pickPaths(opts: { directory?: boolean; title?: string }): Promise<string[]> {
  if (!isTauri()) return [];
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ multiple: true, directory: opts.directory ?? false, title: opts.title });
  if (!r) return [];
  return Array.isArray(r) ? r : [r];
}

export async function pickDirectory(title: string): Promise<string | null> {
  if (!isTauri()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ directory: true, multiple: false, title });
  return typeof r === "string" ? r : null;
}

export async function pickSavePath(defaultName: string, title?: string): Promise<string | null> {
  if (!isTauri()) return null;
  const { save } = await import("@tauri-apps/plugin-dialog");
  return save({ defaultPath: defaultName, title });
}

export async function pickBackupSave(defaultName: string): Promise<string | null> {
  if (!isTauri()) return null;
  const { save } = await import("@tauri-apps/plugin-dialog");
  return save({ defaultPath: defaultName, title: "Save NexTerm backup", filters: [{ name: "NexTerm backup", extensions: ["ntbak"] }] });
}

export async function pickBackupOpen(): Promise<string | null> {
  if (!isTauri()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ multiple: false, title: "Restore NexTerm backup", filters: [{ name: "NexTerm backup", extensions: ["ntbak", "db"] }] });
  return typeof r === "string" ? r : null;
}

export async function pickFullBackupSave(defaultName: string): Promise<string | null> {
  if (!isTauri()) return null;
  const { save } = await import("@tauri-apps/plugin-dialog");
  return save({
    defaultPath: defaultName,
    title: "Save full NexTerm backup",
    filters: [{ name: "NexTerm full backup", extensions: ["nxbackup"] }],
  });
}

export async function pickFullBackupOpen(): Promise<string | null> {
  if (!isTauri()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({
    multiple: false,
    title: "Restore full NexTerm backup",
    filters: [{ name: "NexTerm full backup", extensions: ["nxbackup"] }],
  });
  return typeof r === "string" ? r : null;
}

export async function relaunchApp() {
  if (!isTauri()) return;
  const { relaunch } = await import("@tauri-apps/plugin-process");
  await relaunch();
}
