import { m } from '@physalis/i18n';
import { toast } from '@physalis/ui';
import { useCallback } from 'react';

import { useFavoriteActions } from '../data/hooks';
import type { WriteFailureResult } from '../data/hook-types';
import { failureDescription } from './use-task-actions';

export function announceFavoriteFailure(failure: WriteFailureResult) {
  toast.error(m.tasks.favoriteNotSaved, {
    description: failure.reason === 'not-found' ? m.tasks.itemGone : failureDescription(failure.traceId),
  });
}

export function useListFavoriteToggle(listId: string): (favorite: boolean) => void {
  const { setList } = useFavoriteActions();
  return useCallback(
    (favorite: boolean) => {
      void setList(listId, favorite).then((result) => {
        if (!result.ok) announceFavoriteFailure(result);
      });
    },
    [setList, listId],
  );
}
