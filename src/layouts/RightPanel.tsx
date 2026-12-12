import { cn } from "@/lib/utils";
import { Info } from "lucide-react";
import { useWorkspace, leaves } from "@/stores/workspace";
import { useTerminals } from "@/stores/terminals";
import { useSessions } from "@/hooks/useData";
import { envMeta, protocolLabel, sessionAddress } from "@/lib/sessions";
import { Badge } from "@/components/ui/misc";
import { formatRelative } from "@/lib/utils";
import { useUi } from "@/stores/ui";

function KV({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex gap-3 py-1">
      <span className="w-24 shrink-0 text-muted">{k}</span>
      <span className="min-w-0 flex-1 break-words text-fg" data-selectable>
        {v}
      </span>
    </div>
  );
}

/** Context-sensitive details for the active tab. */
export function RightPanel({ side = "right" }: { side?: "left" | "right" }) {
  const { tabs, activeTabId } = useWorkspace();
  const tab = tabs.find((t) => t.id === activeTabId);
  const sessions = useSessions();
  const panes = useTerminals((s) => s.panes);
  const session = tab?.sessionId ? sessions.data?.find((s) => s.id === tab.sessionId) : undefined;
  const selected = useSelectedSession();

  const shown = session ?? selected;

  return (
    <aside className={cn("flex w-[300px] shrink-0 flex-col border-border bg-sidebar", side === "right" ? "border-l" : "border-r")}>
      <header className="flex h-[34px] items-center gap-2 border-b border-border px-3 text-[0.85rem] font-semibold text-fg-2">
        <Info className="size-4" /> Details
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 text-[0.9rem]">
        {shown ? (
          <>
            <div className="mb-3 flex items-center gap-2">
              <span className="font-semibold text-fg">{shown.name}</span>
              <Badge color={envMeta(shown.environment).color}>{envMeta(shown.environment).label}</Badge>
            </div>
            <KV k="Type" v={protocolLabel(shown.protocol)} />
            <KV k="Address" v={<span className="font-mono text-[0.85rem]">{sessionAddress(shown)}</span>} />
            {shown.protocol === "ssh" && <KV k="Auth" v={shown.authMethod.replace("_", "-")} />}
            {shown.options.jumpHost?.sessionId && (
              <KV k="Bastion" v={sessions.data?.find((s) => s.id === shown.options.jumpHost?.sessionId)?.name ?? "unknown"} />
            )}
            <KV k="Last used" v={formatRelative(shown.lastConnectedAt)} />
            {shown.tags.length > 0 && <KV k="Tags" v={shown.tags.join(", ")} />}
            {shown.description && <KV k="Notes" v={shown.description} />}
          </>
        ) : (
          <p className="text-muted">Select a session or open a connection to see its details.</p>
        )}
        {tab?.kind === "terminal" && tab.root && (
          <div className="mt-5">
            <div className="mb-1 text-[0.78rem] font-semibold tracking-wider text-muted uppercase">Panes</div>
            {leaves(tab.root).map((l, i) => (
              <KV key={l.id} k={`Pane ${i + 1}`} v={`${panes[l.id]?.status ?? "idle"}${panes[l.id]?.message ? ` — ${panes[l.id]?.message}` : ""}`} />
            ))}
          </div>
        )}
        <p className="mt-6 text-[0.8rem] text-muted">Resource monitoring and command history for connected servers arrive with the monitoring module (Phase 6).</p>
      </div>
    </aside>
  );
}

function useSelectedSession() {
  const sessions = useSessions();
  const ids = useUiSelected();
  return ids.length === 1 ? sessions.data?.find((s) => s.id === ids[0]) : undefined;
}

function useUiSelected() {
  return useUi((s) => s.selectedSessionIds);
}
