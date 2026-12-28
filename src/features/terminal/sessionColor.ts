import { useSessions } from "@/hooks/useData";
import { environmentColor } from "@/lib/sessionIcons";
import type { Environment } from "@/types";

/**
 * The environment of a session (production, staging, …), or null when unknown.
 * Lets the UI give a non-colour cue (text / aria-label) alongside the accent
 * colour, so the environment is legible to colour-blind and screen-reader users.
 */
export function useSessionEnvironment(sessionId: string | null | undefined): Environment | null {
  const { data: sessions } = useSessions();
  if (!sessionId) return null;
  return (sessions?.find((s) => s.id === sessionId)?.environment as Environment) ?? null;
}

/**
 * The accent colour for a session: its custom colour when set, otherwise its
 * environment colour (production red, staging amber, …). Returns null when the
 * session is unknown. Used to tint a connected terminal so you can tell at a
 * glance which server — and especially which environment — you are on.
 */
export function useSessionAccent(sessionId: string | null | undefined): string | null {
  const { data: sessions } = useSessions();
  if (!sessionId) return null;
  const session = sessions?.find((s) => s.id === sessionId);
  if (!session) return null;
  const custom = session.color?.trim();
  return custom || environmentColor(session.environment as Environment);
}

/** The display name of a session, or null when unknown. Used for screen-reader
 * announcements so a status change names the terminal it refers to. */
export function useSessionName(sessionId: string | null | undefined): string | null {
  const { data: sessions } = useSessions();
  if (!sessionId) return null;
  return sessions?.find((s) => s.id === sessionId)?.name ?? null;
}
