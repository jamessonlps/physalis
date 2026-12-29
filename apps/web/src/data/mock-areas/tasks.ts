import { bucketTasks, type ListViewOptions, type TaskBucket, type TaskSummary, type ListPagination } from '@physalis/ui';
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';

import { sortedSummaries, groupedTasks, listPage, myWork, workIndex } from './selectors/lists';
import { listFields, listOf, pathOf, taskByRef } from './selectors/base';
import { detailOf, conflictOf } from './selectors/task-detail';
import * as content from './engine/content';
import type {
  ListPage,
  StatusGroupView,
  QueryResult,
  TaskMutations,
  TaskView,
  ListView,
  DataHooks,
  MutationResult,
  CreateTaskResult,
} from '../hook-types';
import { MY_WORK_COLLAPSED_DEFAULT } from '../../api/browser-state/my-work-collapsed';
import { groupMyWork, type MyWorkData } from '../../api/mappers/my-work';
import { weekStartOf } from '../../api/mappers/my-work-week';
import * as store from './engine/store';
import { useAppState, useSimulatedPending, failure, PENDING, success, settle } from './shared';

function toMutationResult(taskId: string, result: store.UpdateResult): MutationResult {
  const state = store.getState();
  if (result.ok) {
    const revision = state.tasks[taskId]?.revision;
    return {
      ok: true,
      ...(result.spawnedRef === undefined ? {} : { spawnedRef: result.spawnedRef }),
      ...(revision === undefined ? {} : { revision }),
    };
  }
  if (result.reason === 'not-found') return { ok: false, reason: 'not-found' };
  return { ok: false, reason: 'conflict', conflict: conflictOf(state, result.conflict), revision: state.tasks[taskId]?.revision ?? 0 };
}

export function buildTaskMutations(): TaskMutations {
  return {
    update: (taskId, patch, expectedRevision) =>
      settle(() => {
        const { tagIds, fields, recurrence, ...core } = patch;
        const result = toMutationResult(taskId, store.updateTask(taskId, core, expectedRevision));
        if (!result.ok) return result;
        if (tagIds !== undefined) content.setTaskTags(taskId, tagIds);
        if (fields !== undefined) content.setTaskFields(taskId, fields);
        if (recurrence !== undefined) content.setRecurrence(taskId, recurrence);
        return result;
      }),
    reorder: (taskId, neighbors, expectedRevision) =>
      settle(() => toMutationResult(taskId, store.reorderTask(taskId, neighbors, expectedRevision))),
    move: (taskId, statusId, neighbors, expectedRevision) =>
      settle(() => toMutationResult(taskId, store.moveTask(taskId, statusId, neighbors, expectedRevision))),
    async create(input): Promise<CreateTaskResult> {
      await Promise.resolve();
      const ref = store.createTask(input);
      return ref === null ? { ok: false, reason: 'not-found' } : { ok: true, ref };
    },
    scheduleAgentEdit: (taskId) => {
      store.scheduleAgentEdit(taskId);
    },
  };
}

function useBuckets(tasks: TaskSummary[], view: ListViewOptions, firstTagOnly: boolean, listId: string): TaskBucket[] | undefined {
  const state = useAppState();
  const people = useMemo(() => Object.values(state.actors), [state.actors]);
  const fields = useMemo(() => listFields(state, listId), [state, listId]);
  return useMemo(
    () => (view.groupBy === 'status' ? undefined : bucketTasks(tasks, view.groupBy, { tags: state.tags, fields, people, firstTagOnly })),
    [tasks, view.groupBy, state.tags, fields, people, firstTagOnly],
  );
}

function useSortedTasks(listId: string, view: ListViewOptions): TaskSummary[] {
  const state = useAppState();
  return useMemo(() => sortedSummaries(state, listId, view), [state, listId, view]);
}

function useListTasks(listId: string, view: ListView): QueryResult<StatusGroupView[]> {
  const state = useAppState();
  const pending = useSimulatedPending(`list:${listId}`, state.simulation.slow);
  const data = useMemo(() => groupedTasks(state, listId, view), [state, listId, view]);
  if (state.simulation.listError) return failure("Couldn't load tasks.");
  return pending ? PENDING : success(data);
}

function useMyWork(weekStart?: string): QueryResult<MyWorkData> {
  const state = useAppState();
  const pending = useSimulatedPending('my-work', state.simulation.slow);
  const week = weekStart ?? weekStartOf(state.today);
  const data = useMemo(() => groupMyWork(myWork(state, week), workIndex(state)), [state, week]);
  if (state.simulation.listError) return failure("Couldn't load tasks.");
  return pending ? PENDING : success(data);
}

let simulatedCollapsed: ReadonlySet<string> = MY_WORK_COLLAPSED_DEFAULT;
const collapsedListeners = new Set<() => void>();

function useMyWorkCollapsed(): readonly [ReadonlySet<string>, (collapsed: ReadonlySet<string>) => void] {
  const collapsed = useSyncExternalStore(
    (listener) => {
      collapsedListeners.add(listener);
      return () => collapsedListeners.delete(listener);
    },
    () => simulatedCollapsed,
  );
  const change = useCallback((next: ReadonlySet<string>) => {
    simulatedCollapsed = next;
    collapsedListeners.forEach((listener) => {
      listener();
    });
  }, []);
  return [collapsed, change];
}

function useTask(ref: string | undefined): QueryResult<TaskView | null> {
  const state = useAppState();
  const pending = useSimulatedPending(`task:${ref ?? ''}`, state.simulation.slow && ref !== undefined);
  const data = useMemo(() => {
    if (ref === undefined) return null;
    const task = taskByRef(state, ref);
    if (!task) return null;
    return {
      listId: task.listId,
      detail: detailOf(state, task),
      path: pathOf(state, task.listId),
      statuses: listOf(state, task.listId)?.statuses ?? [],
    };
  }, [state, ref]);
  return pending ? PENDING : success(data);
}

const LOAD_MORE_LATENCY_MS = 700;

function useListPage(
  listId: string,
  view: ListView,
): { result: QueryResult<ListPage>; pagination: ListPagination; loadMore: () => void } {
  const state = useAppState();
  const pending = useSimulatedPending(`list:${listId}`, state.simulation.slow);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const limit = state.listPages[listId] ?? store.PAGE_SIZE;
  const data = useMemo(() => listPage(state, listId, view, limit), [state, listId, view, limit]);
  const loadMore = useCallback(() => {
    setLoading(true);
    setFailed(false);
    window.setTimeout(() => {
      setLoading(false);
      if (store.getState().simulation.loadMoreError) {
        setFailed(true);
        return;
      }
      store.loadMore(listId);
    }, LOAD_MORE_LATENCY_MS);
  }, [listId]);
  const pagination: ListPagination = {
    loaded: data.loaded,
    total: data.total,
    status: loading ? 'loading' : failed ? 'error' : 'idle',
  };
  if (state.simulation.listError) return { result: failure("Couldn't load tasks."), pagination, loadMore };
  return { result: pending ? PENDING : success(data), pagination, loadMore };
}

function useTaskMutations(): TaskMutations {
  return useMemo(buildTaskMutations, []);
}

export const taskHooks: Pick<DataHooks, 'useBuckets' | 'useSortedTasks' | 'useListTasks' | 'useListPage' | 'useMyWork' | 'useMyWorkCollapsed' | 'useTask' | 'useTaskMutations'> = {
  useBuckets,
  useSortedTasks,
  useListTasks,
  useListPage,
  useMyWork,
  useMyWorkCollapsed,
  useTask,
  useTaskMutations,
};
