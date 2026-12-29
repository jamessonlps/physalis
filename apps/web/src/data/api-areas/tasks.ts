import { bucketTasks, type ListViewOptions } from '@physalis/ui';
import { PAGE_LIMIT_MAX } from '@physalis/contracts';
import { skipToken, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import { actorDirectory } from '../../api/mappers/actors';
import { checklistKeys } from '../../api/query-keys/checklist';
import { fetchChecklists } from '../../api/workflows/checklists';
import { writeFailureOf } from '../../api/core/errors';
import { fetchTaskLinks } from '../../api/endpoints/dependencies';
import { dependencyKeys } from '../../api/query-keys/dependency';
import { fieldKeys, keysOfFieldCatalog } from '../../api/query-keys/field';
import { fetchListPage, LIST_PAGE_SIZE, listTasksParams } from '../../api/endpoints/list-page';
import { nextPageOf, toListPage } from '../../api/mappers/list-page';
import { listNeedsAllPages } from '../../api/workflows/list-page';
import { fetchMyWork } from '../../api/endpoints/my-work';
import { emptyMyWork, toMyWork } from '../../api/mappers/my-work';
import { weekStartOf } from '../../api/mappers/my-work-week';
import { browserMyWorkStorage, readMyWorkCollapsed, writeMyWorkCollapsed } from '../../api/browser-state/my-work-collapsed';
import type { MoveIntent } from '../../api/mappers/reorder';
import { applyOptimisticTaskPatch } from '../../api/workflows/patch-pages';
import { createMoveQueue, moveTask, type MoveResult as ApiMoveResult } from '../../api/workflows/reorder';
import { keysAffectedByTaskWrite, queryKeys } from '../../api/query-keys/index';
import { keysOfTagCatalog, tagKeys } from '../../api/query-keys/tag';
import { fetchTaskTags } from '../../api/endpoints/tags';
import { fetchTaskRecurrence } from '../../api/workflows/recurrence';
import { keysAffectedByRecurrenceWrite, recurrenceKeys } from '../../api/query-keys/recurrence';
import { fetchTaskFields } from '../../api/workflows/task-fields';
import { createTask, fetchActivity, fetchSubtasks, fetchTask, type NewTask, type SaveOutcome } from '../../api/endpoints/tasks';
import { toTaskView } from '../../api/mappers/tasks';
import { isRecurrenceOnly, saveTaskChanges } from '../../api/workflows/tasks';
import type { CreateTaskResult, DataHooks, MoveResult, MutationResult, TaskView } from '../hook-types';
import { routeWriteError } from '../query-client';
import { api } from '../source';
import {
  combine,
  EMPTY_ITEM,
  failureOf,
  FIRST_PAGE,
  NONE,
  noop,
  PENDING,
  readClock,
  requireWorkspace,
  subscribeClock,
  success,
  useActiveWorkspaceId,
  useActorsQuery,
  useDebounced,
  useInvalidate,
  useSelfActorId,
  useTaskContext,
} from './shared';
import { useFieldList } from './fields';
import { useTagList } from './tags';

let listPagesCacheVersion = 0;
const listPagesCacheListeners = new Set<() => void>();

function subscribeListPagesCache(listener: () => void) {
  listPagesCacheListeners.add(listener);
  return () => {
    listPagesCacheListeners.delete(listener);
  };
}

function readListPagesCacheVersion() {
  return listPagesCacheVersion;
}

function notifyListPagesCache() {
  listPagesCacheVersion += 1;
  for (const listener of listPagesCacheListeners) listener();
}

function useListPages(listId: string, view: ListViewOptions, limit: number) {
  useSyncExternalStore(subscribeListPagesCache, readListPagesCacheVersion, readListPagesCacheVersion);
  const workspaceId = useActiveWorkspaceId();
  const { context, results } = useTaskContext();
  const query = useDebounced(view.query, FILTER_DEBOUNCE_MS);
  const { today } = useSyncExternalStore(subscribeClock, readClock, readClock);
  const params = useMemo(() => listTasksParams({ ...view, query }, limit, today), [view, query, limit, today]);
  const pages = useInfiniteQuery({
    queryKey: queryKeys.listTasks(workspaceId ?? '', listId, params),
    queryFn:
      workspaceId === null ? skipToken : ({ pageParam, signal }) => fetchListPage(api, workspaceId, listId, params, pageParam, signal),
    initialPageParam: FIRST_PAGE,
    getNextPageParam: nextPageOf,
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[3] === listId ? previous : undefined),
  });
  const data = useMemo(() => {
    if (!pages.data || context === null) return null;
    return toListPage(pages.data.pages, context.index.get(listId)?.statuses ?? [], params.showClosed, context);
  }, [pages.data, context, listId, params.showClosed]);
  return { pages, data, results };
}

const FILTER_DEBOUNCE_MS = 250;

const FAILED_PART = { 'tags-failed': 'tags', 'fields-failed': 'fields', 'recurrence-failed': 'recurrence' } as const;

export function toMutationResult(outcome: SaveOutcome): MutationResult {
  switch (outcome.kind) {
    case 'saved':
      return { ok: true, revision: outcome.task.revision, ...(outcome.spawnedRef === null ? {} : { spawnedRef: outcome.spawnedRef }) };
    case 'unchanged':
    case 'tags-saved':
    case 'content-saved':
      return { ok: true };
    case 'tags-failed':
    case 'fields-failed':
    case 'recurrence-failed':
      return {
        ok: false,
        ...writeFailureOf(outcome.error),
        failedPart: FAILED_PART[outcome.kind],
        ...(outcome.task === null ? {} : { savedRevision: outcome.task.revision }),
      };
    case 'conflict':
      return { ok: false, reason: 'conflict', conflict: outcome.conflict, revision: outcome.revision };
    case 'archived':
      return { ok: false, reason: 'archived' };
    case 'not-found':
      return { ok: false, reason: 'not-found' };
  }
}

export function toMoveResult(result: ApiMoveResult): MoveResult {
  switch (result.kind) {
    case 'moved':
      return { ok: true, revision: result.revision, ...(result.spawnedRef === null ? {} : { spawnedRef: result.spawnedRef }) };
    case 'conflict':
      return { ok: false, reason: 'conflict', conflict: result.conflict, revision: result.revision };
    case 'order':
      return { ok: false, reason: 'order' };
    case 'archived':
      return { ok: false, reason: 'archived' };
    case 'not-found':
      return { ok: false, reason: 'not-found' };
  }
}

const moveQueue = createMoveQueue();

const NO_TASKS = { tasks: NONE, groups: NONE, priorityGroups: NONE, loaded: 0, total: 0 };

export const taskHooks: Pick<
  DataHooks,
  | 'useBuckets'
  | 'useSortedTasks'
  | 'useListTasks'
  | 'useListPage'
  | 'useMyWork'
  | 'useMyWorkCollapsed'
  | 'useTask'
  | 'useTaskMutations'
> = {
  useBuckets: (tasks, view, firstTagOnly) => {
    const actors = useActorsQuery();
    const tags = useTagList();
    const fields = useFieldList();
    const selfActorId = useSelfActorId();
    const people = useMemo(() => (actors.data ? actorDirectory(actors.data.items, selfActorId).all : NONE), [actors.data, selfActorId]);
    return useMemo(
      () => (view.groupBy === 'status' ? undefined : bucketTasks(tasks, view.groupBy, { tags, fields, people, firstTagOnly })),
      [tasks, view.groupBy, tags, fields, people, firstTagOnly],
    );
  },
  useSortedTasks: (listId, view) => {
    const { data } = useListPages(listId, view, PAGE_LIMIT_MAX);
    return data?.tasks ?? NONE;
  },
  useListTasks: (listId, view) => {
    const { pages, data, results } = useListPages(listId, view, PAGE_LIMIT_MAX);
    const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError } = pages;
    useEffect(() => {
      if (hasNextPage && !isFetching && !isFetchNextPageError) void fetchNextPage();
    }, [fetchNextPage, hasNextPage, isFetching, isFetchNextPageError]);
    if (data !== null && !hasNextPage) return success(data.groups);
    const failed = [pages, ...results].find((result) => result.status === 'error');
    return failed?.error ? { status: 'error', data: undefined, error: failed.error } : PENDING;
  },
  useListPage: (listId, view) => {
    const { pages, data, results } = useListPages(listId, view, LIST_PAGE_SIZE);
    const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError } = pages;
    const allPages = listNeedsAllPages(view.groupBy);
    useEffect(() => {
      if (allPages && hasNextPage && !isFetching && !isFetchNextPageError) void fetchNextPage();
    }, [allPages, fetchNextPage, hasNextPage, isFetching, isFetchNextPageError]);
    const loadMore = useCallback(() => {
      if (hasNextPage && !isFetching) void fetchNextPage();
    }, [fetchNextPage, hasNextPage, isFetching]);
    const waiting = allPages && hasNextPage;
    const result =
      data === null
        ? combine([pages, ...results], () => NO_TASKS)
        : waiting
          ? pages.isFetchNextPageError
            ? ({ status: 'error', data: undefined, error: pages.error } as const)
            : PENDING
          : success(data);
    return {
      result,
      pagination: {
        loaded: data?.loaded ?? 0,
        total: data?.total ?? 0,
        status: pages.isFetchingNextPage ? 'loading' : pages.isFetchNextPageError ? 'error' : 'idle',
      },
      loadMore,
    };
  },
  useMyWork: (weekStart) => {
    const workspaceId = useActiveWorkspaceId();
    const { today } = useSyncExternalStore(subscribeClock, readClock, readClock);
    const week = weekStart ?? weekStartOf(today);
    const { context, results } = useTaskContext();
    const work = useQuery({
      queryKey: queryKeys.myWork(workspaceId ?? '', today, week),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchMyWork(api, workspaceId, today, week, signal),
    });
    const data = useMemo(() => (work.data && context ? toMyWork(work.data, context) : null), [work.data, context]);
    const empty = useMemo(() => emptyMyWork(week), [week]);
    return data === null ? combine([work, ...results], () => empty) : success(data);
  },
  useMyWorkCollapsed: () => {
    const workspaceId = useActiveWorkspaceId() ?? '';
    const stored = useMemo(() => readMyWorkCollapsed(browserMyWorkStorage, workspaceId), [workspaceId]);
    const [changed, setChanged] = useState<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
    const change = useCallback(
      (collapsed: ReadonlySet<string>) => {
        writeMyWorkCollapsed(browserMyWorkStorage, workspaceId, collapsed);
        setChanged((current) => new Map(current).set(workspaceId, collapsed));
      },
      [workspaceId],
    );
    return [changed.get(workspaceId) ?? stored, change] as const;
  },
  useTask: (ref) => {
    const workspaceId = useActiveWorkspaceId();
    const selfActorId = useSelfActorId();
    const { context, results } = useTaskContext();
    const enabled = workspaceId !== null && ref !== undefined;
    const task = useQuery({
      queryKey: queryKeys.task(workspaceId ?? '', ref ?? ''),
      queryFn: enabled ? ({ signal }) => fetchTask(api, workspaceId, ref, signal) : skipToken,
    });
    const subtasks = useQuery({
      queryKey: queryKeys.subtasks(workspaceId ?? '', ref ?? ''),
      queryFn: enabled ? ({ signal }) => fetchSubtasks(api, workspaceId, ref, signal) : skipToken,
    });
    const activity = useQuery({
      queryKey: queryKeys.activity(workspaceId ?? '', ref ?? ''),
      queryFn: enabled ? ({ signal }) => fetchActivity(api, workspaceId, ref, signal) : skipToken,
    });
    const tags = useQuery({
      queryKey: tagKeys.task(workspaceId ?? '', ref ?? ''),
      queryFn: enabled ? ({ signal }) => fetchTaskTags(api, workspaceId, ref, signal) : skipToken,
    });
    const checklists = useQuery({
      queryKey: checklistKeys.task(workspaceId ?? '', ref ?? ''),
      queryFn: enabled ? ({ signal }) => fetchChecklists(api, workspaceId, ref, signal) : skipToken,
    });
    const fieldValues = useQuery({
      queryKey: fieldKeys.task(workspaceId ?? '', ref ?? ''),
      queryFn: enabled ? ({ signal }) => fetchTaskFields(api, workspaceId, ref, signal) : skipToken,
    });
    const links = useQuery({
      queryKey: dependencyKeys.task(workspaceId ?? '', ref ?? ''),
      queryFn: enabled ? ({ signal }) => fetchTaskLinks(api, workspaceId, ref, signal) : skipToken,
    });
    const recurrence = useQuery({
      queryKey: recurrenceKeys.task(workspaceId ?? '', ref ?? ''),
      queryFn: enabled ? ({ signal }) => fetchTaskRecurrence(api, workspaceId, ref, signal) : skipToken,
    });
    const parentId = task.data?.parentTaskId ?? null;
    const parent = useQuery({
      queryKey: queryKeys.task(workspaceId ?? '', parentId ?? ''),
      queryFn: workspaceId !== null && parentId !== null ? ({ signal }) => fetchTask(api, workspaceId, parentId, signal) : skipToken,
    });
    const view = useMemo(() => {
      if (!task.data || task.data.archivedAt !== null || context === null || !subtasks.data || !activity.data || !tags.data || !checklists.data || !fieldValues.data || !links.data) return null;
      if (recurrence.data === undefined) return null;
      if (parentId !== null && parent.data === undefined) return null;
      return toTaskView(
        {
          task: task.data,
          subtasks: subtasks.data,
          activity: activity.data,
          tags: tags.data,
          checklists: checklists.data.items,
          fieldValues: fieldValues.data,
          links: links.data,
          recurrence: recurrence.data,
          parent: parent.data ?? null,
        },
        context,
        selfActorId,
      );
    }, [task.data, context, subtasks.data, activity.data, tags.data, checklists.data, fieldValues.data, links.data, recurrence.data, parentId, parent.data, selfActorId]);
    if (ref === undefined) return EMPTY_ITEM;
    if (task.data === undefined) return combine([task], () => null);
    if (task.data === null || task.data.archivedAt !== null) return EMPTY_ITEM;
    if (view !== null) return success<TaskView | null>(view);
    return combine(
      parentId === null
        ? [subtasks, activity, tags, checklists, fieldValues, links, recurrence, ...results]
        : [subtasks, activity, tags, checklists, fieldValues, links, recurrence, parent, ...results],
      () => null,
    );
  },
  useTaskMutations: () => {
    const workspaceId = useActiveWorkspaceId();
    const selfActorId = useSelfActorId();
    const invalidate = useInvalidate(keysAffectedByTaskWrite);
    const invalidateTask = useInvalidate(keysAffectedByRecurrenceWrite);
    const invalidateTagCatalog = useInvalidate(keysOfTagCatalog);
    const invalidateFieldCatalog = useInvalidate(keysOfFieldCatalog);
    const { mutateAsync: create } = useMutation({
      mutationFn: (task: NewTask) => createTask(api, requireWorkspace(workspaceId), task),
      onSettled: invalidate,
    });
    const queryClient = useQueryClient();
    const moveAndReport = useCallback(
      async (intent: MoveIntent, revision: number): Promise<MoveResult> => {
        try {
          const pending = moveTask(
            {
              client: api,
              queryClient,
              queue: moveQueue,
              workspaceId: requireWorkspace(workspaceId),
              selfActorId,
              invalidate: () => {
                void invalidate();
              },
            },
            intent,
            revision,
          );
          notifyListPagesCache();
          const result = toMoveResult(await pending);
          if (!result.ok) notifyListPagesCache();
          return result;
        } catch (error) {
          notifyListPagesCache();
          routeWriteError(queryClient, error);
          return failureOf(error);
        }
      },
      [queryClient, workspaceId, selfActorId, invalidate],
    );
    return useMemo(
      () => ({
        update: async (taskId: string, patch: Parameters<typeof saveTaskChanges>[2]['patch'], expectedRevision: number): Promise<MutationResult> => {
          let restore: (() => void) | null = null;
          let ws: string | null = null;
          try {
            ws = requireWorkspace(workspaceId);
            restore = applyOptimisticTaskPatch(queryClient, ws, taskId, patch);
            notifyListPagesCache();
            const result = toMutationResult(await saveTaskChanges(api, ws, { taskId, patch, expectedRevision }, selfActorId));
            if (!result.ok) {
              restore();
              notifyListPagesCache();
            }
            return result;
          } catch (error) {
            if (restore !== null) {
              restore();
              notifyListPagesCache();
            }
            routeWriteError(queryClient, error);
            return failureOf(error);
          } finally {
            if (ws !== null) {
              await (isRecurrenceOnly(patch) ? invalidateTask() : invalidate());
              if (patch.tagIds !== undefined) await invalidateTagCatalog();
              if (patch.fields !== undefined) await invalidateFieldCatalog();
            }
          }
        },
        reorder: (taskId: string, neighbors: { beforeId: string | null; afterId: string | null }, expectedRevision: number) =>
          moveAndReport({ taskId, ...neighbors }, expectedRevision),
        move: (taskId: string, statusId: string, neighbors: { beforeId: string | null; afterId: string | null } | null, expectedRevision: number) =>
          moveAndReport({ taskId, toStatusId: statusId, beforeId: neighbors?.beforeId ?? null, afterId: neighbors?.afterId ?? null }, expectedRevision),
        create: async (input: NewTask): Promise<CreateTaskResult> => {
          try {
            const created = await create(input);
            return { ok: true, ref: created.ref };
          } catch (error) {
            return failureOf(error);
          }
        },
        scheduleAgentEdit: noop,
      }),
      [workspaceId, queryClient, selfActorId, invalidateTask, invalidate, invalidateTagCatalog, invalidateFieldCatalog, create, moveAndReport],
    );
  },
};
