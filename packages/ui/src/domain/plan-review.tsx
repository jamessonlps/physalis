import { m } from '@physalis/i18n';
import { cn } from 'cn';
import {
  ArchiveIcon,
  ArrowRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  ClockIcon,
  FolderInputIcon,
  GitMergeIcon,
  HourglassIcon,
  PencilLineIcon,
  XCircleIcon,
  type LucideIcon,
} from 'lucide-react';
import type { ComponentProps } from 'react';

import { Button } from '#components/button';
import {
  PLAN_KIND_LABEL,
  PLAN_OPERATION_LABEL,
  PLAN_STATE_LABEL,
  type MutationPlan,
  type PlanFieldChange,
  type PlanOperation,
  type PlanOperationKind,
  type PlanState,
} from '#lib/domain';
import { RichMessage } from '#components/rich-message';
import { formatDateTime, formatTimeLeft } from '#lib/format';
import { effectivePlanState, planCounts } from '#lib/organize';

import { ActorAvatar } from './actor-avatar';
import { RefChip } from './ref-chip';

const STATE_STYLE: Record<PlanState, { icon: LucideIcon; tone: string }> = {
  pending: { icon: HourglassIcon, tone: 'bg-primary/10 text-primary' },
  applied: { icon: CircleCheckIcon, tone: 'bg-success/14 text-success' },
  rejected: { icon: XCircleIcon, tone: 'bg-secondary text-secondary-foreground' },
  expired: { icon: ClockIcon, tone: 'bg-secondary text-secondary-foreground' },
  conflict: { icon: GitMergeIcon, tone: 'bg-warning/16 text-foreground' },
  failed: { icon: CircleAlertIcon, tone: 'bg-destructive/12 text-destructive' },
};

function PlanStateBadge({ state, className, ...props }: ComponentProps<'span'> & { state: PlanState }) {
  const { icon: Icon, tone } = STATE_STYLE[state];
  return (
    <span
      data-slot="plan-state-badge"
      data-state={state}
      className={cn('inline-flex h-6 shrink-0 items-center gap-1.5 rounded-sm px-2 text-sm font-semibold whitespace-nowrap', tone, className)}
      {...props}
    >
      <Icon aria-hidden className="size-4" />
      {PLAN_STATE_LABEL[state]}
    </span>
  );
}

const OPERATION_ICON: Record<PlanOperationKind, LucideIcon> = {
  move: FolderInputIcon,
  archive: ArchiveIcon,
  update: PencilLineIcon,
};

function DiffRow({ change }: { change: PlanFieldChange }) {
  return (
    <div className="flex flex-col gap-1 py-1.5 @xl:flex-row @xl:items-center @xl:gap-2">
      <dt className="text-sm text-muted-foreground @xl:w-32 @xl:shrink-0">{change.field}</dt>
      <dd className="flex min-w-0 items-center gap-1.5 @xl:flex-1 rounded-sm bg-diff-removed-subtle px-2 py-0.5 text-sm text-diff-removed-foreground">
        <span aria-label={m.approvals.before} className="font-bold text-diff-removed">
          −
        </span>
        <span className={cn('min-w-0 break-words', change.before === null && 'italic')}>{change.before ?? m.approvals.emptyValue}</span>
      </dd>
      <ArrowRightIcon aria-hidden className="hidden size-4 shrink-0 text-muted-foreground @xl:block" />
      <dd className="flex min-w-0 items-center gap-1.5 @xl:flex-1 rounded-sm bg-diff-added-subtle px-2 py-0.5 text-sm text-diff-added-foreground">
        <span aria-label={m.approvals.after} className="font-bold text-diff-added">
          +
        </span>
        <span className={cn('min-w-0 break-words', change.after === null && 'italic')}>{change.after ?? m.approvals.emptyValue}</span>
      </dd>
    </div>
  );
}

function ConflictNote({ conflict }: { conflict: NonNullable<PlanOperation['conflict']> }) {
  return (
    <p role="note" className="flex items-start gap-2 rounded-md border border-warning/50 bg-warning/10 px-2.5 py-1.5 text-sm">
      <GitMergeIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
      <span>
        <RichMessage
          text={m.approvals.conflictNote}
          marks={{
            who: () => <span className="font-semibold">{conflict.actor.name}</span>,
            when: () => formatDateTime(conflict.at),
          }}
        />{' '}
        {conflict.detail}
      </span>
    </p>
  );
}

function OperationItem({ operation, index }: { operation: PlanOperation; index: number }) {
  const Icon = OPERATION_ICON[operation.kind];
  return (
    <li data-slot="plan-operation" data-kind={operation.kind} className="flex flex-col gap-1 border-b border-border py-3 last:border-b-0">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
        <span className="flex h-6 shrink-0 items-center gap-1 rounded-sm bg-secondary px-1.5 text-xs font-semibold text-secondary-foreground">
          <Icon aria-hidden className="size-3.5" />
          <span className="sr-only">{m.approvals.operationNumber({ index: index + 1 })}</span>
          {PLAN_OPERATION_LABEL[operation.kind]}
        </span>
        <RefChip code={operation.ref} />
        <span className="min-w-0 flex-1 basis-48 truncate text-base font-semibold">{operation.title}</span>
        <span className="text-xs text-muted-foreground tabular-nums">{m.approvals.revisionNumber({ revision: operation.expectedRevision })}</span>
      </div>
      {operation.changes.length > 0 ? (
        <dl className="flex flex-col pl-0 @xl:pl-1">
          {operation.changes.map((change) => (
            <DiffRow key={change.field} change={change} />
          ))}
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">{m.approvals.archiveNoFields}</p>
      )}
      {operation.conflict ? <ConflictNote conflict={operation.conflict} /> : null}
    </li>
  );
}

function stateNote(plan: MutationPlan, state: PlanState): { title: string; text: string; tone: string } | null {
  const when = plan.decidedAt ? formatDateTime(plan.decidedAt) : null;
  switch (state) {
    case 'applied':
      return {
        title: m.approvals.appliedTitle,
        text: m.approvals.appliedText({
          who: plan.decidedBy?.name ?? m.approvals.you,
          when,
          outcome: plan.outcome ?? m.approvals.allOperationsApplied,
        }),
        tone: 'border-success/40 bg-success/10',
      };
    case 'rejected':
      return {
        title: m.approvals.rejectedTitle,
        text: m.approvals.rejectedText({ who: plan.decidedBy?.name ?? m.approvals.you, when }),
        tone: 'border-border bg-muted',
      };
    case 'expired':
      return {
        title: m.approvals.expiredTitle,
        text: m.approvals.expiredText({ when: formatDateTime(plan.expiresAt) }),
        tone: 'border-border bg-muted',
      };
    case 'conflict':
      return {
        title: m.approvals.conflictTitle,
        text: plan.outcome ?? m.approvals.conflictFallback,
        tone: 'border-warning/60 bg-warning/12',
      };
    case 'failed':
      return {
        title: m.approvals.failedTitle,
        text: plan.outcome ?? m.approvals.failedFallback,
        tone: 'border-destructive/40 bg-destructive/8',
      };
    case 'pending':
      return null;
  }
}

interface PlanReviewProps extends ComponentProps<'section'> {
  plan: MutationPlan;
  /** Current instant (ISO), for the validity. */
  now: string;
  /** Decision in progress: the matching button shows a loading state and both lock. */
  deciding?: 'approve' | 'reject' | null;
  onApprove?: () => void;
  onReject?: () => void;
  /** Try to apply again, when the plan failed to be applied. */
  onRetry?: () => void;
}

function PlanReview({ plan, now, deciding = null, onApprove, onReject, onRetry, className, ...props }: PlanReviewProps) {
  const state = effectivePlanState(plan, now);
  const counts = planCounts(plan);
  const note = stateNote(plan, state);
  const canDecide = state === 'pending';
  const left = formatTimeLeft(plan.expiresAt, now);

  return (
    <section data-slot="plan-review" data-state={state} aria-label={m.approvals.planAria({ title: plan.title })} className={cn('@container flex flex-col gap-5', className)} {...props}>
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
          <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
            <p className="text-sm text-muted-foreground">{PLAN_KIND_LABEL[plan.kind]}</p>
            <h2 className="text-xl font-bold text-balance">{plan.title}</h2>
          </div>
          <PlanStateBadge state={state} />
        </div>
        <dl className="flex flex-col gap-1 text-sm">
          <div className="flex gap-x-4">
          <dt className="w-24 shrink-0 text-muted-foreground">{m.approvals.proposedBy}</dt>
          <dd className="flex min-w-0 flex-wrap items-center gap-x-2">
            <ActorAvatar actor={plan.agent} size="xs" withTooltip={false} />
            <span className="font-semibold">{plan.agent.name}</span>
            <span className="text-muted-foreground">{m.approvals.agentConnection({ session: plan.session })}</span>
          </dd>
          </div>
          <div className="flex gap-x-4">
          <dt className="w-24 shrink-0 text-muted-foreground">{m.approvals.created}</dt>
          <dd>{formatDateTime(plan.createdAt)}</dd>
          </div>
          <div className="flex gap-x-4">
          <dt className="w-24 shrink-0 text-muted-foreground">{m.approvals.validity}</dt>
          <dd>
            {state === 'pending' ? (
              <RichMessage
                text={m.approvals.validityPending}
                marks={{
                  when: () => formatDateTime(plan.expiresAt),
                  left: () => left,
                  muted: (children) => <span className="text-muted-foreground">{children}</span>,
                }}
              />
            ) : (
              <span className={state === 'expired' ? 'font-semibold' : undefined}>
                {state === 'expired'
                  ? m.approvals.validityPassed({ when: formatDateTime(plan.expiresAt) })
                  : m.approvals.validityUntil({ when: formatDateTime(plan.expiresAt) })}
              </span>
            )}
          </dd>
          </div>
          <div className="flex gap-x-4">
          <dt className="w-24 shrink-0 text-muted-foreground">{m.approvals.fingerprint}</dt>
          <dd className="min-w-0">
            <code className="rounded-xs bg-muted px-1.5 py-0.5 font-mono text-xs break-all">{plan.hash}</code>
          </dd>
          </div>
        </dl>
        <ul aria-label={m.approvals.planSizeLabel} className="flex flex-wrap gap-2 text-sm">
          {[
            m.approvals.operationsCount({ count: counts.operations }),
            m.approvals.tasksCount({ count: counts.tasks }),
            m.approvals.changedFieldsCount({ count: counts.fields }),
            ...(counts.conflicts > 0 ? [m.approvals.conflictsCount({ count: counts.conflicts })] : []),
          ].map((text) => (
            <li key={text} className="rounded-sm border border-border px-2 py-0.5 font-semibold tabular-nums">
              {text}
            </li>
          ))}
        </ul>
      </header>

      {note ? (
        <div role="status" className={cn('flex flex-col gap-0.5 rounded-lg border p-3 text-sm', note.tone)}>
          <p className="font-bold">{note.title}</p>
          <p className="text-pretty">{note.text}</p>
        </div>
      ) : null}

      <div className="flex flex-col">
        <h3 className="border-b border-border pb-2 text-sm font-semibold text-muted-foreground">{m.approvals.operationsHeading}</h3>
        <ol>
          {plan.operations.map((operation, index) => (
            <OperationItem key={operation.id} operation={operation} index={index} />
          ))}
        </ol>
      </div>

      <footer className="flex flex-col gap-2 border-t border-border pt-4">
        {canDecide ? (
          <>
            <p className="text-sm text-muted-foreground text-pretty">
              {m.approvals.immutableNote}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" disabled={deciding !== null} loading={deciding === 'reject'} onClick={onReject}>
                {m.approvals.rejectPlan}
              </Button>
              <Button disabled={deciding !== null} loading={deciding === 'approve'} onClick={onApprove}>
                {m.approvals.approveAndApply}
              </Button>
            </div>
          </>
        ) : state === 'failed' && onRetry ? (
          <div className="flex justify-end">
            <Button variant="outline" onClick={onRetry}>
              {m.common.tryAgain}
            </Button>
          </div>
        ) : null}
      </footer>
    </section>
  );
}

export { PlanReview, PlanStateBadge, type PlanReviewProps };
