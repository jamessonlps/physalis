import { m } from '@physalis/i18n';
import { ChevronRightIcon } from 'lucide-react';

import { Button } from '#components/button';
import { AppLink } from '#components/link';
import { Skeleton } from '#components/skeleton';
import { ActorAvatar } from '#domain/actor-avatar';
import { EmptyState } from '#domain/empty-state';
import { PlanStateBadge } from '#domain/plan-review';
import { PLAN_KIND_LABEL, type MutationPlan, type PlanState, type ScreenState } from '#lib/domain';
import { formatRelativeTime, formatTimeLeft } from '#lib/format';
import { effectivePlanState, planCounts } from '#lib/organize';
import { focusRing } from '#lib/styles';
import { Page } from '#patterns/page';
import { PageHeader } from '#patterns/page-header';
import { Section } from '#patterns/section';

import { cn } from 'cn';

export interface ApprovalsScreenProps {
  state: ScreenState;
  plans: MutationPlan[];
  /** Now (ISO 8601), for the validity and the "5 min ago". */
  now: string;
  onRetry?: () => void;
}

function summaryOf(plan: MutationPlan): string {
  const counts = planCounts(plan);
  return m.approvals.summary({ operations: counts.operations, tasks: counts.tasks });
}

function PlanRow({ plan, state, now }: { plan: MutationPlan; state: PlanState; now: string }) {
  const pending = state === 'pending';
  return (
    <li data-state={state} className="border-b border-border">
      <AppLink
        to={{ kind: 'approval', planId: plan.id }}
        className={cn(
          'group/plan flex flex-wrap items-center gap-x-4 gap-y-2 rounded-sm py-3 pr-2 pl-1 transition-colors duration-fast hover:bg-accent/40',
          focusRing,
        )}
      >
        <span className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2">
            <span className="min-w-0 text-base font-semibold text-foreground group-hover/plan:underline group-hover/plan:decoration-border group-hover/plan:underline-offset-4">
              {plan.title}
            </span>
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <ActorAvatar actor={plan.agent} size="xs" withTooltip={false} />
            <span>{m.approvals.agentLine({ name: plan.agent.name, kind: PLAN_KIND_LABEL[plan.kind], summary: summaryOf(plan) })}</span>
          </span>
          <span className="text-xs text-muted-foreground">
            {m.approvals.proposed({
              when: formatRelativeTime(plan.createdAt, now),
              left: pending ? formatTimeLeft(plan.expiresAt, now) : null,
            })}
          </span>
        </span>
        <PlanStateBadge state={state} />
        <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </AppLink>
    </li>
  );
}

function RowSkeletons() {
  return (
    <ul className="border-t border-border" aria-busy>
      {Array.from({ length: 4 }, (_, index) => (
        <li key={index} className="flex items-center gap-4 border-b border-border py-3">
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-3.5 w-2/3" />
            <Skeleton className="h-3.5 w-24" />
          </div>
          <Skeleton className="h-6 w-24" />
        </li>
      ))}
      <span className="sr-only">{m.approvals.loading}</span>
    </ul>
  );
}

export function ApprovalsScreen({ state, plans, now, onRetry }: ApprovalsScreenProps) {
  const rows = plans.map((plan) => ({ plan, state: effectivePlanState(plan, now) }));
  const byRecent = (a: { plan: MutationPlan }, b: { plan: MutationPlan }) =>
    a.plan.createdAt < b.plan.createdAt ? 1 : a.plan.createdAt > b.plan.createdAt ? -1 : 0;
  const pending = rows.filter((row) => row.state === 'pending').sort(byRecent);
  const history = rows.filter((row) => row.state !== 'pending').sort(byRecent);

  return (
    <Page
      busy={state === 'loading'}
      header={
        <PageHeader
          title={m.approvals.title}
          meta={state === 'ready' && pending.length > 0 ? m.approvals.awaitingCount({ count: pending.length }) : undefined}
          description={m.approvals.description}
        />
      }
    >
      {state === 'loading' ? <RowSkeletons /> : null}

      {state === 'error' ? (
        <EmptyState
          kind="error"
          title={m.approvals.errorTitle}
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

      {state === 'ready' && plans.length === 0 ? (
        <EmptyState
          kind="empty"
          title={m.approvals.emptyTitle}
          description={m.approvals.emptyDescription}
        />
      ) : null}

      {state === 'ready' && plans.length > 0 ? (
        <div className="flex flex-col gap-8">
          <Section title={m.approvals.pendingSection} count={pending.length}>
            {pending.length === 0 ? (
              <EmptyState kind="done" title={m.approvals.nothingWaitingTitle} description={m.approvals.nothingWaitingDescription} />
            ) : (
              <ul className="border-t border-border">
                {pending.map((row) => (
                  <PlanRow key={row.plan.id} plan={row.plan} state={row.state} now={now} />
                ))}
              </ul>
            )}
          </Section>
          {history.length > 0 ? (
            <Section title={m.approvals.historySection} count={history.length} collapsible defaultOpen>
              <ul className="border-t border-border">
                {history.map((row) => (
                  <PlanRow key={row.plan.id} plan={row.plan} state={row.state} now={now} />
                ))}
              </ul>
            </Section>
          ) : null}
        </div>
      ) : null}
    </Page>
  );
}
