import type { AdvancedFilterOptions, Status } from '@physalis/ui';
import { useMemo } from 'react';

import { useClock, useFilterAi, usePeople } from '../data/hooks';

export function useAdvancedFilterOptions(listId: string, statuses: Status[]): AdvancedFilterOptions {
  const { today } = useClock();
  const assignees = usePeople();
  const ai = useFilterAi(listId);
  return useMemo(() => ({ today, statuses, assignees, ai }), [today, statuses, assignees, ai]);
}
