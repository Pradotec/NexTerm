import { useCallback, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { errorMessage } from "@/lib/errors";
import { t } from "@/lib/i18n";
import { useSetting } from "@/stores/settings";
import type { ConflictPolicy, TransferDirection } from "@/types";
import { ConflictDialog } from "./dialogs";

/**
 * Starts transfers for one SFTP connection, asking what to do with files
 * that already exist at the destination (never overwrites silently).
 */
export function useTransferStarter(sftpId: string | null, onStarted?: () => void) {
  const [conflict, setConflict] = useState<{
    names: string[];
    resolve: (p: ConflictPolicy | null) => void;
  } | null>(null);
  const [verify] = useSetting("transfer.verifyChecksum");

  const start = useCallback(
    async (direction: TransferDirection, sources: string[], destDir: string): Promise<string[] | null> => {
      if (!sftpId || sources.length === 0) return null;
      try {
        const existing = await api.transferCheckConflicts(sftpId, direction, sources, destDir);
        let policy: ConflictPolicy = "skip";
        if (existing.length > 0) {
          const chosen = await new Promise<ConflictPolicy | null>((resolve) =>
            setConflict({ names: existing, resolve }),
          );
          if (!chosen) return null;
          policy = chosen;
        }
        const ids = await api.transferStart({
          sftpId,
          direction,
          sources,
          destDir,
          conflict: policy,
          verify,
        });
        onStarted?.();
        return ids;
      } catch (e) {
        toast.error(t("transfer.couldNotStart"), {
          description: errorMessage(e),
        });
        return null;
      }
    },
    [sftpId, onStarted, verify],
  );

  const dialog = (
    <ConflictDialog
      names={conflict?.names ?? null}
      onChoose={(p) => {
        conflict?.resolve(p);
        setConflict(null);
      }}
    />
  );

  return { start, dialog };
}
