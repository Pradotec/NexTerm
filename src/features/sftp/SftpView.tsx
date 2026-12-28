import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import {
  ArrowLeftRight,
  Columns2,
  FolderSync,
  RefreshCw,
  HardDrive,
  Loader2,
  PanelBottom,
  PlugZap,
  RectangleHorizontal,
  Server,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/misc";
import { api } from "@/lib/ipc";
import { errorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n";
import { useWorkspace, type Tab } from "@/stores/workspace";
import { onTransferFinished, useTransfers } from "@/stores/transfers";
import { runWithSshPrompts } from "@/features/connect/auth";
import { usePlaces } from "./usePlaces";
import type { FileEntry, Place, SftpInfo } from "@/types";
import { FilePane, type DragPayload } from "./FilePane";
import { localFs, remoteFs } from "./fs";
import { TransferPanel } from "./TransferPanel";
import { PermissionsDialog, PropertiesDialog } from "./dialogs";
import { uploadDropped } from "./osDrop";
import { useTransferStarter } from "./useTransferStarter";
import { SyncDialog, type SyncRequest } from "./SyncDialog";
import { BidiSyncDialog } from "./BidiSyncDialog";

type Status = "connecting" | "connected" | "error" | "cancelled";

export function SftpView({ tab }: { tab: Tab }) {
  const t = useT();
  const [status, setStatus] = useState<Status>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<SftpInfo | null>(null);
  const [localHome, setLocalHome] = useState<string | null>(null);
  const [singlePane, setSinglePane] = useState(false);
  const [showTransfers, setShowTransfers] = useState(true);
  const [permEntry, setPermEntry] = useState<{ entry: FileEntry; remote: boolean } | null>(null);
  const [propsEntry, setPropsEntry] = useState<FileEntry | null>(null);
  const [syncReq, setSyncReq] = useState<SyncRequest | null>(null);
  const [bidiReq, setBidiReq] = useState<{ localDir: string; remoteDir: string } | null>(null);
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

  const showTransferPanel = useCallback(() => setShowTransfers(true), []);
  const { start: startTransfer, dialog: conflictDialog } = useTransferStarter(info?.id ?? null, showTransferPanel);

  const onDrop = (side: "local" | "remote") => (payload: DragPayload, destDir: string) => {
    if (side === "remote" && payload.side === "local") startTransfer("upload", payload.paths, destDir);
    else if (side === "local" && payload.side === "remote" && payload.sftpId === info?.id)
      startTransfer("download", payload.paths, destDir);
    else toast.info(t("sftpview.onlyBetweenPanes"));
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
      toast.error(t("files.permFailed"), { description: errorMessage(e) });
    }
  };

  const startSync = (direction: "upload" | "download") => {
    setSyncReq({
      direction,
      localDir: localPath.current || localHome || "/",
      remoteDir: remotePath.current || info?.home || "/",
    });
  };

  if (status !== "connected" || !info || !rfs || !localHome) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-fg-2">
        {status === "connecting" ? (
          <>
            <Loader2 className="size-6 animate-spin text-accent" />
            <div>{t("sftpview.openingSession", { title: tab.title })}</div>
          </>
        ) : (
          <>
            <PlugZap className="size-7 text-muted" />
            <div className="max-w-[520px] text-center">
              {status === "cancelled" ? t("sftpview.cancelled") : <span className="text-error">{error}</span>}
            </div>
            <Button onClick={connect}>{t("sftpview.reconnect")}</Button>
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
              label={t("files.localLabel")}
              initialPath={localHome}
              places={places as Place[]}
              transferLabel={t("files.upload")}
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
          label={t("files.remoteLabel", { title: info.title })}
          initialPath={info.home}
          transferLabel={singlePane ? undefined : t("files.download")}
          onTransfer={(list) => startTransfer("download", list.map((e) => e.path), localPath.current)}
          onDropFromOther={onDrop("remote")}
          onDropOsFiles={(items, destDir) => uploadDropped(items, destDir, (paths, d) => startTransfer("upload", paths, d))}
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
        <span className="size-2 rounded-full bg-success" aria-label={t("sftpview.connected")} />
        <Server className="size-3.5 text-fg-2" />
        <span className="font-medium">{info.title}</span>
        <span className="text-muted uppercase">{info.protocol}</span>
        <div className="ml-auto flex items-center gap-0.5">
          {!singlePane && (
            <>
              <Tooltip content={t("sync.tipUpload")}>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 gap-1 text-[0.78rem]"
                  onClick={() => startSync("upload")}
                >
                  <FolderSync className="size-3.5" /> {t("sync.toRemote")}
                </Button>
              </Tooltip>
              <Tooltip content={t("sync.tipDownload")}>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 gap-1 text-[0.78rem]"
                  onClick={() => startSync("download")}
                >
                  <ArrowLeftRight className="size-3.5" /> {t("sync.toLocal")}
                </Button>
              </Tooltip>
              <Tooltip content={t("sync.tipBidi")}>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 gap-1 text-[0.78rem]"
                  onClick={() =>
                    setBidiReq({
                      localDir: localPath.current || localHome || "/",
                      remoteDir: remotePath.current || info?.home || "/",
                    })
                  }
                >
                  <RefreshCw className="size-3.5" /> {t("sync.twoWay")}
                </Button>
              </Tooltip>
              <span className="mx-1 h-4 w-px bg-border" />
            </>
          )}
          <Tooltip content={singlePane ? t("sftpview.dualPane") : t("sftpview.singlePane")}>
            <Button variant="ghost" size="icon-sm" aria-label={t("sftpview.toggleSinglePane")} onClick={() => setSinglePane((v) => !v)}>
              {singlePane ? <Columns2 /> : <RectangleHorizontal />}
            </Button>
          </Tooltip>
          <Tooltip content={showTransfers ? t("files.hideTransfers") : t("files.showTransfers")}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("files.toggleTransfers")}
              aria-pressed={showTransfers}
              onClick={() => setShowTransfers((v) => !v)}
              className={cn(showTransfers && "text-accent")}
            >
              <PanelBottom />
            </Button>
          </Tooltip>
          {singlePane && (
            <Tooltip content={t("sftpview.uploadFromComputer")}>
              <Button
                variant="ghost"
                size="sm"
                onClick={async () => {
                  const { pickPaths } = await import("@/lib/dialogs");
                  const paths = await pickPaths({ title: t("files.uploadTitle") });
                  if (paths.length) startTransfer("upload", paths, remotePath.current);
                }}
              >
                <HardDrive /> {t("sftpview.uploadBtn")}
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
      {conflictDialog}
      <PermissionsDialog
        entry={permEntry?.entry ?? null}
        remote={!!permEntry?.remote}
        onApply={applyPermissions}
        onClose={() => setPermEntry(null)}
      />
      <PropertiesDialog entry={propsEntry} onClose={() => setPropsEntry(null)} />
      <SyncDialog
        sftpId={info.id}
        request={syncReq}
        onClose={() => setSyncReq(null)}
        onStarted={() => {
          setShowTransfers(true);
          setLocalRefresh((n) => n + 1);
          setRemoteRefresh((n) => n + 1);
        }}
      />
      <BidiSyncDialog
        sftpId={info.id}
        request={bidiReq}
        onClose={() => setBidiReq(null)}
        onDone={() => {
          setLocalRefresh((n) => n + 1);
          setRemoteRefresh((n) => n + 1);
        }}
      />
    </div>
  );
}
