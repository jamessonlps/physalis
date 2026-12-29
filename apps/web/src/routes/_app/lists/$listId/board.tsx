import { BoardScreen, bucketMovePatch, toast, type BucketMove } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';
import { useEffect } from 'react';
import { m } from '@physalis/i18n';

import { listScreenState } from '../../../../containers/list-state';
import { useAdvancedFilterOptions } from '../../../../containers/use-advanced-filter';
import { useListFavoriteToggle } from '../../../../containers/use-favorite-toggle';
import { useListViewControls } from '../../../../containers/use-list-views';
import { useStatusEditorProps } from '../../../../containers/use-status-editor';
import { useDeleteTask } from '../../../../containers/use-delete-task';
import { useCreateTask, useMoveTask, useRowUpdate } from '../../../../containers/use-task-actions';
import { useTaskNavigation } from '../../../../containers/use-task-navigation';
import {
  useAppMutations,
  useClock,
  useList,
  useListFields,
  useListStatuses,
  useListTasks,
  useBuckets,
  useSortedTasks,
  useRetry,
  useTags,
} from '../../../../data/hooks';

export const Route = createFileRoute('/_app/lists/$listId/board')({ component: BoardRoute });

function BoardRoute() {
  const { listId } = Route.useParams();
  const { task: openRef } = Route.useSearch();
  const list = useList(listId);
  const { options: view, setOptions: setView, controls } = useListViewControls(listId, 'board');
  const groups = useListTasks(listId, view);
  const { today } = useClock();
  const advancedFilter = useAdvancedFilterOptions(listId, useListStatuses(listId));
  const statusEditor = useStatusEditorProps(listId);
  const { openTask } = useTaskNavigation();
  const updateTask = useRowUpdate();
  const createTask = useCreateTask(listId);
  const moveTask = useMoveTask(groups.data ?? [], view.sort === 'manual');
  const deleteTask = useDeleteTask();
  const retry = useRetry();
  const tags = useTags();
  const fields = useListFields(listId);
  const toggleFavorite = useListFavoriteToggle(listId);
  const sorted = useSortedTasks(listId, view);
  const buckets = useBuckets(sorted, view, true, listId);
  const { pushRecent } = useAppMutations();
  const exists = list.data !== null && list.data !== undefined;

  useEffect(() => {
    if (exists) pushRecent({ kind: 'list', id: listId });
  }, [exists, listId, pushRecent]);

  function moveToBucket(move: BucketMove) {
    const task = sorted.find((item) => item.id === move.taskId);
    if (!task) return;
    const patch = bucketMovePatch(view.groupBy, task, move);
    if (patch === null) {
      toast.error(m.organize.refNotMoved({ ref: task.ref }));
      return;
    }
    updateTask(task, patch);
  }

  return (
    <BoardScreen
      state={listScreenState(list, groups)}
      list={list.data ?? null}
      groups={groups.data ?? []}
      statuses={list.data?.statuses ?? []}
      view={view}
      today={today}
      openTaskRef={openRef ?? null}
      onViewChange={setView}
      onOpenTask={openTask}
      onMoveTask={moveTask}
      {...(buckets ? { buckets, onMoveToBucket: moveToBucket } : {})}
      onCreateTask={createTask}
      onRetry={retry}
      {...statusEditor}
      views={controls}
      advancedFilter={advancedFilter}
      tags={tags}
      fields={fields}
      onToggleFavorite={toggleFavorite}
      onDeleteTask={(taskId: string) => {
        const task = groups.data?.flatMap((group) => group.tasks).find((item) => item.id === taskId);
        if (task) deleteTask(task);
      }}
    />
  );
}
