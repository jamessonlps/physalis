import { m } from '@physalis/i18n';
import { cn } from 'cn';
import {
  CalendarClockIcon,
  CalendarIcon,
  CircleDashedIcon,
  GitPullRequestIcon,
  PencilIcon,
  RepeatIcon,
  ShapesIcon,
  SignalIcon,
  TagIcon,
  TimerIcon,
  UserRoundIcon,
} from 'lucide-react';
import { useRef, useState } from 'react';

import { Button, buttonVariants } from '#components/button';
import { RichMessage } from '#components/rich-message';
import { Skeleton } from '#components/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/tooltip';
import { ActorAvatar, actorLabel } from '#domain/actor-avatar';
import { AssigneeLabel, AssigneePicker } from '#domain/assignee-picker';
import { PriorityBadge } from '#domain/priority-badge';
import { PullRequestChips } from '#domain/pull-request-chips';
import { PullRequestPicker } from '#domain/pull-request-picker';
import { RecurrencePicker } from '#domain/recurrence-picker';
import { StatusBadge } from '#domain/status-badge';
import { TagChips } from '#domain/tag-chip';
import { TagPicker } from '#domain/tag-picker';
import { DatePopover, EstimatePopover, PriorityMenu, StatusMenu, TaskTypeLabel, TypeMenu } from '#domain/task-fields';
import type { Actor, NewTagInput, Status, Tag, TaskDetail, TaskPatch, TaskPullRequestRow } from '#lib/domain';
import { EDIT_PULL_REQUESTS_LABEL, PULL_REQUESTS_ERROR, PULL_REQUESTS_TITLE, pullRequestsBody, splitPullRequestChips } from '#lib/pull-requests';
import { describeRecurrence } from '#lib/recurrence';
import { RETRY_LABEL } from '#lib/references';
import { dueTone, formatDate, formatDateTime, formatEstimate, formatRelativeTime } from '#lib/format';

import { Empty, Property, propertyButton } from './shared';

export interface TaskPullRequestsPropertyProps {
  state: 'loading' | 'ready' | 'error';
  items: TaskPullRequestRow[];
  now: string;
  onRetry?: () => void;
  onLink?: (url: string) => Promise<string | null>;
  onUnlink?: (id: string, label: string) => void;
}

export function TaskPullRequestsProperty({ state, items, now, onRetry, onLink, onUnlink }: TaskPullRequestsPropertyProps) {
  const body = pullRequestsBody(state, items.length);
  const editable = onLink !== undefined || onUnlink !== undefined;
  const [open, setOpen] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const hasItems = items.length > 0;
  const hasHidden = splitPullRequestChips(items).hidden.length > 0;

  let content;
  if (body === 'loading') {
    content = (
      <div aria-busy className="flex items-center">
        <Skeleton className="h-6 w-44" />
        <span className="sr-only">{m.tasks.loadingPullRequests}</span>
      </div>
    );
  } else if (body === 'error') {
    content = (
      <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <p className="text-muted-foreground">{PULL_REQUESTS_ERROR}</p>
        {onRetry ? (
          <Button variant="outline" size="xs" onClick={onRetry}>
            {RETRY_LABEL}
          </Button>
        ) : null}
      </div>
    );
  } else if (editable) {
    content = (
      <div ref={rowRef} className={cn('flex min-w-0 flex-1 items-start gap-1', hasItems && 'py-1.5 pl-1.5')}>
        <PullRequestChips
          items={items}
          now={now}
          moreRef={moreRef}
          onShowMore={() => {
            setOpen((isOpen) => !isOpen);
          }}
        />
        <Tooltip>
          <PullRequestPicker items={items} now={now} onLink={onLink} onUnlink={onUnlink} open={open} onOpenChange={setOpen} anchorRef={rowRef} toggleRef={moreRef}>
            <TooltipTrigger asChild>
              <button
                type="button"
                {...(hasItems ? { 'aria-label': EDIT_PULL_REQUESTS_LABEL } : {})}
                className={hasItems ? buttonVariants({ variant: 'ghost', size: 'icon-xs', className: 'text-muted-foreground' }) : propertyButton}
              >
                {hasItems ? <PencilIcon aria-hidden /> : <Empty />}
              </button>
            </TooltipTrigger>
          </PullRequestPicker>
          {hasItems ? <TooltipContent>{EDIT_PULL_REQUESTS_LABEL}</TooltipContent> : null}
        </Tooltip>
      </div>
    );
  } else if (hasItems) {
    content = (
      <div ref={rowRef} className="flex min-w-0 flex-1 items-start gap-1 py-1.5 pl-1.5">
        <PullRequestChips
          items={items}
          now={now}
          moreRef={moreRef}
          onShowMore={() => {
            setOpen((isOpen) => !isOpen);
          }}
        />
        {hasHidden ? (
          <PullRequestPicker items={items} now={now} open={open} onOpenChange={setOpen} anchorRef={rowRef} returnFocusRef={moreRef} toggleRef={moreRef} />
        ) : null}
      </div>
    );
  } else {
    content = <Empty />;
  }

  return (
    <Property
      icon={GitPullRequestIcon}
      label={PULL_REQUESTS_TITLE}
      className="min-w-0 @lg:col-span-2"
      slot="pull-requests-property"
      align={body === 'list' ? 'start' : 'center'}
    >
      {content}
    </Property>
  );
}

export interface TaskPropertiesProps {
  task: TaskDetail;
  statuses: Status[];
  assignees: Actor[];
  tags: Tag[];
  today: string;
  now: string;
  onChange?: ((patch: TaskPatch, baseRevision: number) => void) | undefined;
  change: (patch: TaskPatch, baseRevision: number) => void;
  onCreateTag?: ((input: NewTagInput) => void) | undefined;
  showRecurrence: boolean;
  showTags: boolean;
  pullRequests?: TaskPullRequestsPropertyProps | undefined;
}

export function TaskProperties({
  task,
  statuses,
  assignees,
  tags,
  today,
  now,
  onChange,
  change,
  onCreateTag,
  showRecurrence,
  showTags,
  pullRequests,
}: TaskPropertiesProps) {
  return (
    <dl className="grid gap-x-6 gap-y-0.5 @lg:grid-cols-2">
      <Property icon={CircleDashedIcon} label={m.tasks.status}>
        <StatusMenu
          statuses={statuses}
          value={task.status.id}
          disabled={!onChange}
          onSelect={(statusId) => {
            change({ statusId }, task.revision);
          }}
        >
          <button type="button" className={cn(propertyButton, 'px-1')}>
            <StatusBadge status={task.status} />
          </button>
        </StatusMenu>
      </Property>
      <Property icon={UserRoundIcon} label={m.tasks.assignee}>
        <AssigneePicker
          value={task.assignee}
          people={assignees}
          disabled={!onChange || assignees.length === 0}
          onChange={(assigneeId) => {
            onChange?.({ assigneeId }, task.revision);
          }}
        >
          <button type="button" className={propertyButton} disabled={!onChange || assignees.length === 0}>
            <AssigneeLabel actor={task.assignee} />
          </button>
        </AssigneePicker>
      </Property>
      <Property icon={SignalIcon} label={m.tasks.priority}>
        <PriorityMenu
          value={task.priority}
          disabled={!onChange}
          onSelect={(priority) => {
            onChange?.({ priority }, task.revision);
          }}
        >
          <button type="button" className={propertyButton}>
            <PriorityBadge priority={task.priority} />
          </button>
        </PriorityMenu>
      </Property>
      <Property icon={CalendarIcon} label={m.tasks.startDate}>
        <DatePopover
          label={m.tasks.startDate}
          value={task.startDate}
          today={today}
          onChange={(startDate) => {
            onChange?.({ startDate }, task.revision);
          }}
        >
          <button type="button" className={cn(propertyButton, 'tabular-nums')} disabled={!onChange}>
            {task.startDate ? formatDate(task.startDate) : <Empty />}
          </button>
        </DatePopover>
      </Property>
      <Property icon={CalendarClockIcon} label={m.tasks.dueDate}>
        <DatePopover
          label={m.tasks.dueDate}
          value={task.dueDate}
          today={today}
          onChange={(dueDate) => {
            onChange?.({ dueDate }, task.revision);
          }}
        >
          <button type="button" className={cn(propertyButton, 'tabular-nums')} disabled={!onChange}>
            {task.dueDate ? (
              <span
                className={cn(
                  dueTone(task.dueDate, today, task.status.group === 'closed') === 'overdue' &&
                    'font-semibold text-priority-urgent',
                )}
              >
                {formatDate(task.dueDate)}
                {dueTone(task.dueDate, today, task.status.group === 'closed') === 'overdue' ? (
                  <span className="sr-only">{m.tasks.overdueSuffix}</span>
                ) : null}
              </span>
            ) : (
              <Empty />
            )}
          </button>
        </DatePopover>
      </Property>
      <Property icon={TimerIcon} label={m.tasks.estimate}>
        <EstimatePopover
          value={task.estimateMinutes}
          onChange={(estimateMinutes) => {
            onChange?.({ estimateMinutes }, task.revision);
          }}
        >
          <button type="button" className={cn(propertyButton, 'tabular-nums')} disabled={!onChange}>
            {task.estimateMinutes === null ? <Empty /> : formatEstimate(task.estimateMinutes)}
          </button>
        </EstimatePopover>
      </Property>
      <Property icon={ShapesIcon} label={m.tasks.type}>
        <TypeMenu
          value={task.type}
          disabled={!onChange}
          onSelect={(type) => {
            onChange?.({ type }, task.revision);
          }}
        >
          <button type="button" className={propertyButton}>
            <TaskTypeLabel type={task.type} />
          </button>
        </TypeMenu>
      </Property>
      {showRecurrence ? (
        <Property icon={RepeatIcon} label={m.tasks.repeatProperty}>
          <RecurrencePicker
            value={task.recurrence}
            dueDate={task.dueDate}
            today={today}
            disabled={!onChange}
            onChange={(recurrence) => {
              onChange?.({ recurrence }, task.revision);
            }}
          >
            <button type="button" className={propertyButton} disabled={!onChange}>
              {task.recurrence ? describeRecurrence(task.recurrence) : <Empty>{m.tasks.doesNotRepeat}</Empty>}
            </button>
          </RecurrencePicker>
        </Property>
      ) : null}
      {showTags ? (
        <Property icon={TagIcon} label={m.tasks.tags} className="@lg:col-span-2">
          <TagPicker
            tags={tags}
            value={task.tags.map((tag) => tag.id)}
            disabled={!onChange}
            onChange={(tagIds) => {
              onChange?.({ tagIds }, task.revision);
            }}
            {...(onCreateTag && onChange ? { onCreate: onCreateTag } : {})}
          >
            <button type="button" className={propertyButton} disabled={!onChange}>
              {task.tags.length > 0 ? <TagChips tags={task.tags} max={4} /> : <Empty />}
            </button>
          </TagPicker>
        </Property>
      ) : null}
      {pullRequests ? <TaskPullRequestsProperty key={task.id} {...pullRequests} /> : null}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 pt-2 text-xs text-muted-foreground @lg:col-span-2">
        <span className="flex min-w-0 items-center gap-1.5">
          <ActorAvatar actor={task.createdBy} size="xs" />
          <span>
            <RichMessage
              text={m.tasks.createdBy}
              marks={{
                actor: () => <span className="font-semibold text-foreground">{actorLabel(task.createdBy)}</span>,
                time: () => (
                  <time dateTime={task.createdAt} title={formatDateTime(task.createdAt)}>
                    {formatRelativeTime(task.createdAt, now)}
                  </time>
                ),
              }}
            />
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-1.5">
          <ActorAvatar actor={task.updatedBy} size="xs" />
          <span>
            <RichMessage
              text={m.tasks.updatedBy}
              marks={{
                actor: () => (
                  <>
                    <span className="font-semibold text-foreground">{actorLabel(task.updatedBy)}</span>
                    {task.updatedBy.kind === 'agent' ? <span className="font-semibold text-actor-agent">{m.tasks.agentSuffix}</span> : null}
                  </>
                ),
                time: () => (
                  <time dateTime={task.updatedAt} title={formatDateTime(task.updatedAt)}>
                    {formatRelativeTime(task.updatedAt, now)}
                  </time>
                ),
              }}
            />
          </span>
        </span>
      </div>
    </dl>
  );
}
