import { useSessions } from "@/hooks/useData";
import { EmptyState } from "@/components/ui/misc";
import { VncViewer } from "./VncViewer";
import { RdpPanel } from "./RdpPanel";
import type { Tab } from "@/stores/workspace";

export function RemoteDesktopView({ tab }: { tab: Tab }) {
  const sessions = useSessions();
  const session = sessions.data?.find((s) => s.id === tab.sessionId);
  if (sessions.isLoading) return null;
  if (!session) return <EmptyState title="Session not found">The saved session behind this tab was deleted.</EmptyState>;
  return session.protocol === "vnc" ? <VncViewer key={session.id} session={session} /> : <RdpPanel key={session.id} session={session} />;
}
