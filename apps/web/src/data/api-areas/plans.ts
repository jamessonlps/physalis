import { skipToken, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { fetchPendingPlanCount, fetchPlan, fetchPlansPage } from '../../api/endpoints/plans';
import { toMutationPlan } from '../../api/mappers/plans';
import { planKeys } from '../../api/query-keys/plans';
import { PENDING_PLANS_POLL, PLANS_POLL } from '../../api/workflows/plans';
import type { DataHooks } from '../hook-types';
import { api } from '../source';
import { combine, NONE, success, useActiveWorkspaceId, useTaskContext } from './shared';

export const planHooks: Pick<DataHooks, 'usePlans' | 'usePlan' | 'usePendingPlans'> = {
  usePlans: () => {
    const workspaceId = useActiveWorkspaceId();
    const { context, results } = useTaskContext();
    const found = useQuery({
      queryKey: planKeys.list(workspaceId ?? '', null),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchPlansPage(api, workspaceId, {}, signal),
      ...PLANS_POLL,
    });
    const plans = useMemo(() => (found.data && context ? found.data.items.map((plan) => toMutationPlan(plan, context)) : null), [found.data, context]);
    return plans === null ? combine([found, ...results], () => NONE) : success(plans);
  },
  usePlan: (planId) => {
    const workspaceId = useActiveWorkspaceId();
    const { context, results } = useTaskContext();
    const found = useQuery({
      queryKey: planKeys.detail(workspaceId ?? '', planId),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchPlan(api, workspaceId, planId, signal),
      ...PLANS_POLL,
    });
    const plan = useMemo(() => {
      if (found.data === undefined || !context) return undefined;
      return found.data === null ? null : toMutationPlan(found.data, context);
    }, [found.data, context]);
    return plan === undefined ? combine([found, ...results], () => null) : success(plan);
  },
  usePendingPlans: () => {
    const workspaceId = useActiveWorkspaceId();
    const found = useQuery({
      queryKey: planKeys.pendingCount(workspaceId ?? ''),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchPendingPlanCount(api, workspaceId, signal),
      ...PENDING_PLANS_POLL,
    });
    return found.data ?? 0;
  },
};
