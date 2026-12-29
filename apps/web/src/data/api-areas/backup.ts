import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

import { fetchBackupFolders, fetchBackupOverview, requestDestinationValidation, toDestinationInput, updateBackupDestination } from '../../api/endpoints/backup';
import { backupSaveFailureOf } from '../../api/presenters/backup';
import { backupRefetchInterval } from '../../api/workflows/backup';
import { keysAffectedByBackupWrite, queryKeys } from '../../api/query-keys/index';
import type { BackupActions, BackupSaveResult, DataHooks, WriteResult } from '../hook-types';
import { useFolderBrowser } from '../folder-browser';
import { routeWriteError } from '../query-client';
import { api } from '../source';
import { failureOf, PENDING, requireWorkspace, success, useActiveWorkspaceId, useInvalidate } from './shared';

export const backupHooks: Pick<DataHooks, 'useBackup' | 'useBackupActions' | 'useBackupFolders'> = {
  useBackup: () => {
    const workspaceId = useActiveWorkspaceId();
    const backup = useQuery({
      queryKey: queryKeys.backup(workspaceId ?? ''),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchBackupOverview(api, workspaceId, signal),
      refetchInterval: (query) => backupRefetchInterval(query.state.data),
      meta: { routeOnError: false },
    });
    if (backup.data !== undefined) return success(backup.data);
    return backup.status === 'error' ? { status: 'error', data: undefined, error: backup.error } : PENDING;
  },
  useBackupActions: () => {
    const workspaceId = useActiveWorkspaceId();
    const invalidate = useInvalidate(keysAffectedByBackupWrite);
    const { mutateAsync: save, reset: forgetRequest } = useMutation({
      gcTime: 0,
      mutationFn: (input: Parameters<BackupActions['saveDestination']>[0]) =>
        updateBackupDestination(api, requireWorkspace(workspaceId), toDestinationInput(input)),
      onSettled: invalidate,
    });
    const { mutateAsync: validate } = useMutation({
      mutationFn: () => requestDestinationValidation(api, requireWorkspace(workspaceId)),
      onSettled: invalidate,
    });
    return useMemo<BackupActions>(
      () => ({
        saveDestination: async (input): Promise<BackupSaveResult> => {
          try {
            await save(input);
            forgetRequest();
            return { ok: true };
          } catch (error) {
            forgetRequest();
            return { ok: false, ...backupSaveFailureOf(error) };
          }
        },
        requestValidation: async (): Promise<WriteResult> => {
          try {
            await validate();
            return { ok: true };
          } catch (error) {
            return failureOf(error);
          }
        },
      }),
      [save, forgetRequest, validate],
    );
  },
  useBackupFolders: () => {
    const workspaceId = useActiveWorkspaceId();
    const queryClient = useQueryClient();
    const load = useCallback(
      (path: string, signal: AbortSignal) => fetchBackupFolders(api, requireWorkspace(workspaceId), path, signal),
      [workspaceId],
    );
    const leave = useCallback(
      (error: unknown) => {
        routeWriteError(queryClient, error);
      },
      [queryClient],
    );
    return useFolderBrowser(load, leave);
  },
};
