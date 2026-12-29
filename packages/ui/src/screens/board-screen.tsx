import { m } from '@physalis/i18n';
import { useState } from 'react';

import { Button } from '#components/button';
import { AppLink } from '#components/link';
import { CloseBlockingDialog } from '#domain/close-blocking-dialog';
import { EmptyState } from '#domain/empty-state';
import { TaskBoard } from '#domain/task-board';
import type {
  BucketMove,
  CustomFieldDef,
  ListSummary,
  ListViewOptions,
  NewTaskInput,
  Status,
  Tag,
  TaskBucket,
  TaskGroup,
  TaskMove,
  ViewControls,
} from '#lib/domain';
import type { StatusEditorOptions } from '#lib/statuses';
import { Callout } from '#patterns/callout';
import { Page } from '#patterns/page';

import type { AdvancedFilterOptions } from './advanced-filter';
import { ListHeader } from './list-header';
import type { ListScreenState } from './list-screen';

export interface BoardScreenProps {
  state: ListScreenState;
  /** Name, path and count; null while loading or if the list does not exist. */
  list: ListSummary | null;
  /** One column per status, already filtered and sorted according to the view. */
  groups: TaskGroup[];
  /** List statuses, to draw the columns while loading. */
  statuses: Status[];
  view: ListViewOptions;
  today: string;
  openTaskRef?: string | null;
  onViewChange: (patch: Partial<ListViewOptions>) => void;
  onOpenTask: (ref: string) => void;
  /**
   * Moves the task to the Trash, after the board's confirmation dialog. With this function, each card gains the
   * "More actions" menu with "Delete"; the container shows the toast with "Undo".
   */
  onDeleteTask?: (taskId: string) => void;
  /** Card dropped in another column or position; the data layer checks the revision. */
  onMoveTask: (move: TaskMove) => void;
  onCreateTask: (input: NewTaskInput) => void;
  onRetry?: () => void;
  /** Workspace tags, for the tag filter. */
  tags?: Tag[];
  /** Custom fields active on the list; the ones checked in view.cardFieldIds appear on the card. */
  fields?: CustomFieldDef[];
  /** The favorite star next to the list name; without this function, the star does not appear. */
  onToggleFavorite?: (favorite: boolean) => void;
  /** One column per group, when the board groups by a field other than the status (view.groupBy). */
  buckets?: TaskBucket[];
  /** Card dropped in another column of a board grouped by another field; the grouping rule is in bucketMovePatch. */
  onMoveToBucket?: (move: BucketMove) => void;
  /** Saved views of the list, with the tabs and the unsaved-changes notice. */
  views?: ViewControls;
  /** Advanced filter with nested groups and a filter created from a sentence; without this prop, only the quick filters. */
  advancedFilter?: AdvancedFilterOptions;
  /**
   * Editing the list statuses: the header menu opens the "List statuses" editor, each column gains a menu and
   * a drag handle within the group, and the board ends with "Add status". Without this prop, nothing changes.
   */
  statusEditor?: StatusEditorOptions;
}

export function BoardScreen({
  state,
  list,
  groups,
  statuses,
  view,
  today,
  openTaskRef = null,
  onViewChange,
  onOpenTask,
  onDeleteTask,
  onMoveTask,
  onCreateTask,
  onRetry,
  tags = [],
  fields = [],
  onToggleFavorite,
  buckets,
  onMoveToBucket,
  views,
  advancedFilter,
  statusEditor,
}: BoardScreenProps) {
  const [closing, setClosing] = useState<TaskMove | null>(null);
  if (state === 'not-found') {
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

  const closingTask = closing ? groups.flatMap((group) => group.tasks).find((task) => task.id === closing.taskId) : undefined;

  function moveTask(move: TaskMove) {
    const target = statuses.find((status) => status.id === move.toStatusId);
    const task = groups.flatMap((group) => group.tasks).find((item) => item.id === move.taskId);
    if (target?.group === 'closed' && task && task.status.group !== 'closed' && task.blocking > 0) {
      setClosing(move);
      return;
    }
    onMoveTask(move);
  }

  const header = (
    <ListHeader
      current="board"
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

  return (
    <Page header={list || state === 'loading' ? header : null} bleed busy={state === 'loading'}>
      {state === 'error' ? (
        <EmptyState
          kind="error"
          title={m.lists.boardFailed}
          description={m.lists.loadFailedDescription}
          action={
            onRetry ? (
              <Button variant="outline" onClick={onRetry}>
                {m.common.tryAgain}
              </Button>
            ) : null
          }
        />
      ) : (
        <>
          {statusEditor?.error ? (
            <Callout tone="error" title={m.lists.statusNotSaved} className="mx-4 mt-3 sm:mx-6">
              {statusEditor.error}
            </Callout>
          ) : null}
        <TaskBoard
          groups={state === 'loading' ? statuses.map((status) => ({ status, tasks: [] })) : groups}
          {...(buckets && state !== 'loading' ? { buckets } : {})}
          {...(onMoveToBucket ? { onMoveToBucket } : {})}
          onCreateInBucket={(bucketKey, title) => {
            onCreateTask({ title, bucketKey, open: false });
          }}
          loading={state === 'loading'}
          reorderable={view.sort === 'manual'}
          today={today}
          cardFields={fields.filter((field) => view.cardFieldIds.includes(field.id))}
          openTaskRef={openTaskRef}
          onOpenTask={onOpenTask}
          {...(onDeleteTask ? { onDeleteTask } : {})}
          onMoveTask={moveTask}
          onCreateTask={(statusId, title) => {
            onCreateTask({ title, statusId, open: false });
          }}
          {...(statusEditor && state !== 'loading' ? { statusEditor } : {})}
        />
        </>
      )}
      <CloseBlockingDialog
        task={closingTask ? { ref: closingTask.ref, title: closingTask.title, blocking: closingTask.blocking } : null}
        onCancel={() => {
          setClosing(null);
        }}
        onConfirm={() => {
          if (closing) onMoveTask(closing);
          setClosing(null);
        }}
      />
    </Page>
  );
}
