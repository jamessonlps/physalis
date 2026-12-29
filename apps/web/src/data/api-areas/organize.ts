import type { MoveRequest } from '@physalis/ui';
import { skipToken, useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

import { archiveTasks, fetchArchivedPage, restoreTasks } from '../../api/endpoints/archive';
import { toArchivedPages } from '../../api/mappers/archive';
import { archivedKeys, keysAffectedByArchiveWrite } from '../../api/query-keys/archive';
import { ARCHIVED_SEARCH_DEBOUNCE_MS } from '../../api/workflows/archive';
import { moveTasks, setParentByRef, undoMove, type MoveItem, type MoveUndoStep } from '../../api/endpoints/organize';
import { toMoveDestinations, toParentCandidatePages } from '../../api/mappers/organize';
import { fetchMoveSubjects, fetchParentCandidatesPage, PARENT_CANDIDATES_DEBOUNCE_MS } from '../../api/workflows/organize';
import { approvePlan, rejectPlan } from '../../api/endpoints/plans';
import { keysAffectedByPlanDecision } from '../../api/query-keys/plans';
import { keysAffectedByMoveWrite, queryKeys } from '../../api/query-keys/index';
import type { ArchivedData, DataHooks, OrganizeMutations, ParentCandidatesData } from '../hook-types';
import { api } from '../source';
import { useBulkMutations } from './bulk';
import {
  combine,
  FIRST_PAGE,
  NONE,
  requireWorkspace,
  success,
  toQueryResult,
  useActiveWorkspaceId,
  useDebounced,
  useHierarchyIndex,
  useInvalidate,
  useTaskContext,
} from './shared';

const EMPTY_SELECTION = success({ subjects: NONE, items: NONE });
const NO_CANDIDATES = success<ParentCandidatesData>({ items: NONE, loading: false });

export const organizeHooks: Pick<
  DataHooks,
  'useArchived' | 'useMoveSubjects' | 'useMoveDestinations' | 'useParentCandidates' | 'useOrganizeMutations'
> = {
  useArchived: (query) => {
    const workspaceId = useActiveWorkspaceId();
    const { context, results } = useTaskContext();
    const q = useDebounced(query, ARCHIVED_SEARCH_DEBOUNCE_MS);
    const found = useInfiniteQuery({
      queryKey: archivedKeys.list(workspaceId ?? '', q),
      queryFn:
        workspaceId === null
          ? skipToken
          : ({ pageParam, signal }) => fetchArchivedPage(api, workspaceId, { q, cursor: pageParam }, signal),
      initialPageParam: FIRST_PAGE,
      getNextPageParam: (last) => last.nextCursor,
      placeholderData: (previous) => previous,
    });
    const { fetchNextPage } = found;
    const load = useCallback(() => {
      void fetchNextPage();
    }, [fetchNextPage]);
    const data = useMemo((): ArchivedData | null => {
      if (!found.data || !context) return null;
      return {
        ...toArchivedPages(found.data.pages, context),
        more: { hasMore: found.hasNextPage && !found.isPlaceholderData, loading: found.isFetchingNextPage, failed: found.isFetchNextPageError, load },
      };
    }, [found.data, found.hasNextPage, found.isPlaceholderData, found.isFetchingNextPage, found.isFetchNextPageError, context, load]);
    return data === null ? combine([found, ...results], () => ({ items: NONE, total: 0 })) : success(data);
  },
  useMoveSubjects: (taskIds) => {
    const workspaceId = useActiveWorkspaceId();
    const { index } = useHierarchyIndex();
    const query = useQuery({
      queryKey: queryKeys.moveSubjects(workspaceId ?? '', taskIds),
      queryFn:
        workspaceId === null || index === null || taskIds.length === 0 ? skipToken : () => fetchMoveSubjects(api, workspaceId, taskIds, index),
      staleTime: 0,
      gcTime: 0,
    });
    return taskIds.length === 0 ? EMPTY_SELECTION : toQueryResult(query);
  },
  useMoveDestinations: () => {
    const { index } = useHierarchyIndex();
    return useMemo(() => (index === null ? NONE : toMoveDestinations(index)), [index]);
  },
  useParentCandidates: (task, query) => {
    const workspaceId = useActiveWorkspaceId();
    const { index } = useHierarchyIndex();
    const q = useDebounced(query, PARENT_CANDIDATES_DEBOUNCE_MS);
    const found = useInfiniteQuery({
      queryKey: queryKeys.parentCandidates(workspaceId ?? '', task?.listId ?? '', task?.id ?? '', q),
      queryFn:
        workspaceId === null || index === null || task === undefined
          ? skipToken
          : ({ pageParam, signal }) => fetchParentCandidatesPage(api, workspaceId, task, index, { q, cursor: pageParam }, signal),
      initialPageParam: FIRST_PAGE,
      getNextPageParam: (last) => last.nextCursor,
      placeholderData: (previous) => previous,
      staleTime: 0,
      gcTime: 0,
    });
    const { fetchNextPage } = found;
    const load = useCallback(() => {
      void fetchNextPage();
    }, [fetchNextPage]);
    const data = useMemo((): ParentCandidatesData | null => {
      if (!found.data) return null;
      return {
        items: toParentCandidatePages(found.data.pages),
        loading: found.isPlaceholderData || q.trim() !== query.trim(),
        more: { hasMore: found.hasNextPage && !found.isPlaceholderData, loading: found.isFetchingNextPage, failed: found.isFetchNextPageError, load },
      };
    }, [found.data, found.hasNextPage, found.isPlaceholderData, found.isFetchingNextPage, found.isFetchNextPageError, q, query, load]);
    if (task === undefined) return NO_CANDIDATES;
    if (data !== null) return success(data);
    if (found.isError) return { status: 'error', data: undefined, error: found.error };
    return success({ items: NONE, loading: true });
  },
  useOrganizeMutations: () => {
    const workspaceId = useActiveWorkspaceId();
    const invalidateArchive = useInvalidate(keysAffectedByArchiveWrite);
    const invalidateMove = useInvalidate(keysAffectedByMoveWrite);
    const invalidatePlans = useInvalidate(keysAffectedByPlanDecision);
    const bulk = useBulkMutations();
    const { mutateAsync: archive } = useMutation({
      mutationFn: (items: { id: string; revision: number }[]) =>
        archiveTasks(
          api,
          requireWorkspace(workspaceId),
          items.map((item) => ({ taskId: item.id, expectedRevision: item.revision })),
        ),
      onSettled: invalidateArchive,
    });
    const { mutateAsync: restore } = useMutation({
      mutationFn: (ids: string[]) => restoreTasks(api, requireWorkspace(workspaceId), ids),
      onSettled: invalidateArchive,
    });
    const { mutateAsync: move } = useMutation({
      mutationFn: (variables: { items: MoveItem[]; request: MoveRequest }) => moveTasks(api, requireWorkspace(workspaceId), variables.items, variables.request),
      onSettled: invalidateMove,
    });
    const { mutateAsync: undo } = useMutation({
      mutationFn: (steps: MoveUndoStep[]) => undoMove(api, requireWorkspace(workspaceId), steps),
      onSettled: invalidateMove,
    });
    const { mutateAsync: reparent } = useMutation({
      mutationFn: (variables: { task: { id: string; ref: string }; parentRef: string | null; expectedRevision: number }) =>
        setParentByRef(api, requireWorkspace(workspaceId), variables),
      onSettled: invalidateMove,
    });
    const { mutateAsync: approve } = useMutation({
      mutationFn: (planId: string) => approvePlan(api, requireWorkspace(workspaceId), planId),
      onSettled: invalidatePlans,
    });
    const { mutateAsync: reject } = useMutation({
      mutationFn: (planId: string) => rejectPlan(api, requireWorkspace(workspaceId), planId),
      onSettled: invalidatePlans,
    });
    return useMemo(() => {
      const mutations: OrganizeMutations = {
        ...bulk,
        archive: (items) => archive(items),
        restore: (ids) => restore(ids),
        move: (items, request) => move({ items, request }),
        undoMove: (steps) => undo(steps),
        setParent: (task, parentRef, expectedRevision) => reparent({ task, parentRef, expectedRevision }),
        approvePlan: (planId) => approve(planId),
        rejectPlan: (planId) => reject(planId),
      };
      return mutations;
    }, [bulk, archive, restore, move, undo, reparent, approve, reject]);
  },
};
