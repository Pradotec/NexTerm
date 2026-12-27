import { useSessions } from "@/hooks/useData";
import { environmentColor } from "@/lib/sessionIcons";
import type { Environment } from "@/types";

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
