import { useState } from "react";
import { useSessions } from "@/hooks/useData";
import { EmptyState } from "@/components/ui/misc";
import { VncViewer } from "./VncViewer";
import { RdpPanel } from "./RdpPanel";
import { RdpViewer } from "./RdpViewer";
import type { Tab } from "@/stores/workspace";

export function RemoteDesktopView({ tab }: { tab: Tab }) {
  const sessions = useSessions();
  const [external, setExternal] = useState(false);
  const session = sessions.data?.find((s) => s.id === tab.sessionId);
  if (sessions.isLoading) return null;
  if (!session) return <EmptyState title="Session not found">The saved session behind this tab was deleted.</EmptyState>;
  if (session.protocol === "vnc") return <VncViewer key={session.id} session={session} />;
  return external ? (
    <RdpPanel key={`${session.id}-ext`} session={session} onEmbedded={() => setExternal(false)} />
  ) : (
    <RdpViewer key={session.id} session={session} onExternal={() => setExternal(true)} />
  );
}
