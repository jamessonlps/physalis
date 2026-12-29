import type { MutationPlan } from '@physalis/ui';
import { useMemo } from 'react';

import { pendingPlanCount, plansOf } from './selectors/organize';
import type { QueryResult, DataHooks } from '../hook-types';
import { useAppState, useSimulatedPending, failure, PENDING, success } from './shared';

function usePlans(): QueryResult<MutationPlan[]> {
  const state = useAppState();
  const pending = useSimulatedPending('approvals', state.simulation.slow);
  const data = useMemo(() => plansOf(state), [state]);
  if (state.simulation.listError) return failure("Approvals didn't load.");
  return pending ? PENDING : success(data);
}

function usePlan(planId: string): QueryResult<MutationPlan | null> {
  const state = useAppState();
  const pending = useSimulatedPending(`plan:${planId}`, state.simulation.slow);
  const data = useMemo(() => plansOf(state).find((plan) => plan.id === planId) ?? null, [state, planId]);
  if (state.simulation.listError) return failure("The plan didn't load.");
  return pending ? PENDING : success(data);
}

function usePendingPlans(): number {
  const state = useAppState();
  return pendingPlanCount(state);
}

export const planHooks: Pick<DataHooks, 'usePlans' | 'usePlan' | 'usePendingPlans'> = { usePlans, usePlan, usePendingPlans };
