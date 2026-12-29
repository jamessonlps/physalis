import { m } from '@physalis/i18n';
import { Button } from '#components/button';
import { AppLink } from '#components/link';
import { Skeleton } from '#components/skeleton';
import { EmptyState } from '#domain/empty-state';
import { PlanReview } from '#domain/plan-review';
import type { MutationPlan, ScreenState } from '#lib/domain';
import { Page } from '#patterns/page';
import { PageHeader } from '#patterns/page-header';

export interface PlanScreenProps {
  state: ScreenState | 'not-found';
  /** Required when state is ready. */
  plan?: MutationPlan | null;
  /** Id requested in the URL, for the error messages. */
  requestedId?: string;
  /** Now (ISO 8601): decides whether the plan is still valid. */
  now: string;
  /** Decision in progress. */
  deciding?: 'approve' | 'reject' | null;
  onApprove: () => void;
  onReject: () => void;
  onRetry?: () => void;
}

export function PlanScreen({ state, plan = null, requestedId, now, deciding = null, onApprove, onReject, onRetry }: PlanScreenProps) {
  return (
    <Page
      width="content"
      busy={state === 'loading'}
      header={
        <PageHeader
          title={m.approvals.agentPlanTitle}
          breadcrumb={[{ label: m.approvals.title, to: { kind: 'approvals' } }]}
        />
      }
    >
      {state === 'loading' ? (
        <div className="flex flex-col gap-4" aria-busy>
          <Skeleton className="h-7 w-2/3" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
          <span className="sr-only">{m.approvals.planLoading}</span>
        </div>
      ) : null}

      {state === 'error' ? (
        <EmptyState
          kind="error"
          title={m.approvals.planErrorTitle}
          description={m.approvals.errorDescription}
          action={
            onRetry ? (
              <Button variant="outline" onClick={onRetry}>
                {m.common.tryAgain}
              </Button>
            ) : null
          }
        />
      ) : null}

      {state === 'not-found' ? (
        <EmptyState
          kind="no-results"
          title={requestedId ? m.approvals.planMissingTitle({ id: requestedId }) : m.approvals.planNotFoundTitle}
          description={m.approvals.planNotFoundDescription}
          action={
            <Button asChild variant="outline">
              <AppLink to={{ kind: 'approvals' }}>{m.approvals.goToApprovals}</AppLink>
            </Button>
          }
        />
      ) : null}

      {state === 'ready' && plan ? (
        <PlanReview
          plan={plan}
          now={now}
          deciding={deciding}
          onApprove={onApprove}
          onReject={onReject}
        />
      ) : null}
    </Page>
  );
}
