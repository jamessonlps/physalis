import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';

import { Button } from '#components/button';
import { AppLink } from '#components/link';
import { AddTaskRow } from '#domain/add-task-row';
import { BucketTitle } from '#domain/bucket-title';
import { BulkActionBar } from '#domain/bulk-action-bar';
import { CloseBlockingDialog } from '#domain/close-blocking-dialog';
import { DeleteTaskDialog, type DeletingTask } from '#domain/delete-task-dialog';
import { EmptyState } from '#domain/empty-state';
import { PriorityBadge } from '#domain/priority-badge';
import { SortableTaskRows } from '#domain/sortable-task-rows';
import { StatusBadge } from '#domain/status-badge';
import { TaskRowHeader, TaskRowSkeleton } from '#domain/task-row';
import {
  CLEARED_FILTERS,
  PRIORITY_LABEL,
  isFilteredView,
  type Actor,
  type BulkChange,
  type CustomFieldDef,
  type ListPagination,
  type ListSummary,
  type ListViewOptions,
  type NewTaskInput,
  type Priority,
  type PriorityGroup,
  type Status,
  type Tag,
  type TaskBucket,
  type TaskGroup,
  type TaskPatch,
  type TaskReorder,
  type TaskSummary,
  type ViewControls,
} from '#lib/domain';
import { fieldIdOf, resolveColumns } from '#lib/organize';
import type { StatusEditorOptions } from '#lib/statuses';
import { Callout } from '#patterns/callout';
import { Page } from '#patterns/page';
import { Section } from '#patterns/section';

import type { AdvancedFilterOptions } from './advanced-filter';
import { ListHeader } from './list-header';

export type ListScreenState = 'loading' | 'ready' | 'error' | 'not-found';

export interface ListScreenProps {
  state: ListScreenState;
  /** Name, path and count; null while loading or if the list does not exist. */
  list: ListSummary | null;
  /** One group per status, already filtered and sorted according to the view. */
  groups: TaskGroup[];
  /** One group per priority, used when view.groupBy is priority. */
  priorityGroups?: PriorityGroup[];
  /** List statuses, to change the status from the row. */
  statuses: Status[];
  view: ListViewOptions;
  /** Today (YYYY-MM-DD), to mark the overdue tasks. */
  today: string;
  /** Ref of the task open in the panel, to highlight the row. */
  openTaskRef?: string | null;
  onViewChange: (patch: Partial<ListViewOptions>) => void;
  onOpenTask: (ref: string) => void;
  onChangeTask: (task: TaskSummary, patch: TaskPatch) => void;
  onCreateTask: (input: NewTaskInput) => void;
  onRetry?: () => void;
  /** Who can be assigned, for the "Assignee" column. */
  assignees?: Actor[];
  /** Row dragged within the group, only with manual sorting. */
  onReorderTask?: (move: TaskReorder) => void;
  /** Server-side pagination; without it, the list came in full. */
  pagination?: ListPagination;
  onLoadMore?: () => void;
  /** Workspace tags, for the tag filter. */
  tags?: Tag[];
  /** Custom fields active on the list: one editable column for each. */
  fields?: CustomFieldDef[];
  /** The favorite star next to the list name; without this function, the star does not appear. */
  onToggleFavorite?: (favorite: boolean) => void;
  /** One group per value, when the list groups by type, assignee, tag or dropdown (view.groupBy). */
  buckets?: TaskBucket[];
  /** Saved views of the list, with the tabs and the unsaved-changes notice. */
  views?: ViewControls;
  /** Applies a change to the selected tasks. With this function, the rows gain a checkbox and the bulk bar. */
  onBulkChange?: (taskIds: string[], change: BulkChange) => void;
  /** Opens the flow to move the selected tasks. */
  onBulkMove?: (taskIds: string[]) => void;
  /** Archives the selected tasks. */
  onBulkArchive?: (taskIds: string[]) => void;
  /**
   * Moves the task to the Trash, after the confirmation dialog that the screen opens. With this function, each row
   * gains the "More actions" menu with "Delete"; the container shows the toast with "Undo".
   */
  onDeleteTask?: (taskId: string) => void;
  /** Ids of the tasks selected on mount (for stories). */
  defaultSelectedIds?: string[];
  /** Bulk bar menu open on mount (for stories). */
  defaultBulkMenu?: ComponentProps<typeof BulkActionBar>['defaultMenu'];
  /** Advanced filter with nested groups and a filter created from a sentence; without this prop, only the quick filters. */
  advancedFilter?: AdvancedFilterOptions;
  /** Editing the list statuses: the header menu gains "Edit statuses", which opens the editor. Without this prop, nothing changes. */
  statusEditor?: StatusEditorOptions;
}

interface DisplayGroup {
  key: string;
  name: string;
  title: ReactNode;
  tasks: TaskSummary[];
  closed: boolean;
  create: { statusId?: string; priority?: Priority; bucketKey?: string } | null;
}

function displayGroups(
  view: ListViewOptions,
  groups: TaskGroup[],
  priorityGroups: PriorityGroup[],
  buckets: TaskBucket[] | undefined,
): DisplayGroup[] {
  if (buckets && view.groupBy !== 'status') {
    return buckets.map((bucket) => ({
      key: `${view.groupBy}:${bucket.key}`,
      name: bucket.label,
      title: <BucketTitle label={bucket.label} mark={bucket.mark} className="text-lg font-bold" />,
      tasks: bucket.tasks,
      closed: bucket.closed ?? false,
      create: { bucketKey: bucket.key },
    }));
  }
  if (view.groupBy === 'priority') {
    return priorityGroups.map((group) => ({
      key: `priority:${group.priority}`,
      name: PRIORITY_LABEL[group.priority],
      title: <PriorityBadge priority={group.priority} className="text-lg font-bold" />,
      tasks: group.tasks,
      closed: false,
      create: { priority: group.priority },
    }));
  }
  return groups.map((group) => ({
    key: group.status.id,
    name: group.status.name,
    title: <StatusBadge status={group.status} />,
    tasks: group.tasks,
    closed: group.status.group === 'closed',
    create: group.status.group === 'closed' ? null : { statusId: group.status.id },
  }));
}

function LoadMore({ pagination, onLoadMore }: { pagination: ListPagination; onLoadMore?: (() => void) | undefined }) {
  if (pagination.loaded >= pagination.total && pagination.status !== 'error') {
    return null;
  }
  const remaining = pagination.total - pagination.loaded;
  return (
    <div className="flex flex-col gap-3">
      {pagination.status === 'loading' ? (
        <div className="border-t border-border" aria-busy>
          {Array.from({ length: 3 }, (_, index) => (
            <TaskRowSkeleton key={index} />
          ))}
          <span className="sr-only">{m.lists.loadingMore}</span>
        </div>
      ) : null}
      {pagination.status === 'error' ? (
        <Callout
          tone="error"
          title={m.lists.nextFailed}
          actions={
            onLoadMore ? (
              <Button size="sm" variant="outline" onClick={onLoadMore}>
                {m.common.tryAgain}
              </Button>
            ) : null
          }
        >
          {m.lists.nextFailedDescription}
        </Callout>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" size="sm" loading={pagination.status === 'loading'} onClick={onLoadMore} disabled={!onLoadMore}>
            {pagination.status === 'loading' ? m.common.loading : m.lists.loadMoreTasks({ count: Math.min(remaining, 50) })}
          </Button>
          <span className="text-sm text-muted-foreground tabular-nums" aria-live="polite">
            {m.lists.loadedOfTotal({ loaded: pagination.loaded, total: pagination.total })}
          </span>
        </div>
      )}
    </div>
  );
}

const MIN_WIDTH_BY_FIELDS = [
  ['', ''],
  ['@4xl:min-w-288', '@4xl:min-w-324'],
  ['@4xl:min-w-316', '@4xl:min-w-352'],
  ['@4xl:min-w-344', '@4xl:min-w-380'],
  ['@4xl:min-w-372', '@4xl:min-w-408'],
] as const;

function useCollapsedGroups() {
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  return {
    isOpen: (group: DisplayGroup) => group.closed === toggled.has(group.key),
    toggle: (group: DisplayGroup) => {
      setToggled((current) => {
        const next = new Set(current);
        if (next.has(group.key)) next.delete(group.key);
        else next.add(group.key);
        return next;
      });
    },
  };
}

function ListNotFound() {
  return (
    <Page>
      <EmptyState
        kind="no-results"
        title={m.lists.listNotFound}
        description={m.lists.listNotFoundDescription}
        action={
          <Button asChild variant="outline">
            <AppLink to={{ kind: 'my-work' }}>{m.common.goToMyWork}</AppLink>
          </Button>
        }
      />
    </Page>
  );
}

export function ListScreen({
  state,
  list,
  groups,
  statuses,
  view,
  today,
  openTaskRef = null,
  onViewChange,
  onOpenTask,
  onChangeTask,
  onCreateTask,
  onRetry,
  priorityGroups = [],
  assignees = [],
  onReorderTask,
  pagination,
  onLoadMore,
  tags = [],
  fields = [],
  onToggleFavorite,
  buckets,
  views,
  onBulkChange,
  onBulkMove,
  onBulkArchive,
  onDeleteTask,
  defaultSelectedIds = [],
  defaultBulkMenu,
  advancedFilter,
  statusEditor,
}: ListScreenProps) {
  const [closing, setClosing] = useState<{ task: TaskSummary; patch: TaskPatch } | null>(null);
  const [deleting, setDeleting] = useState<DeletingTask | null>(null);
  const collapsed = useCollapsedGroups();
  const shown = displayGroups(view, groups, priorityGroups, buckets);
  const reorderable = view.sort === 'manual' && onReorderTask !== undefined;
  const columns = resolveColumns(view.columns, fields).filter((column) => column !== 'tags' || tags.length > 0);
  const fieldColumns = columns.filter((column) => fieldIdOf(column) !== null).length;
  const hasAssignee = columns.includes('assignee');
  const selectable = onBulkChange !== undefined;
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set(defaultSelectedIds));
  const anchor = useRef<string | null>(null);
  const visibleIds = useMemo(() => [...new Set(shown.flatMap((group) => group.tasks.map((task) => task.id)))], [shown]);
  const selectedIds = visibleIds.filter((id) => picked.has(id));

  function setRow(taskId: string, checked: boolean, shift: boolean) {
    setPicked((current) => {
      const next = new Set(current);
      const from = anchor.current === null ? -1 : visibleIds.indexOf(anchor.current);
      const to = visibleIds.indexOf(taskId);
      const ids = shift && from >= 0 && to >= 0 ? visibleIds.slice(Math.min(from, to), Math.max(from, to) + 1) : [taskId];
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
    anchor.current = taskId;
  }

  function setGroup(tasks: TaskSummary[], checked: boolean) {
    setPicked((current) => {
      const next = new Set(current);
      for (const task of tasks) {
        if (checked) next.add(task.id);
        else next.delete(task.id);
      }
      return next;
    });
  }

  const selectionOf = (task: TaskSummary) => ({
    checked: picked.has(task.id),
    anySelected: selectedIds.length > 0,
    onChange: (checked: boolean, shift: boolean) => {
      setRow(task.id, checked, shift);
    },
  });

  function changeTask(task: TaskSummary, patch: TaskPatch) {
    const target = statuses.find((status) => status.id === patch.statusId);
    if (target?.group === 'closed' && task.status.group !== 'closed' && task.blocking > 0) {
      setClosing({ task, patch });
      return;
    }
    onChangeTask(task, patch);
  }

  if (state === 'not-found') return <ListNotFound />;

  const header = (
    <ListHeader
      current="list"
      list={list}
      view={view}
      tags={tags}
      fields={fields}
      onViewChange={onViewChange}
      onCreateTask={onCreateTask}
      {...(onToggleFavorite ? { onToggleFavorite } : {})}
      {...(views ? { views } : {})}
      {...(advancedFilter ? { advancedFilter } : {})}
      {...(statusEditor ? { statusEditor } : {})}
    />
  );
  const total = shown.reduce((sum, group) => sum + group.tasks.length, 0);
  const firstStatus = groups[0]?.status ?? statuses[0];
  const retry = onRetry ? (
    <Button variant="outline" onClick={onRetry}>
      {m.common.tryAgain}
    </Button>
  ) : null;

  return (
    <Page header={list || state === 'loading' ? header : null} busy={state === 'loading'}>
      {state === 'loading' ? (
        <div className="border-t border-border">
          <TaskRowHeader columns={columns} fields={fields} actions={onDeleteTask !== undefined} />
          {Array.from({ length: 8 }, (_, index) => (
            <TaskRowSkeleton key={index} columns={columns} fields={fields} actions={onDeleteTask !== undefined} />
          ))}
          <span className="sr-only">{m.lists.loadingTasks}</span>
        </div>
      ) : null}

      {state === 'error' ? (
        <EmptyState
          kind="error"
          title={m.lists.tasksFailed}
          description={m.lists.loadFailedDescription}
          action={retry}
        />
      ) : null}

      {state === 'ready' && total === 0 && isFilteredView(view) ? (
        <EmptyState
          kind="no-results"
          title={m.lists.noFilteredTasks}
          description={m.lists.noFilteredTasksDescription}
          action={
            <Button
              variant="outline"
              onClick={() => {
                onViewChange(CLEARED_FILTERS);
              }}
            >
              {m.lists.clearFilters}
            </Button>
          }
        />
      ) : null}

      {state === 'ready' && total === 0 && !isFilteredView(view) ? (
        <div>
          <EmptyState
            kind="empty"
            title={m.lists.noTasksInList}
            description={m.lists.noTasksInListDescription}
          />
          {firstStatus ? (
            <div className="border-t border-border">
              <AddTaskRow
                statusName={firstStatus.name}
                onCreate={(title) => {
                  onCreateTask({ title, statusId: firstStatus.id, open: false });
                }}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {state === 'ready' && total > 0 ? (
        <div className="flex flex-col gap-5">
          {shown.map((group) => (
            <Section
              key={group.key}
              collapsible
              open={collapsed.isOpen(group)}
              onOpenChange={() => {
                collapsed.toggle(group);
              }}
              title={group.title}
              count={group.tasks.length}
            >
              <div className={cn(fieldColumns === 0 ? 'border-t border-border' : '-ml-6 overflow-x-auto pl-6')}>
                <div
                  className={cn(
                    fieldColumns > 0 && 'border-t border-border',
                    fieldColumns > 0 && MIN_WIDTH_BY_FIELDS[Math.min(fieldColumns, 4)]?.[hasAssignee ? 1 : 0],
                  )}
                >
                {group.tasks.length > 0 ? (
                  <TaskRowHeader
                    columns={columns}
                    fields={fields}
                    actions={onDeleteTask !== undefined}
                    {...(selectable
                      ? {
                          selection: {
                            state: group.tasks.every((task) => picked.has(task.id))
                              ? true
                              : group.tasks.some((task) => picked.has(task.id))
                                ? 'indeterminate'
                                : false,
                            label: m.lists.selectGroup({ count: group.tasks.length, group: group.name }),
                            onChange: (checked: boolean) => {
                              setGroup(group.tasks, checked);
                            },
                          },
                        }
                      : {})}
                  />
                ) : null}
                <SortableTaskRows
                  tasks={group.tasks}
                  groupName={group.name}
                  reorderable={reorderable}
                  {...(onReorderTask ? { onReorder: onReorderTask } : {})}
                  statuses={statuses}
                  today={today}
                  openTaskRef={openTaskRef}
                  onOpen={onOpenTask}
                  onChange={changeTask}
                  assignees={assignees}
                  fields={fields}
                  columns={columns}
                  {...(selectable ? { selectionOf } : {})}
                  {...(onDeleteTask
                    ? {
                        onDeleteTask: (task: TaskSummary) => {
                          setDeleting({ id: task.id, ref: task.ref, subtaskCount: task.subtasks.total });
                        },
                      }
                    : {})}
                />
                {group.create === null ? null : (
                  <AddTaskRow
                    statusName={group.name}
                    onCreate={(title) => {
                      onCreateTask({ title, ...group.create, open: false });
                    }}
                  />
                )}
                </div>
              </div>
            </Section>
          ))}
          {pagination ? <LoadMore pagination={pagination} onLoadMore={onLoadMore} /> : null}
        </div>
      ) : null}

      <CloseBlockingDialog
        task={closing ? { ref: closing.task.ref, title: closing.task.title, blocking: closing.task.blocking } : null}
        onCancel={() => {
          setClosing(null);
        }}
        onConfirm={() => {
          if (closing) onChangeTask(closing.task, closing.patch);
          setClosing(null);
        }}
      />

      {onDeleteTask ? (
        <DeleteTaskDialog
          task={deleting}
          onOpenChange={(open) => {
            if (!open) setDeleting(null);
          }}
          onConfirm={(taskId) => {
            onDeleteTask(taskId);
            setDeleting(null);
          }}
        />
      ) : null}

      {state === 'ready' && selectable && selectedIds.length > 0 ? (
        <BulkActionBar
          count={selectedIds.length}
          statuses={statuses}
          tags={tags}
          fields={fields}
          people={assignees}
          today={today}
          {...(defaultBulkMenu ? { defaultMenu: defaultBulkMenu } : {})}
          onChange={(change) => {
            onBulkChange(selectedIds, change);
          }}
          onMove={() => {
            onBulkMove?.(selectedIds);
          }}
          onArchive={() => {
            onBulkArchive?.(selectedIds);
            setPicked(new Set());
          }}
          onClear={() => {
            setPicked(new Set());
            anchor.current = null;
          }}
        />
      ) : null}
    </Page>
  );
}
