import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { errorMessage } from "@/lib/errors";
import type { ActivityFilter, BulkSessionUpdate, CredentialInput, SessionInput, SnippetInput } from "@/types";

export const qk = {
  sessions: ["sessions"] as const,
  folders: ["folders"] as const,
  tags: ["tags"] as const,
  credentials: ["credentials"] as const,
  stats: ["dashboard-stats"] as const,
  recent: ["recent-sessions"] as const,
  history: (q: unknown) => ["history", q] as const,
  knownHosts: ["known-hosts"] as const,
  shells: ["shells"] as const,
  appInfo: ["app-info"] as const,
  vault: ["vault-info"] as const,
  sshKeys: ["ssh-keys"] as const,
  tunnels: ["tunnels"] as const,
  macros: ["macros"] as const,
  snippets: ["snippets"] as const,
  activity: (f: unknown) => ["activity", f] as const,
};

export const useSessions = () => useQuery({ queryKey: qk.sessions, queryFn: api.listSessions });
export const useFolders = () => useQuery({ queryKey: qk.folders, queryFn: api.listFolders });
export const useTags = () => useQuery({ queryKey: qk.tags, queryFn: api.listTags });
export const useCredentials = () => useQuery({ queryKey: qk.credentials, queryFn: api.listCredentials });
export const useShells = () => useQuery({ queryKey: qk.shells, queryFn: api.listShells, staleTime: 60_000 });
export const useAppInfo = () => useQuery({ queryKey: qk.appInfo, queryFn: api.appInfo, staleTime: Infinity });
export const useSshKeys = () => useQuery({ queryKey: qk.sshKeys, queryFn: api.listSshKeys });
export const useTunnels = () => useQuery({ queryKey: qk.tunnels, queryFn: api.listTunnels });
export const useMacros = () => useQuery({ queryKey: qk.macros, queryFn: api.listMacros });
export const useSnippets = () => useQuery({ queryKey: qk.snippets, queryFn: api.listSnippets });
export const useVaultInfo = () => useQuery({ queryKey: qk.vault, queryFn: api.vaultInfo, staleTime: Infinity });

/** Audit-log entries matching `filter` (category set, session, text, date range). */
export const useActivity = (filter: ActivityFilter) =>
  useQuery({ queryKey: qk.activity(filter), queryFn: () => api.listActivity(filter) });

/** Invalidates everything derived from sessions/folders. */
export function useInvalidateSessions() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: qk.sessions });
    qc.invalidateQueries({ queryKey: qk.folders });
    qc.invalidateQueries({ queryKey: qk.tags });
    qc.invalidateQueries({ queryKey: qk.stats });
    qc.invalidateQueries({ queryKey: qk.recent });
  };
}

function useAction<A>(fn: (a: A) => Promise<unknown>, success?: string) {
  const invalidate = useInvalidateSessions();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      invalidate();
      if (success) toast.success(success);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

export const useCreateSession = () => useAction((i: SessionInput) => api.createSession(i));
export const useUpdateSession = () => useAction(({ id, input }: { id: string; input: SessionInput }) => api.updateSession(id, input));
export const useDeleteSessions = () => useAction((ids: string[]) => api.deleteSessions(ids));
export const useDuplicateSession = () => useAction((id: string) => api.duplicateSession(id), "Session duplicated");
export const useToggleFavorite = () =>
  useAction(({ id, favorite }: { id: string; favorite: boolean }) => api.setSessionFavorite(id, favorite));
export const useMoveSessions = () =>
  useAction(({ ids, folderId }: { ids: string[]; folderId: string | null }) => api.moveSessions(ids, folderId));
export const useBulkUpdate = () =>
  useAction(({ ids, update }: { ids: string[]; update: BulkSessionUpdate }) => api.bulkUpdateSessions(ids, update), "Sessions updated");
export const useCreateFolder = () =>
  useAction(({ name, parentId }: { name: string; parentId: string | null }) => api.createFolder(name, parentId));
export const useRenameFolder = () => useAction(({ id, name }: { id: string; name: string }) => api.renameFolder(id, name));
export const useMoveFolder = () =>
  useAction(({ id, parentId }: { id: string; parentId: string | null }) => api.moveFolder(id, parentId));
export const useDeleteFolder = () => useAction((id: string) => api.deleteFolder(id), "Folder deleted");

export function useCredentialMutations() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: qk.credentials });
  const onError = (e: unknown) => toast.error(errorMessage(e));
  return {
    create: useMutation({ mutationFn: (i: CredentialInput) => api.createCredential(i), onSuccess: done, onError }),
    update: useMutation({
      mutationFn: ({ id, input }: { id: string; input: CredentialInput }) => api.updateCredential(id, input),
      onSuccess: done,
      onError,
    }),
    remove: useMutation({ mutationFn: (id: string) => api.deleteCredential(id), onSuccess: done, onError }),
  };
}

export function useSnippetMutations() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: qk.snippets });
  const onError = (e: unknown) => toast.error(errorMessage(e));
  return {
    create: useMutation({ mutationFn: (i: SnippetInput) => api.createSnippet(i), onSuccess: done, onError }),
    update: useMutation({
      mutationFn: ({ id, input }: { id: string; input: SnippetInput }) => api.updateSnippet(id, input),
      onSuccess: done,
      onError,
    }),
    remove: useMutation({ mutationFn: (id: string) => api.deleteSnippet(id), onSuccess: done, onError }),
  };
}
