import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CalendarIcon, GitBranchIcon, ListChecksIcon, PencilIcon } from 'lucide-react';
import { useRef, useState, type ComponentProps, type ReactNode } from 'react';

import { Checkbox } from '#components/checkbox';
import { Input } from '#components/input';
import { Skeleton } from '#components/skeleton';
import {
  PRIORITY_LABEL,
  TASK_TYPE_LABEL,
  type Actor,
  type CustomFieldDef,
  type ListColumnId,
  type NativeColumn,
  type Status,
  type TaskPatch,
  type TaskSummary,
} from '#lib/domain';
import { dueTone, formatEstimate, formatShortDate, type DueTone } from '#lib/format';
import { columnLabel, fieldColumn, fieldIdOf, isNativeColumn } from '#lib/organize';
import { focusRing } from '#lib/styles';

import { ActorAvatar } from './actor-avatar';
import { AssigneeLabel, AssigneePicker } from './assignee-picker';
import { BlockedMark } from './blocked-mark';
import { CustomFieldValue } from './custom-field-value';
import { PriorityGlyph } from './priority-badge';
import { RefChip } from './ref-chip';
import { StatusGlyph } from './status-badge';
import { TagChips } from './tag-chip';
import { TaskActionsMenu } from './task-actions-menu';
import { DatePopover, EstimatePopover, PriorityMenu, StatusMenu, TaskTypeIcon, TypeMenu } from './task-fields';

const COLUMN = {
  status: 'w-7 shrink-0',
  priority: 'hidden w-28 shrink-0 @2xl:flex',
  due: 'w-24 shrink-0',
  estimate: 'hidden w-20 shrink-0 @3xl:flex',
  type: 'hidden w-28 shrink-0 @4xl:flex',
  tags: 'hidden w-40 shrink-0 overflow-hidden @3xl:flex',
  field: 'hidden w-28 shrink-0 @4xl:flex',
  assignee: 'hidden w-36 shrink-0 @xl:flex',
  actor: 'hidden w-9 shrink-0 justify-center @xl:flex',
  actions: 'flex w-6 shrink-0 items-center justify-center',
};

const DUE_TEXT: Record<DueTone, string> = {
  overdue: 'font-semibold text-priority-urgent',
  today: 'font-semibold text-primary',
  soon: 'text-foreground',
  later: 'text-muted-foreground',
};

function legacyColumns(showTags: boolean, fields: CustomFieldDef[], showAssignee: boolean): ListColumnId[] {
  return [
    'priority',
    'due',
    'estimate',
    'type',
    ...(showTags ? (['tags'] as const) : []),
    ...fields.map((field) => fieldColumn(field.id)),
    ...(showAssignee ? (['assignee'] as const) : []),
    'updated-by',
  ];
}

function columnClass(column: ListColumnId): string {
  return isNativeColumn(column) ? NATIVE_COLUMN_CLASS[column] : COLUMN.field;
}

const NATIVE_COLUMN_CLASS: Record<NativeColumn, string> = {
  priority: COLUMN.priority,
  due: COLUMN.due,
  estimate: COLUMN.estimate,
  type: COLUMN.type,
  tags: COLUMN.tags,
  assignee: COLUMN.assignee,
  'updated-by': COLUMN.actor,
};

interface RowSelection {
  checked: boolean;
  anySelected: boolean;
  onChange: (checked: boolean, shift: boolean) => void;
}

const cellButton = cn(
  'flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-sm px-1.5 text-left text-sm',
  'transition-colors duration-fast hover:bg-accent disabled:cursor-default disabled:hover:bg-transparent',
  focusRing,
);

function DueLabel({ dueDate, today, closed }: { dueDate: string | null; today: string; closed: boolean }) {
  if (dueDate === null) {
    return <CalendarIcon aria-label={m.lists.noDueDate} className="size-4 text-priority-none" />;
  }
  return (
    <span className={cn('truncate tabular-nums', DUE_TEXT[dueTone(dueDate, today, closed)])}>
      {formatShortDate(dueDate, today)}
    </span>
  );
}

interface TaskRowProps extends Omit<ComponentProps<'div'>, 'onChange'> {
  task: TaskSummary;
  /** Statuses available in the task's list, to change the status from the row. */
  statuses: Status[];
  /** Today's date (YYYY-MM-DD), to mark overdue ones. */
  today: string;
  /** Where the task is, shown below the title in "My work" and in the Search. */
  location?: string;
  /** The open task's row in the panel. */
  selected?: boolean;
  onOpen: (ref: string) => void;
  /** Inline editing. Without this function, the row is read-only. */
  onChange?: (patch: TaskPatch) => void;
  /** Extra content before the columns, like a search excerpt. */
  children?: ReactNode;
  /** Assignee column, optional in the List. */
  showAssignee?: boolean;
  /** Who can be the assignee, to change it from the row. */
  assignees?: Actor[];
  /** Drag handle on the left of the row, in the page margin (manual ordering). */
  handle?: ReactNode;
  /** Custom fields active in the list: one editable column for each. */
  fields?: CustomFieldDef[];
  /** Tags column from @3xl; below that (or without this prop), the tags sit next to the title. */
  showTags?: boolean;
  /** Visible columns, in order; `fields` brings the field definitions. Without this prop, the previous order applies (showTags, fields, showAssignee). */
  columns?: ListColumnId[];
  /** Selection box on the left, for batch actions. */
  selection?: RowSelection;
  /**
   * Asks to move the task to the "Trash": the row gets, at the end, the "More actions" menu with "Delete" (the dialog
   * belongs to the caller). Without it, there is no menu.
   */
  onDelete?: () => void;
  /** "More actions" menu open on mount (for stories). */
  defaultMenuOpen?: boolean;
}

function TaskRow({
  task,
  statuses,
  today,
  location,
  selected = false,
  onOpen,
  onChange,
  children,
  showAssignee = false,
  assignees = [],
  handle,
  fields = [],
  showTags = false,
  columns,
  selection,
  onDelete,
  defaultMenuOpen = false,
  className,
  ...props
}: TaskRowProps) {
  const [renaming, setRenaming] = useState(false);
  const shiftClick = useRef(false);
  const order = columns ?? legacyColumns(showTags, fields, showAssignee);
  const [draftTitle, setDraftTitle] = useState(task.title);
  const editable = onChange !== undefined;
  const closed = task.status.group === 'closed';

  function startRename() {
    setDraftTitle(task.title);
    setRenaming(true);
  }

  function commitRename() {
    const title = draftTitle.trim();
    if (title !== '' && title !== task.title) onChange?.({ title });
    setRenaming(false);
  }

  function cellFor(column: ListColumnId): ReactNode {
    switch (column) {
      case 'priority':
        return (
          <>
              {onChange ? (
                <PriorityMenu
                  value={task.priority}
                  onSelect={(priority) => {
                    onChange({ priority });
                  }}
                >
                  <button type="button" aria-label={m.lists.priorityAria({ priority: PRIORITY_LABEL[task.priority] })} className={cellButton}>
                    <PriorityGlyph priority={task.priority} />
                    <span className={cn('truncate', task.priority === 'none' && 'text-muted-foreground')}>
                      {task.priority === 'none' ? m.lists.priorityNone : PRIORITY_LABEL[task.priority]}
                    </span>
                  </button>
                </PriorityMenu>
              ) : (
                <span className="flex items-center gap-1.5 px-1.5 text-sm">
                  <PriorityGlyph priority={task.priority} />
                  <span className={cn('truncate', task.priority === 'none' && 'text-muted-foreground')}>
                    {task.priority === 'none' ? m.lists.priorityNone : PRIORITY_LABEL[task.priority]}
                  </span>
                </span>
              )}
      
          </>
        );
      case 'due':
        return (
          <>
              {onChange ? (
                <DatePopover
                  label={m.lists.due}
                  value={task.dueDate}
                  today={today}
                  onChange={(dueDate) => {
                    onChange({ dueDate });
                  }}
                >
                  <button type="button" aria-label={m.lists.due} className={cellButton}>
                    <DueLabel dueDate={task.dueDate} today={today} closed={closed} />
                  </button>
                </DatePopover>
              ) : (
                <span className="flex px-1.5 text-sm">
                  <DueLabel dueDate={task.dueDate} today={today} closed={closed} />
                </span>
              )}
      
          </>
        );
      case 'estimate':
        return (
          <>
              {onChange ? (
                <EstimatePopover
                  value={task.estimateMinutes}
                  onChange={(estimateMinutes) => {
                    onChange({ estimateMinutes });
                  }}
                >
                  <button type="button" aria-label={m.lists.estimate} className={cn(cellButton, 'tabular-nums')}>
                    {task.estimateMinutes === null ? (
                      <span className="text-priority-none">–</span>
                    ) : (
                      formatEstimate(task.estimateMinutes)
                    )}
                  </button>
                </EstimatePopover>
              ) : (
                <span className="px-1.5 text-sm tabular-nums">
                  {task.estimateMinutes === null ? '–' : formatEstimate(task.estimateMinutes)}
                </span>
              )}
      
          </>
        );
      case 'type':
        return (
          <>
              {onChange ? (
                <TypeMenu
                  value={task.type}
                  onSelect={(type) => {
                    onChange({ type });
                  }}
                >
                  <button type="button" aria-label={m.lists.typeAria({ type: TASK_TYPE_LABEL[task.type] })} className={cellButton}>
                    <TaskTypeIcon type={task.type} />
                    <span className="truncate">{TASK_TYPE_LABEL[task.type]}</span>
                  </button>
                </TypeMenu>
              ) : (
                <span className="flex items-center gap-1.5 px-1.5 text-sm">
                  <TaskTypeIcon type={task.type} />
                  {TASK_TYPE_LABEL[task.type]}
                </span>
              )}
      
          </>
        );
      case 'tags':
        return <TagChips tags={task.tags} className="px-1.5" />;
      case 'assignee':
        return (
          <>
              {onChange && assignees.length > 0 ? (
                <AssigneePicker
                  value={task.assignee}
                  people={assignees}
                  onChange={(assigneeId) => {
                    onChange({ assigneeId });
                  }}
                >
                  <button
                    type="button"
                    aria-label={m.lists.assigneeAria({ name: task.assignee ? task.assignee.name : m.lists.assigneeNobody })}
                    className={cellButton}
                  >
                    <AssigneeLabel actor={task.assignee} />
                  </button>
                </AssigneePicker>
              ) : (
                <span className="flex min-w-0 px-1.5 text-sm">
                  <AssigneeLabel actor={task.assignee} />
                </span>
              )}

          </>
        );
      case 'updated-by':
        return (
          <>
              <ActorAvatar actor={task.updatedBy} size="xs" />
      
          </>
        );
      default:
        return null;
    }
  }

  const statusTrigger = (
    <button
      type="button"
      aria-label={m.lists.statusAria({ status: task.status.name })}
      disabled={!editable}
      className={cn('flex size-7 cursor-pointer items-center justify-center rounded-sm hover:bg-accent disabled:cursor-default disabled:hover:bg-transparent', focusRing)}
    >
      <StatusGlyph group={task.status.group} color={task.status.color} />
    </button>
  );

  return (
    <div
      data-slot="task-row"
      data-selected={selected || undefined}
      data-checked={selection?.checked || undefined}
      aria-current={selected || undefined}
      className={cn(
        'group/row relative flex min-h-row items-center gap-2 border-b border-border pr-2 pl-1',
        'transition-colors duration-fast hover:bg-accent/40',
        'data-[selected]:bg-accent/70 data-[selected]:before:absolute data-[selected]:before:inset-y-0 data-[selected]:before:left-0 data-[selected]:before:w-0.5 data-[selected]:before:bg-primary',
        'data-[checked]:bg-primary/8 data-[checked]:hover:bg-primary/12',
        location !== undefined && 'py-1.5',
        className,
      )}
      {...props}
    >
      {handle ? <div className="absolute inset-y-0 -left-5 flex items-center">{handle}</div> : null}
      {selection ? (
        <div className="flex w-6 shrink-0 items-center justify-center">
          <Checkbox
            aria-label={m.lists.selectTask({ ref: task.ref })}
            checked={selection.checked}
            className={cn(
              'transition-opacity duration-fast focus-visible:opacity-100 group-hover/row:opacity-100',
              !selection.checked && !selection.anySelected && 'opacity-0',
            )}
            onClick={(event) => {
              shiftClick.current = event.shiftKey;
            }}
            onCheckedChange={(checked) => {
              selection.onChange(checked === true, shiftClick.current);
            }}
          />
        </div>
      ) : null}
      <div className={COLUMN.status}>
        {onChange ? (
          <StatusMenu
            statuses={statuses}
            value={task.status.id}
            onSelect={(statusId) => {
              onChange({ statusId });
            }}
          >
            {statusTrigger}
          </StatusMenu>
        ) : (
          statusTrigger
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col justify-center">
        {renaming ? (
          <form
            className="flex"
            onSubmit={(event) => {
              event.preventDefault();
              commitRename();
            }}
          >
            <Input
              autoFocus
              aria-label={m.lists.taskTitleAria}
              className="h-7"
              value={draftTitle}
              onChange={(event) => {
                setDraftTitle(event.target.value);
              }}
              onBlur={commitRename}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setRenaming(false);
                }
              }}
            />
          </form>
        ) : (
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 @2xl:flex-nowrap">
            <RefChip code={task.ref} />
            <button
              type="button"
              onClick={() => {
                onOpen(task.ref);
              }}
              className={cn(
                'order-last line-clamp-2 min-w-0 basis-full cursor-pointer rounded-xs text-left text-base font-semibold break-words text-foreground hover:underline hover:decoration-border hover:underline-offset-4',
                '@2xl:order-none @2xl:line-clamp-1 @2xl:basis-auto',
                closed && 'text-muted-foreground line-through decoration-muted-foreground/50',
                focusRing,
              )}
            >
              {task.title}
            </button>
            <TagChips tags={task.tags} className={cn('shrink-0', order.includes('tags') && '@3xl:hidden')} />
            {task.checklist.total > 0 ? (
              <span
                className="inline-flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground tabular-nums"
                title={m.lists.checklistMarked({ closed: task.checklist.closed, total: task.checklist.total })}
              >
                <ListChecksIcon aria-hidden className="size-3.5" />
                {task.checklist.closed}/{task.checklist.total}
              </span>
            ) : null}
            {task.subtasks.total > 0 ? (
              <span
                className="inline-flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground tabular-nums"
                title={m.lists.subtasksDone({ closed: task.subtasks.closed, total: task.subtasks.total })}
              >
                <GitBranchIcon aria-hidden className="size-3.5" />
                {task.subtasks.closed}/{task.subtasks.total}
              </span>
            ) : null}
            <BlockedMark count={task.blockedBy} />
            {editable ? (
              <button
                type="button"
                aria-label={m.lists.renameTask({ ref: task.ref })}
                onClick={startRename}
                className={cn(
                  'flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity duration-fast group-hover/row:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100',
                  focusRing,
                )}
              >
                <PencilIcon className="size-3.5" />
              </button>
            ) : null}
          </div>
        )}
        {location !== undefined ? <p className="truncate pl-0.5 text-xs text-muted-foreground">{location}</p> : null}
        {children}
      </div>

      {order.map((column) => {
        const fieldId = fieldIdOf(column);
        const field = fieldId === null ? undefined : fields.find((item) => item.id === fieldId);
        if (fieldId !== null && !field) return null;
        return (
          <div key={column} className={columnClass(column)}>
            {field ? (
              <CustomFieldValue
                field={field}
                value={task.fields[field.id] ?? null}
                today={today}
                variant="cell"
                {...(onChange
                  ? {
                      onChange: (value) => {
                        onChange({ fields: { [field.id]: value } });
                      },
                    }
                  : {})}
              />
            ) : (
              cellFor(column)
            )}
          </div>
        );
      })}
      {onDelete ? (
        <div className={COLUMN.actions}>
          <TaskActionsMenu
            taskRef={task.ref}
            onOpen={() => {
              onOpen(task.ref);
            }}
            onDelete={onDelete}
            defaultOpen={defaultMenuOpen}
            className="opacity-0 transition-opacity duration-fast group-hover/row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100"
          />
        </div>
      ) : null}
    </div>
  );
}

interface HeaderSelection {
  state: boolean | 'indeterminate';
  label: string;
  onChange: (checked: boolean) => void;
}

function TaskRowHeader({
  className,
  showAssignee = false,
  fields = [],
  showTags = false,
  columns,
  selection,
  actions = false,
  ...props
}: ComponentProps<'div'> & {
  showAssignee?: boolean;
  fields?: CustomFieldDef[];
  showTags?: boolean;
  columns?: ListColumnId[];
  actions?: boolean;
  selection?: HeaderSelection;
}) {
  const order = columns ?? legacyColumns(showTags, fields, showAssignee);
  return (
    <div
      data-slot="task-row-header"
      className={cn(
        'flex h-7 items-center gap-2 border-b border-border pr-2 pl-1 text-xs text-muted-foreground',
        className,
      )}
      {...(selection ? {} : { 'aria-hidden': true })}
      {...props}
    >
      {selection ? (
        <span className="flex w-6 shrink-0 items-center justify-center">
          <Checkbox
            aria-label={selection.label}
            checked={selection.state}
            onCheckedChange={(checked) => {
              selection.onChange(checked === true);
            }}
          />
        </span>
      ) : null}
      <span className={COLUMN.status} />
      <span className="flex-1" aria-hidden>
        {m.lists.taskColumn}
      </span>
      {order.map((column) => {
        const label = columnLabel(column, fields);
        return column === 'updated-by' ? (
          <span key={column} aria-hidden className={cn(columnClass(column), 'text-center')} title={m.lists.lastChangeTitle}>
            {m.lists.byColumn}
          </span>
        ) : (
          <span key={column} aria-hidden className={cn(columnClass(column), 'truncate px-1.5')} title={label}>
            {label}
          </span>
        );
      })}
      {actions ? <span aria-hidden className={COLUMN.actions} /> : null}
    </div>
  );
}

function TaskRowSkeleton({
  className,
  showAssignee = false,
  fields = [],
  showTags = false,
  columns,
  actions = false,
}: {
  className?: string;
  showAssignee?: boolean;
  fields?: CustomFieldDef[];
  showTags?: boolean;
  columns?: ListColumnId[];
  actions?: boolean;
}) {
  const order = columns ?? legacyColumns(showTags, fields, showAssignee);
  return (
    <div className={cn('flex h-row items-center gap-2 border-b border-border pr-2 pl-1', className)}>
      <div className={cn(COLUMN.status, 'flex justify-center')}>
        <Skeleton className="size-4" />
      </div>
      <div className="flex flex-1 items-center gap-2">
        <Skeleton className="h-4 w-16" />
        <Skeleton className="h-4 w-2/5" />
      </div>
      {order.map((column) => (
        <div key={column} className={columnClass(column)}>
          <Skeleton className={column === 'updated-by' ? 'size-5 rounded-full' : SKELETON_WIDTH[column] ?? 'h-4 w-14'} />
        </div>
      ))}
      {actions ? <div className={COLUMN.actions} /> : null}
    </div>
  );
}

const SKELETON_WIDTH: Partial<Record<ListColumnId, string>> = {
  priority: 'h-4 w-16',
  due: 'h-4 w-12',
  estimate: 'h-4 w-10',
  type: 'h-4 w-16',
  tags: 'h-4 w-20',
  assignee: 'h-4 w-20',
};

export { TaskRow, TaskRowHeader, TaskRowSkeleton, columnClass, type HeaderSelection, type RowSelection, type TaskRowProps };
