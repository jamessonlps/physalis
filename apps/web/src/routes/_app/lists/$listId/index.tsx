import { ListScreen } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';
import { useEffect } from 'react';

import { listCanReorder } from '../../../../api/workflows/list-page';
import { listScreenState } from '../../../../containers/list-state';
import { useDeleteTask } from '../../../../containers/use-delete-task';
import { useCreateTask, useReorderTask, useRowUpdate } from '../../../../containers/use-task-actions';
import { useStatusEditorProps } from '../../../../containers/use-status-editor';
import { useListViewControls } from '../../../../containers/use-list-views';
import { useAdvancedFilterOptions } from '../../../../containers/use-advanced-filter';
import { useListFavoriteToggle } from '../../../../containers/use-favorite-toggle';
import { useBulkActions } from '../../../../containers/organize/use-bulk-actions';
import { useTaskNavigation } from '../../../../containers/use-task-navigation';
import {
  useAppMutations,
  useClock,
  useList,
  useListFields,
  useListStatuses,
  useListPage,
  useBuckets,
  usePeople,
  useRetry,
  useTags,
} from '../../../../data/hooks';

export const Route = createFileRoute('/_app/lists/$listId/')({ component: ListRoute });

function ListRoute() {
  const { listId } = Route.useParams();
  const { task: openRef } = Route.useSearch();
  const list = useList(listId);
  const { options: view, setOptions: setView, controls } = useListViewControls(listId, 'list');
  const { result, pagination, loadMore } = useListPage(listId, view);
  const { today } = useClock();
  const { openTask } = useTaskNavigation();
  const updateTask = useRowUpdate();
  const createTask = useCreateTask(listId);
  const reorderTask = useReorderTask(result.data?.groups ?? []);
  const deleteTask = useDeleteTask();
  const people = usePeople();
  const retry = useRetry();
  const { pushRecent } = useAppMutations();
  const tags = useTags();
  const fields = useListFields(listId);
  const toggleFavorite = useListFavoriteToggle(listId);
  const exists = list.data !== null && list.data !== undefined;
  const buckets = useBuckets(result.data?.tasks ?? [], view, false, listId);
  const bulk = useBulkActions(listId, result.data?.tasks ?? []);
  const advancedFilter = useAdvancedFilterOptions(listId, useListStatuses(listId));
  const statusEditor = useStatusEditorProps(listId);

  useEffect(() => {
    if (exists) pushRecent({ kind: 'list', id: listId });
  }, [exists, listId, pushRecent]);

  return (
    <>
      <ListScreen
        state={listScreenState(list, result)}
        list={list.data ?? null}
        groups={result.data?.groups ?? []}
        {...(buckets ? { buckets } : {})}
        statuses={list.data?.statuses ?? []}
        view={view}
        today={today}
        openTaskRef={openRef ?? null}
        assignees={people}
        pagination={pagination}
        onLoadMore={loadMore}
        onViewChange={setView}
        onOpenTask={openTask}
        onChangeTask={updateTask}
        onCreateTask={createTask}
        onRetry={retry}
        {...(listCanReorder(view.groupBy) ? { onReorderTask: reorderTask } : {})}
        {...statusEditor}
        tags={tags}
        fields={fields}
        onToggleFavorite={toggleFavorite}
        views={controls}
        advancedFilter={advancedFilter}
        onDeleteTask={(taskId: string) => {
          const task = result.data?.tasks.find((item) => item.id === taskId);
          if (task) deleteTask(task);
        }}
        onBulkChange={bulk.onBulkChange}
        onBulkMove={bulk.onBulkMove}
        onBulkArchive={bulk.onBulkArchive}
      />
      {bulk.moveDialog}
    </>
  );
}
