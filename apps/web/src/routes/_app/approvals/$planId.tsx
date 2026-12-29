import { PlanScreen, type PlanScreenProps } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';

import { usePlanDecision } from '../../../containers/use-plan-decision';
import { useClock, usePlan, useRetry } from '../../../data/hooks';

export const Route = createFileRoute('/_app/approvals/$planId')({ component: PlanRoute });

function planState(status: 'pending' | 'error' | 'success', found: boolean): PlanScreenProps['state'] {
  if (status === 'pending') return 'loading';
  if (status === 'error') return 'error';
  return found ? 'ready' : 'not-found';
}

function PlanRoute() {
  const { planId } = Route.useParams();
  const plan = usePlan(planId);
  const { now } = useClock();
  const { deciding, approve, reject } = usePlanDecision(planId);
  const retry = useRetry();
  const current = plan.status === 'success' ? plan.data : null;

  return (
    <PlanScreen
      state={planState(plan.status, current !== null)}
      plan={current}
      requestedId={planId}
      now={now}
      deciding={deciding}
      onApprove={approve}
      onReject={reject}
      onRetry={retry}
    />
  );
}
