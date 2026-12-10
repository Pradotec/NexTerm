import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { Columns2, HardDrive, Loader2, PanelBottom, PlugZap, RectangleHorizontal, Server } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/misc";
import { api } from "@/lib/ipc";
import { errorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useWorkspace, type Tab } from "@/stores/workspace";
import { onTransferFinished, useTransfers } from "@/stores/transfers";
import { runWithSshPrompts } from "@/features/connect/auth";
import { usePlaces } from "./usePlaces";
import type { ConflictPolicy, FileEntry, Place, SftpInfo, TransferDirection } from "@/types";
import { FilePane, type DragPayload } from "./FilePane";
import { localFs, remoteFs } from "./fs";
import { TransferPanel } from "./TransferPanel";
import { ConflictDialog, PermissionsDialog, PropertiesDialog } from "./dialogs";

type Status = "connecting" | "connected" | "error" | "cancelled";

export function SftpView({ tab }: { tab: Tab }) {
  const [status, setStatus] = useState<Status>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<SftpInfo | null>(null);
  const [localHome, setLocalHome] = useState<string | null>(null);
  const [singlePane, setSinglePane] = useState(false);
  const [showTransfers, setShowTransfers] = useState(true);
  const [conflict, setConflict] = useState<{ names: string[]; resolve: (p: ConflictPolicy | null) => void } | null>(null);
  const [permEntry, setPermEntry] = useState<{ entry: FileEntry; remote: boolean } | null>(null);
  const [propsEntry, setPropsEntry] = useState<FileEntry | null>(null);
  const [localRefresh, setLocalRefresh] = useState(0);
  const [remoteRefresh, setRemoteRefresh] = useState(0);
  const localPath = useRef<string>("");
  const remotePath = useRef<string>("");
  const places = usePlaces();
  const subscribe = useTransfers((s) => s.subscribe);
  const sessionId = tab.sessionId ?? "";

  const connect = useCallback(async () => {
    setStatus("connecting");
    setError(null);
    try {
      const result = await runWithSshPrompts(tab.title, (secret) => api.sftpOpen(sessionId, secret));
      if (!result) {
        setStatus("cancelled");
        return;
      }
      setInfo(result);
      setStatus("connected");
    } catch (e) {
      setError(errorMessage(e));
      setStatus("error");
    }
  }, [sessionId, tab.title]);

  useEffect(() => {
    subscribe().catch(() => {});
    api.fsHome().then(setLocalHome).catch(() => setLocalHome("/"));
    connect();
  }, [connect, subscribe]);

  // Close the SFTP connection when the tab goes away.
  const infoRef = useRef<SftpInfo | null>(null);
  infoRef.current = info;
  useEffect(
    () => () => {
      if (infoRef.current) api.sftpClose(infoRef.current.id).catch(() => {});
    },
    [],
  );

  useEffect(() => {
    const off = onTransferFinished((t) => {
      if (t.sftpId !== info?.id) return;
      if (t.direction === "upload") setRemoteRefresh((n) => n + 1);
      else setLocalRefresh((n) => n + 1);
    });
    return () => {
      off();
    };
  }, [info?.id]);

  const rfs = useMemo(() => (info ? remoteFs(info.id) : null), [info]);

  const askConflict = (names: string[]) =>
    new Promise<ConflictPolicy | null>((resolve) => setConflict({ names, resolve }));

  const startTransfer = async (direction: TransferDirection, sources: string[], destDir: string) => {
    if (!info || sources.length === 0) return;
    try {
      const existing = await api.transferCheckConflicts(info.id, direction, sources, destDir);
      let policy: ConflictPolicy = "skip";
      if (existing.length > 0) {
        const chosen = await askConflict(existing);
        if (!chosen) return;
        policy = chosen;
      }
      await api.transferStart({ sftpId: info.id, direction, sources, destDir, conflict: policy });
      setShowTransfers(true);
    } catch (e) {
      toast.error("Transfer could not start", { description: errorMessage(e) });
    }
  };

  const onDrop = (side: "local" | "remote") => (payload: DragPayload, destDir: string) => {
    if (side === "remote" && payload.side === "local") startTransfer("upload", payload.paths, destDir);
    else if (side === "local" && payload.side === "remote" && payload.sftpId === info?.id)
      startTransfer("download", payload.paths, destDir);
    else toast.info("Files can only be transferred between this tab's local and remote panes.");
  };

  const openEditor = (sftpId: string | null) => (entry: FileEntry) =>
    useWorkspace.getState().openEditor({ sftpId, path: entry.path, name: entry.name });

  const applyPermissions = async (mode: number, recursive: boolean) => {
    if (!permEntry) return;
    const { entry, remote } = permEntry;
    setPermEntry(null);
    try {
      if (remote && info) await api.sftpChmod(info.id, entry.path, mode, recursive);
      else await api.fsChmod(entry.path, mode);
      if (remote) setRemoteRefresh((n) => n + 1);
      else setLocalRefresh((n) => n + 1);
    } catch (e) {
      toast.error("Could not change permissions", { description: errorMessage(e) });
    }
  };

  if (status !== "connected" || !info || !rfs || !localHome) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-fg-2">
        {status === "connecting" ? (
          <>
            <Loader2 className="size-6 animate-spin text-accent" />
            <div>Opening SFTP session to {tab.title}…</div>
          </>
        ) : (
          <>
            <PlugZap className="size-7 text-muted" />
            <div className="max-w-[520px] text-center">
              {status === "cancelled" ? "Connection cancelled." : <span className="text-error">{error}</span>}
            </div>
            <Button onClick={connect}>Reconnect</Button>
          </>
        )}
      </div>
    );
  }

  const panes = (
    <PanelGroup direction="horizontal" autoSaveId="nexterm-sftp-panes">
      {!singlePane && (
        <>
          <Panel id="local" order={1} minSize={20} defaultSize={50}>
            <FilePane
              fs={localFs}
              label="Local"
              initialPath={localHome}
              places={places as Place[]}
              transferLabel="Upload"
              onTransfer={(list) => startTransfer("upload", list.map((e) => e.path), remotePath.current)}
              onDropFromOther={onDrop("local")}
              onOpenFile={openEditor(null)}
              onPermissions={(entry) => setPermEntry({ entry, remote: false })}
              onProperties={setPropsEntry}
              onPathChange={(p) => (localPath.current = p)}
              refreshSignal={localRefresh}
              className="h-full"
            />
          </Panel>
          <PanelResizeHandle className="w-1 bg-border transition-colors hover:bg-accent/60 data-[resize-handle-state=drag]:bg-accent" />
        </>
      )}
      <Panel id="remote" order={2} minSize={20} defaultSize={50}>
        <FilePane
          fs={rfs}
          label={`Remote · ${info.title}`}
          initialPath={info.home}
          transferLabel={singlePane ? undefined : "Download"}
          onTransfer={(list) => startTransfer("download", list.map((e) => e.path), localPath.current)}
          onDropFromOther={onDrop("remote")}
          onOpenFile={openEditor(info.id)}
          onPermissions={(entry) => setPermEntry({ entry, remote: true })}
          onProperties={setPropsEntry}
          onPathChange={(p) => (remotePath.current = p)}
          refreshSignal={remoteRefresh}
          className="h-full"
        />
      </Panel>
    </PanelGroup>
  );

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border bg-sidebar px-2 text-[0.82rem]">
        <span className="size-2 rounded-full bg-success" aria-label="Connected" />
        <Server className="size-3.5 text-fg-2" />
        <span className="font-medium">{info.title}</span>
        <span className="text-muted">SFTP</span>
        <div className="ml-auto flex items-center gap-0.5">
          <Tooltip content={singlePane ? "Dual-pane mode" : "Single-pane mode"}>
            <Button variant="ghost" size="icon-sm" aria-label="Toggle single-pane mode" onClick={() => setSinglePane((v) => !v)}>
              {singlePane ? <Columns2 /> : <RectangleHorizontal />}
            </Button>
          </Tooltip>
          <Tooltip content={showTransfers ? "Hide transfers" : "Show transfers"}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Toggle transfers"
              aria-pressed={showTransfers}
              onClick={() => setShowTransfers((v) => !v)}
              className={cn(showTransfers && "text-accent")}
            >
              <PanelBottom />
            </Button>
          </Tooltip>
          {singlePane && (
            <Tooltip content="Upload files from this computer">
              <Button
                variant="ghost"
                size="sm"
                onClick={async () => {
                  const { pickPaths } = await import("@/lib/dialogs");
                  const paths = await pickPaths({ title: "Upload files" });
                  if (paths.length) startTransfer("upload", paths, remotePath.current);
                }}
              >
                <HardDrive /> Upload…
              </Button>
            </Tooltip>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1">
        {showTransfers ? (
          <PanelGroup direction="vertical" autoSaveId="nexterm-sftp-transfers">
            <Panel id="panes" order={1} minSize={30} defaultSize={72}>
              {panes}
            </Panel>
            <PanelResizeHandle className="h-1 bg-border transition-colors hover:bg-accent/60" />
            <Panel id="transfers" order={2} minSize={10} defaultSize={28}>
              <TransferPanel sftpId={info.id} className="h-full" />
            </Panel>
          </PanelGroup>
        ) : (
          panes
        )}
      </div>
      <ConflictDialog
        names={conflict?.names ?? null}
        onChoose={(p) => {
          conflict?.resolve(p);
          setConflict(null);
        }}
      />
      <PermissionsDialog
        entry={permEntry?.entry ?? null}
        remote={!!permEntry?.remote}
        onApply={applyPermissions}
        onClose={() => setPermEntry(null)}
      />
      <PropertiesDialog entry={propsEntry} onClose={() => setPropsEntry(null)} />
    </div>
  );
}
