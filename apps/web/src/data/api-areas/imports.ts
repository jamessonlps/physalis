import type { GetLatestImportOutput } from '@physalis/contracts';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';

import { fetchLatestImport, requestFailedRetry, requestNoteRetry } from '../../api/endpoints/imports';
import { toObsidianImport } from '../../api/mappers/imports';
import { summarizeRetryAll } from '../../api/presenters/imports';
import { importKeys } from '../../api/query-keys/imports';
import { IMPORT_POLL, importRefetchMs, retryAndWait, type RetryDeps } from '../../api/workflows/imports';
import type { DataHooks, ImportActions } from '../hook-types';
import { api } from '../source';
import { combine, useActiveWorkspaceId, useHierarchyQuery } from './shared';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export const importHooks: Pick<DataHooks, 'useObsidianImport' | 'useImportActions'> = {
  useObsidianImport: () => {
    const workspaceId = useActiveWorkspaceId();
    const hierarchy = useHierarchyQuery();
    const latest = useQuery({
      queryKey: importKeys.latest(workspaceId ?? ''),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchLatestImport(api, workspaceId, signal),
      refetchInterval: (query) => importRefetchMs(query.state.data),
      ...IMPORT_POLL,
    });
    return useMemo(
      () =>
        combine([latest, hierarchy], () => {
          const job = latest.data?.job ?? null;
          return job === null || hierarchy.data === undefined ? null : toObsidianImport(job, hierarchy.data);
        }),
      [latest, hierarchy],
    );
  },
  useImportActions: () => {
    const workspaceId = useActiveWorkspaceId();
    const queryClient = useQueryClient();
    return useMemo((): ImportActions => {
      const deps = (workspace: string): RetryDeps => ({
        request: (target) => (target.noteId === null ? requestFailedRetry(api, workspace, target.importId) : requestNoteRetry(api, workspace, target.noteId)),
        reread: async () => {
          const output = await fetchLatestImport(api, workspace);
          queryClient.setQueryData(importKeys.latest(workspace), output);
          return output;
        },
        wait: sleep,
        now: () => Date.now(),
      });
      const run = async (noteId: string | null) => {
        if (workspaceId === null) return null;
        try {
          return await retryAndWait(deps(workspaceId), noteId);
        } catch {
          return null;
        } finally {
          await queryClient.invalidateQueries({ queryKey: importKeys.all(workspaceId) });
        }
      };
      return {
        retryNote: async (noteId) => {
          const result = await run(noteId);
          return result !== null && result.imported.includes(noteId) ? 'ok' : 'failed';
        },
        retryFailed: async () => {
          const cached = workspaceId === null ? undefined : queryClient.getQueryData<GetLatestImportOutput>(importKeys.latest(workspaceId));
          const knownFailed = cached?.job?.notes.filter((note) => note.status === 'failed').length ?? 0;
          return summarizeRetryAll(await run(null), knownFailed);
        },
      };
    }, [workspaceId, queryClient]);
  },
};
