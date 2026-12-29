import { useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';

import { keysAffectedByChecklistWrite } from '../../api/query-keys/checklist';
import { applyChecklist, createChecklistQueue } from '../../api/workflows/checklists';
import type { ContentMutations } from '../hook-types';
import { api } from '../source';
import { requireWorkspace, useActiveWorkspaceId, useInvalidate } from './shared';

const queue = createChecklistQueue();

export function useChecklistMutations(): Pick<ContentMutations, 'applyChecklist'> {
  const workspaceId = useActiveWorkspaceId();
  const queryClient = useQueryClient();
  const invalidate = useInvalidate(keysAffectedByChecklistWrite);
  return useMemo(
    () => ({
      applyChecklist: (taskId, change) =>
        applyChecklist(
          {
            client: api,
            queryClient,
            queue,
            workspaceId: requireWorkspace(workspaceId),
            invalidate: () => {
              void invalidate();
            },
          },
          taskId,
          change,
        ),
    }),
    [queryClient, workspaceId, invalidate],
  );
}
