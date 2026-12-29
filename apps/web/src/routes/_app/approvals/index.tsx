import { ApprovalsScreen } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';

import { screenStateOf, useClock, usePlans, useRetry } from '../../../data/hooks';

export const Route = createFileRoute('/_app/approvals/')({ component: ApprovalsRoute });

function ApprovalsRoute() {
  const plans = usePlans();
  const { now } = useClock();
  const retry = useRetry();
  return <ApprovalsScreen state={screenStateOf(plans)} plans={plans.data ?? []} now={now} onRetry={retry} />;
}
