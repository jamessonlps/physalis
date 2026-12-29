import type { Recurrence } from '@physalis/ui';
import { useMutation } from '@tanstack/react-query';
import { useMemo } from 'react';

import { setTaskRecurrence } from '../../api/workflows/recurrence';
import { keysAffectedByRecurrenceWrite } from '../../api/query-keys/recurrence';
import type { ContentMutations, WriteResult } from '../hook-types';
import { api } from '../source';
import { failureOf, requireWorkspace, useActiveWorkspaceId, useInvalidate } from './shared';

export function useRecurrenceMutations(): Pick<ContentMutations, 'setRecurrence'> {
  const workspaceId = useActiveWorkspaceId();
  const invalidate = useInvalidate(keysAffectedByRecurrenceWrite);
  const { mutateAsync: save } = useMutation({
    mutationFn: (input: { taskId: string; recurrence: Recurrence | null }) =>
      setTaskRecurrence(api, requireWorkspace(workspaceId), input.taskId, input.recurrence),
    onSettled: invalidate,
  });
  return useMemo(
    () => ({
      setRecurrence: async (taskId: string, recurrence: Recurrence | null): Promise<WriteResult> => {
        try {
          await save({ taskId, recurrence });
          return { ok: true };
        } catch (error) {
          return failureOf(error);
        }
      },
    }),
    [save],
  );
}
