import { LockKeyhole, Radio, ShieldAlert } from "lucide-react";
import { openVaultUnlock } from "@/features/vault/VaultUnlock";
import { useTerminals } from "@/stores/terminals";
import { useSessions, useVaultInfo } from "@/hooks/useData";
import { cn } from "@/lib/utils";

export function StatusBar() {
  const panes = useTerminals((s) => s.panes);
  const sync = useTerminals((s) => s.syncInput);
  const toggleSync = useTerminals((s) => s.toggleSyncInput);
  const sessions = useSessions();
  const vault = useVaultInfo();
  const list = Object.values(panes);
  const connected = list.filter((p) => p.status === "connected").length;
  const connecting = list.filter((p) => p.status === "connecting").length;
  const errors = list.filter((p) => p.status === "error").length;

  return (
    <footer className="flex h-6 shrink-0 items-center gap-4 border-t border-border bg-sidebar px-3 text-[0.78rem] text-fg-2">
      <span className="flex items-center gap-1.5">
        <span className={cn("size-1.5 rounded-full", connected ? "bg-success" : "bg-muted")} />
        {connected} connected
      </span>
      {connecting > 0 && <span className="text-warning">{connecting} connecting</span>}
      {errors > 0 && <span className="text-error">{errors} failed</span>}
      <span>{sessions.data?.length ?? 0} sessions</span>
      <button
        onClick={toggleSync}
        className={cn("flex items-center gap-1 rounded px-1.5 hover:bg-hover", sync && "bg-warning/20 font-semibold text-warning")}
        title="Synchronized input (Ctrl+Shift+S)"
      >
        <Radio className="size-3" /> Sync input {sync ? "ON" : "off"}
      </button>
      <div className="flex-1" />
      {vault.data?.kind === "file" && vault.data.locked && (
        <button onClick={openVaultUnlock} className="flex items-center gap-1 rounded px-1.5 text-warning hover:bg-hover">
          <LockKeyhole className="size-3" /> Vault locked — unlock
        </button>
      )}
      {vault.data?.persistent === false && (
        <span className="flex items-center gap-1 text-warning">
          <ShieldAlert className="size-3" /> OS vault unavailable
        </span>
      )}
      <span className="text-muted">NexTerm</span>
    </footer>
  );
}
