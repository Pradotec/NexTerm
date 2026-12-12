import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { findPanel, useDock } from "@/stores/dock";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { ArrowLeftRight, FolderSync, FolderTree, Loader2, PanelBottom, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/misc";
import { api } from "@/lib/ipc";
import { errorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { onTransferFinished, useTransfers } from "@/stores/transfers";
import { useWorkspace } from "@/stores/workspace";
import { useSetting } from "@/stores/settings";
import { CWD_SETUP_SNIPPET, useTerminalCwd } from "./cwd";
import type { FileEntry, SftpInfo } from "@/types";
import { FilePane } from "@/features/sftp/FilePane";
import { remoteFs } from "@/features/sftp/fs";
import { uploadDropped } from "@/features/sftp/osDrop";
import { TransferPanel } from "@/features/sftp/TransferPanel";
import { PermissionsDialog, PropertiesDialog } from "@/features/sftp/dialogs";
import { useTransferStarter } from "@/features/sftp/useTransferStarter";

/**
 * File explorer shown beside a connected SSH terminal. It opens an SFTP
 * channel on the terminal's existing SSH connection: no second login, and
 * closing it leaves the shell running.
 */
/** The operating system NexTerm runs on (asked once). */
function useHostOs() {
  const [os, setOs] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .appInfo()
      .then((i) => alive && setOs(i.os))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return os;
}

export function SftpSidePanel({ terminalId, title }: { terminalId: string; title: string }) {
  const [info, setInfo] = useState<SftpInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showTransfers, setShowTransfers] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [permEntry, setPermEntry] = useState<FileEntry | null>(null);
  const [propsEntry, setPropsEntry] = useState<FileEntry | null>(null);
  const [hintClosed, setHintClosed] = useState(false);
  const os = useHostOs();
  const draggingOut = useRef(false);
  const path = useRef("");
  const [follow, setFollow] = useSetting("terminal.filesFollowCwd");
  const cwd = useTerminalCwd((s) => s.byTerminal[terminalId] ?? null);
  const side = useDock((s) => findPanel(s.docks, "files")?.side ?? "left");
  const leftCount = useDock((s) => s.docks.left.length);
  const subscribe = useTransfers((s) => s.subscribe);

  useEffect(() => {
    let cancelled = false;
    let opened: SftpInfo | null = null;
    setInfo(null);
    setError(null);
    subscribe().catch(() => {});
    api
      .sftpAttachTerminal(terminalId)
      .then((i) => {
        if (cancelled) api.sftpClose(i.id).catch(() => {});
        else {
          opened = i;
          setInfo(i);
        }
      })
      .catch((e) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
      if (opened) api.sftpClose(opened.id).catch(() => {});
    };
  }, [terminalId, subscribe]);

  useEffect(() => {
    const off = onTransferFinished((t) => {
      if (t.sftpId === info?.id && t.direction === "upload") setRefresh((n) => n + 1);
    });
    return () => {
      off();
    };
  }, [info?.id]);

  const fs = useMemo(() => (info ? remoteFs(info.id) : null), [info]);

  /** Windows: copy the files to a private staging folder, then drag them out as ordinary files. */
  const dragOut = useCallback(
    async (entries: FileEntry[]) => {
      if (!info || draggingOut.current) return;
      const files = entries.filter((e) => e.kind !== "dir" && !(e.kind === "symlink" && e.targetIsDir));
      if (files.length !== entries.length) {
        toast.error("Folders cannot be dragged out: use Download for folders");
        return;
      }
      draggingOut.current = true;
      const label = files.length === 1 ? files[0].name : `${files.length} files`;
      const t = toast.loading(`Preparing ${label}… keep the mouse button down`);
      try {
        const id = await api.dragOutStage(
          info.id,
          files.map((e) => e.path),
        );
        toast.dismiss(t);
        if (await api.dragOutStart(id)) toast.success(`${label} copied`);
      } catch (e) {
        toast.dismiss(t);
        toast.error(errorMessage(e));
      } finally {
        draggingOut.current = false;
      }
    },
    [info],
  );
  const onStarted = useCallback(() => setShowTransfers(true), []);
  const { start, dialog } = useTransferStarter(info?.id ?? null, onStarted);

  const upload = async () => {
    const { pickPaths } = await import("@/lib/dialogs");
    const paths = await pickPaths({ title: "Upload files" });
    if (paths.length) start("upload", paths, path.current);
  };
  const download = async (entries: FileEntry[]) => {
    const { pickDirectory } = await import("@/lib/dialogs");
    const dest = await pickDirectory("Download to…");
    if (dest)
      start(
        "download",
        entries.map((e) => e.path),
        dest,
      );
  };
  const applyPermissions = async (mode: number, recursive: boolean) => {
    if (!permEntry || !info) return;
    const entry = permEntry;
    setPermEntry(null);
    try {
      await api.sftpChmod(info.id, entry.path, mode, recursive);
      setRefresh((n) => n + 1);
    } catch (e) {
      toast.error("Could not change permissions", {
        description: errorMessage(e),
      });
    }
  };

  const header = (
    <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-border bg-sidebar px-2 text-[0.82rem]">
      <FolderTree className="size-3.5 text-accent" />
      <span className="truncate font-medium">Files</span>
      <span className="truncate text-muted">{title}</span>
      <div className="ml-auto flex items-center gap-0.5">
        <Tooltip
          content={
            !follow
              ? "Follow the terminal's folder (cd)"
              : cwd
                ? "Following the terminal's folder (click to stop)"
                : "Following the terminal's folder: waiting for the shell to report it"
          }
        >
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Follow terminal folder"
            aria-pressed={follow}
            className={cn(follow && cwd && "text-accent")}
            onClick={() => setFollow(!follow)}
          >
            <FolderSync />
          </Button>
        </Tooltip>
        <Tooltip content="Upload files from this computer (or drop them here)">
          <Button variant="ghost" size="icon-sm" aria-label="Upload files" disabled={!info} onClick={upload}>
            <Upload />
          </Button>
        </Tooltip>
        <Tooltip content={showTransfers ? "Hide transfers" : "Show transfers"}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Toggle transfers"
            aria-pressed={showTransfers}
            className={cn(showTransfers && "text-accent")}
            onClick={() => setShowTransfers((v) => !v)}
          >
            <PanelBottom />
          </Button>
        </Tooltip>
        <Tooltip content={side === "left" ? "Move to the right" : "Move to the left"}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Move file explorer to the other side"
            onClick={() =>
              useDock.getState().move("files", side === "left" ? { side: "right", index: 0 } : { side: "left", index: leftCount })
            }
          >
            <ArrowLeftRight />
          </Button>
        </Tooltip>
        <Tooltip content="Hide file explorer (Ctrl+Shift+O)">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Hide file explorer"
            onClick={() => useDock.getState().hide("files")}
          >
            <X />
          </Button>
        </Tooltip>
      </div>
    </div>
  );

  let body;
  if (error) {
    body = <div className="p-4 text-[0.85rem] text-error">{error}</div>;
  } else if (!info || !fs) {
    body = (
      <div className="flex flex-1 items-center justify-center gap-2 text-[0.85rem] text-fg-2">
        <Loader2 className="size-4 animate-spin text-accent" /> Opening files…
      </div>
    );
  } else {
    const pane = (
      <FilePane
        fs={fs}
        compact
        label={`Remote · ${info.title}`}
        initialPath={info.home}
        transferLabel="Download"
        onTransfer={download}
        onDropOsFiles={(items, destDir) => {
          // Files dragged out of this panel and dropped back on it: nothing to do.
          if (draggingOut.current) return;
          uploadDropped(items, destDir, (paths, d) => start("upload", paths, d));
        }}
        onDragOut={os === "windows" ? dragOut : undefined}
        onOpenFile={(entry) =>
          useWorkspace.getState().openEditor({ sftpId: info.id, path: entry.path, name: entry.name })
        }
        onPermissions={setPermEntry}
        onProperties={setPropsEntry}
        onPathChange={(p) => (path.current = p)}
        goTo={follow ? cwd : null}
        refreshSignal={refresh}
        className="h-full"
      />
    );
    body = showTransfers ? (
      <PanelGroup direction="vertical" autoSaveId="nexterm-ssh-files-transfers" className="min-h-0 flex-1">
        <Panel id="files" order={1} minSize={30} defaultSize={70}>
          {pane}
        </Panel>
        <PanelResizeHandle className="h-1 bg-border transition-colors hover:bg-accent/60" />
        <Panel id="transfers" order={2} minSize={15} defaultSize={30}>
          <TransferPanel sftpId={info.id} compact className="h-full" />
        </Panel>
      </PanelGroup>
    ) : (
      <div className="min-h-0 flex-1">{pane}</div>
    );
  }

  return (
    <aside aria-label="SSH file explorer" className="flex h-full min-w-0 flex-col bg-main">
      {header}
      {follow && !cwd && info && !hintClosed && (
        <div className="flex items-start gap-2 border-b border-border bg-panel px-2 py-1.5 text-[0.78rem] text-fg-2">
          <span className="min-w-0 flex-1">
            To follow <code>cd</code>, the shell must report its folder. Many already do; otherwise NexTerm can type a
            one-line setup in this terminal (for this shell only).
          </span>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              api.terminalWrite(terminalId, CWD_SETUP_SNIPPET).catch(() => {});
              setHintClosed(true);
            }}
          >
            Set up
          </Button>
          <Button size="icon-sm" variant="ghost" aria-label="Dismiss" onClick={() => setHintClosed(true)}>
            <X />
          </Button>
        </div>
      )}
      {body}
      {dialog}
      <PermissionsDialog entry={permEntry} remote onApply={applyPermissions} onClose={() => setPermEntry(null)} />
      <PropertiesDialog entry={propsEntry} onClose={() => setPropsEntry(null)} />
    </aside>
  );
}
