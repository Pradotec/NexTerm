import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useWorkspace, type Tab } from "@/stores/workspace";
import { useDock } from "@/stores/dock";
import { useSshTarget } from "@/features/terminal/sshTarget";
import { SftpSidePanel } from "@/features/terminal/SftpSidePanel";

// One file explorer per SSH terminal tab, rendered into a node that survives dock moves and
// tab switches, so the SFTP connection and current folder are kept.
const host = document.createElement("div");
host.className = "h-full w-full";

function TabFiles({ tab, active }: { tab: Tab; active: boolean }) {
  const target = useSshTarget(tab);
  if (!target) return null;
  return (
    <div className={active ? "h-full" : "hidden"}>
      <SftpSidePanel key={target.terminalId} terminalId={target.terminalId} title={target.title} />
    </div>
  );
}

/** Always mounted; hiding the Files panel closes the explorers (and their SFTP channels). */
export function FilesHost() {
  const tabs = useWorkspace((s) => s.tabs);
  const activeTabId = useWorkspace((s) => s.activeTabId);
  const hidden = useDock((s) => s.docks.hidden.includes("files"));
  if (hidden) return null;
  return createPortal(
    <>
      {tabs
        .filter((t) => t.kind === "terminal")
        .map((t) => (
          <TabFiles key={t.id} tab={t} active={t.id === activeTabId} />
        ))}
    </>,
    host,
  );
}

/** Where the Files panel shows in its dock. */
export function FilesSlot() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.appendChild(host);
    return () => {
      if (host.parentElement === el) el.removeChild(host);
    };
  }, []);
  return <div ref={ref} className="h-full min-h-0" />;
}
