import type { AppErrorPayload } from "@/types";

/** Error raised by a backend command, carrying the structured payload. */
export class AppError extends Error {
  kind: AppErrorPayload["kind"];
  hostKey: AppErrorPayload["hostKey"];
  constructor(p: AppErrorPayload) {
    super(p.message);
    this.kind = p.kind;
    this.hostKey = p.hostKey ?? null;
  }
}

export function toAppError(e: unknown): AppError {
  if (e instanceof AppError) return e;
  if (e && typeof e === "object" && "kind" in e && "message" in e) {
    return new AppError(e as AppErrorPayload);
  }
  return new AppError({ kind: "other", message: e instanceof Error ? e.message : String(e), hostKey: null });
}

export function errorMessage(e: unknown): string {
  return toAppError(e).message;
}
