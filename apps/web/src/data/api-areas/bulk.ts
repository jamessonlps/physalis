import type { BulkChange } from '@physalis/ui';
import { useMutation } from '@tanstack/react-query';
import { useMemo } from 'react';

import { bulkUpdate, undoBulk, type BulkUndoStep } from '../../api/endpoints/bulk';
import { keysAffectedByBulkWrite } from '../../api/query-keys/bulk';
import type { OrganizeMutations } from '../hook-types';
import { api } from '../source';
import { requireWorkspace, useActiveWorkspaceId, useInvalidate } from './shared';

export function useBulkMutations(): Pick<OrganizeMutations, 'bulkChange' | 'undoBulkChange'> {
  const workspaceId = useActiveWorkspaceId();
  const invalidate = useInvalidate(keysAffectedByBulkWrite);
  const { mutateAsync: change } = useMutation({
    mutationFn: (variables: { items: { id: string; revision: number }[]; change: BulkChange }) =>
      bulkUpdate(api, requireWorkspace(workspaceId), variables.items, variables.change),
    onSettled: invalidate,
  });
  const { mutateAsync: undo } = useMutation({
    mutationFn: (steps: BulkUndoStep[]) => undoBulk(api, requireWorkspace(workspaceId), steps),
    onSettled: invalidate,
  });
  return useMemo(
    () => ({
      bulkChange: (items, bulk) => change({ items, change: bulk }),
      undoBulkChange: (steps) => undo(steps),
    }),
    [change, undo],
  );
}
