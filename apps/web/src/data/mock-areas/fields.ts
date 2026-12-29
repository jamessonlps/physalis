import type { CustomFieldDef, CustomFieldUsage } from '@physalis/ui';
import { useMemo } from 'react';

import { fieldUsage } from './selectors/lists';
import { listFields } from './selectors/base';
import type { QueryResult, DataHooks } from '../hook-types';
import { useAppState, useSimulatedPending, failure, PENDING, success } from './shared';

function useFieldUsage(): QueryResult<CustomFieldUsage[]> {
  const state = useAppState();
  const pending = useSimulatedPending('fields', state.simulation.slow);
  const data = useMemo(() => fieldUsage(state), [state]);
  if (state.simulation.listError) return failure("Couldn't load fields.");
  return pending ? PENDING : success(data);
}

function useListFields(listId: string | undefined): CustomFieldDef[] {
  const state = useAppState();
  return useMemo(() => (listId === undefined ? [] : listFields(state, listId)), [state, listId]);
}

export const fieldHooks: Pick<DataHooks, 'useFieldUsage' | 'useListFields'> = { useFieldUsage, useListFields };
