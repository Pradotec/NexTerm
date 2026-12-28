// Snippet placeholder expansion. Pure and unit-tested: given a raw command and
// the active session's details, substitute the known `{{…}}` tokens and leave
// everything else (unknown tokens, Go/shell templates like `{{.Names}}`) alone.

import type { Session } from "@/types";

/** The placeholder tokens a snippet may use, resolved from the active session. */
export const SNIPPET_PLACEHOLDERS = ["host", "user", "port", "name"] as const;
export type PlaceholderKey = (typeof SNIPPET_PLACEHOLDERS)[number];

export interface SnippetContext {
  host?: string | null;
  user?: string | null;
  port?: number | string | null;
  name?: string | null;
}

/** Matches `{{host}}`, `{{ user }}`, … for the known keys only (optional inner spaces). */
const TOKEN = /\{\{\s*(host|user|port|name)\s*\}\}/g;

/**
 * Replaces the known placeholders in `command` with values from `ctx`. Unknown
 * placeholders, and known ones whose value is missing/empty, are left verbatim
 * so the user still sees what did not resolve.
 */
export function expandPlaceholders(command: string, ctx: SnippetContext): string {
  const values: Record<PlaceholderKey, string | null | undefined> = {
    host: ctx.host,
    user: ctx.user,
    port: ctx.port == null ? undefined : String(ctx.port),
    name: ctx.name,
  };
  return command.replace(TOKEN, (match, key: PlaceholderKey) => {
    const value = values[key];
    return value == null || value === "" ? match : value;
  });
}

/** Builds a placeholder context from a session (undefined when there is none, e.g. a local shell). */
export function contextFromSession(session: Session | undefined | null): SnippetContext {
  if (!session) return {};
  return { host: session.host, user: session.username, port: session.port, name: session.name };
}

/** Whether a command contains at least one known placeholder token. */
export function hasPlaceholders(command: string): boolean {
  TOKEN.lastIndex = 0;
  return TOKEN.test(command);
}
