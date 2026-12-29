import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CalendarIcon, GitBranchIcon, ListChecksIcon, TimerIcon } from 'lucide-react';
import type { ComponentProps } from 'react';

import { Skeleton } from '#components/skeleton';
import { PRIORITY_LABEL, TASK_TYPE_LABEL, type CustomFieldDef, type TaskSummary } from '#lib/domain';
import { dueTone, formatEstimate, formatShortDate, type DueTone } from '#lib/format';

import { ActorAvatar, actorDescription, actorLabel } from './actor-avatar';
import { BlockedMark } from './blocked-mark';
import { CustomFieldDisplay } from './custom-field-value';
import { PriorityGlyph } from './priority-badge';
import { RefChip } from './ref-chip';
import { TagChips } from './tag-chip';
import { TaskActionsMenu } from './task-actions-menu';
import { TaskTypeIcon } from './task-fields';

type BoardCardState = 'idle' | 'placeholder' | 'overlay';

const DUE_TEXT: Record<DueTone, string> = {
  overdue: 'font-semibold text-priority-urgent',
  today: 'font-semibold text-primary',
  soon: 'text-foreground',
  later: 'text-muted-foreground',
};

interface BoardCardProps extends Omit<ComponentProps<'div'>, 'onClick'> {
  task: TaskSummary;
  today: string;
  /** Custom fields the card shows; the ones the task did not fill are left out. */
  fields?: CustomFieldDef[];
  selected?: boolean;
  /**
   * idle: normal card; placeholder: origin place during the drag;
   * overlay: copy that follows the pointer.
   */
  state?: BoardCardState;
  onOpen: (ref: string) => void;
  /**
   * Asks to move the task to the "Trash": the card gets the "More actions" menu with "Delete" (the dialog belongs to
   * the caller). Without it, there is no menu.
   */
  onDelete?: () => void;
  /** "More actions" menu open on mount (for stories). */
  defaultMenuOpen?: boolean;
}

function BoardCard({
  task,
  today,
  fields = [],
  selected = false,
  state = 'idle',
  onOpen,
  onDelete,
  defaultMenuOpen = false,
  className,
  ...props
}: BoardCardProps) {
  const closed = task.status.group === 'closed';
  const filledFields = fields.filter((field) => {
    const value = task.fields[field.id];
    return value !== undefined && value !== null && value !== '';
  });

  return (
    <div
      data-slot="board-card"
      data-state={state}
      data-selected={selected || undefined}
      aria-label={`${task.ref}: ${task.title}`}
      onClick={() => {
        onOpen(task.ref);
      }}
      className={cn(
        'group/card relative flex cursor-pointer flex-col gap-2 rounded-lg border border-border bg-card p-2.5 text-left shadow-xs select-none',
        'transition duration-fast ease-standard hover:border-input hover:shadow-sm',
        'outline-none focus-visible:ring-3 focus-visible:ring-ring/40',
        'data-[selected]:border-primary/60 data-[selected]:ring-1 data-[selected]:ring-primary/30',
        'data-[state=placeholder]:border-dashed data-[state=placeholder]:border-input data-[state=placeholder]:bg-transparent data-[state=placeholder]:shadow-none data-[state=placeholder]:*:opacity-0',
        'data-[state=overlay]:cursor-grabbing data-[state=overlay]:border-input data-[state=overlay]:shadow-lg data-[state=overlay]:-rotate-1',
        className,
      )}
      {...props}
    >
      <div className="flex items-center gap-2">
        <RefChip code={task.ref} />
        <span className="flex-1" />
        {onDelete ? (
          <TaskActionsMenu
            taskRef={task.ref}
            onOpen={() => {
              onOpen(task.ref);
            }}
            onDelete={onDelete}
            defaultOpen={defaultMenuOpen}
            className="-my-1 opacity-0 transition-opacity duration-fast group-hover/card:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100"
          />
        ) : null}
        <ActorAvatar actor={task.updatedBy} size="xs" withTooltip={false} />
      </div>

      <p
        className={cn(
          'line-clamp-3 text-base leading-snug font-semibold text-foreground',
          closed && 'text-muted-foreground line-through decoration-muted-foreground/50',
        )}
      >
        {task.title}
      </p>

      {task.tags.length > 0 ? <TagChips tags={task.tags} max={3} className="flex-wrap" /> : null}

      {filledFields.length > 0 ? (
        <dl className="flex flex-col gap-1">
          {filledFields.map((field) => (
            <div key={field.id} className="flex min-h-5 items-center gap-2 text-xs">
              <dt className="w-20 shrink-0 truncate text-muted-foreground" title={field.name}>
                {field.name}
              </dt>
              <dd className="flex min-w-0 flex-1 items-center text-foreground">
                <CustomFieldDisplay field={field} value={task.fields[field.id] ?? null} today={today} variant="card" />
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1" title={m.lists.priorityAria({ priority: PRIORITY_LABEL[task.priority] })}>
          <PriorityGlyph priority={task.priority} className="size-3.5" />
          {task.priority === 'none' ? null : (
            <span className="font-semibold text-foreground">{PRIORITY_LABEL[task.priority]}</span>
          )}
        </span>
        {task.dueDate !== null ? (
          <span className={cn('inline-flex items-center gap-1 tabular-nums', DUE_TEXT[dueTone(task.dueDate, today, closed)])}>
            <CalendarIcon aria-hidden className="size-3.5" />
            {formatShortDate(task.dueDate, today)}
          </span>
        ) : null}
        {task.estimateMinutes !== null ? (
          <span className="inline-flex items-center gap-1 tabular-nums">
            <TimerIcon aria-hidden className="size-3.5" />
            {formatEstimate(task.estimateMinutes)}
          </span>
        ) : null}
        {task.checklist.total > 0 ? (
          <span className="inline-flex items-center gap-1 tabular-nums" title={m.lists.checkedItems}>
            <ListChecksIcon aria-hidden className="size-3.5" />
            {task.checklist.closed}/{task.checklist.total}
          </span>
        ) : null}
        {task.subtasks.total > 0 ? (
          <span className="inline-flex items-center gap-1 tabular-nums" title={m.lists.doneSubtasks}>
            <GitBranchIcon aria-hidden className="size-3.5" />
            {task.subtasks.closed}/{task.subtasks.total}
          </span>
        ) : null}
        <BlockedMark count={task.blockedBy} />
        <span className="ml-auto inline-flex items-center gap-2">
          <span className="inline-flex items-center gap-1" title={TASK_TYPE_LABEL[task.type]}>
            <TaskTypeIcon type={task.type} className="size-3.5" />
            <span className="sr-only">{TASK_TYPE_LABEL[task.type]}</span>
          </span>
          {task.assignee ? (
            <span className="inline-flex" title={m.lists.assigneeAria({ name: actorLabel(task.assignee) })}>
              <ActorAvatar actor={task.assignee} size="xs" withTooltip={false} aria-label={m.lists.assigneeAria({ name: actorDescription(task.assignee) })} role="img" />
            </span>
          ) : null}
        </span>
      </div>
    </div>
  );
}

function BoardCardSkeleton({ className }: { className?: string }) {
  return (
    <div className={cn('flex flex-col gap-2.5 rounded-lg border border-border bg-card p-2.5', className)}>
      <div className="flex items-center justify-between">
        <Skeleton className="h-4 w-16" />
        <Skeleton className="size-5 rounded-full" />
      </div>
      <Skeleton className="h-4 w-11/12" />
      <Skeleton className="h-4 w-1/2" />
      <div className="flex gap-3">
        <Skeleton className="h-3.5 w-14" />
        <Skeleton className="h-3.5 w-10" />
      </div>
    </div>
  );
}

export { BoardCard, BoardCardSkeleton, type BoardCardProps, type BoardCardState };
