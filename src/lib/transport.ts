// Chooses how commands reach the backend. Inside the NexTerm desktop app this
// is always Tauri IPC. Outside of it (unit tests, UI previews) an in-memory
// mock backend is used so the interface can be exercised without Rust.

import type { Channel as TauriChannel } from "@tauri-apps/api/core";

export const isTauri = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export interface EventChannel<T> {
  onmessage: (msg: T) => void;
}

type InvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

let mockInvoke: InvokeFn | null = null;

export async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (isTauri()) {
    const core = await import("@tauri-apps/api/core");
    return core.invoke<T>(cmd, args);
  }
  if (!mockInvoke) {
    const mock = await import("./mock-backend");
    mockInvoke = mock.mockInvoke as InvokeFn;
  }
  return mockInvoke<T>(cmd, args);
}

/**
 * Invokes a command with a raw binary body (no JSON encoding), for bulk data
 * such as files dropped from the operating system. Metadata goes in headers.
 */
export async function invokeRaw<T>(cmd: string, body: Uint8Array, headers: Record<string, string>): Promise<T> {
  if (isTauri()) {
    const core = await import("@tauri-apps/api/core");
    return core.invoke<T>(cmd, body, { headers });
  }
  return invoke<T>(cmd, { body, headers });
}

/** Creates a channel for streaming events from Rust (e.g. terminal output). */
export async function createChannel<T>(onmessage: (msg: T) => void): Promise<TauriChannel<T> | EventChannel<T>> {
  if (isTauri()) {
    const core = await import("@tauri-apps/api/core");
    const ch = new core.Channel<T>();
    ch.onmessage = onmessage;
    return ch;
  }
  return { onmessage };
}
