import type { ItemReferencesOutput } from '@physalis/contracts';
import { m } from '@physalis/i18n';
import { skipToken, useInfiniteQuery, useMutation, useQuery, type InfiniteData } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

import { fetchDocReferences, fetchTaskDocs } from '../../api/endpoints/item-references';
import { fetchMentionCandidates } from '../../api/endpoints/mention-candidates';
import { docTitlesOf, toReferenceRows } from '../../api/mappers/item-references';
import { toItemLinkTarget, toMentionOption, type PlaceContext } from '../../api/mappers/mention-candidates';
import { keysAffectedByDocLinkWrite, referenceKeys } from '../../api/query-keys/item-references';
import { linkDocToTask, linkTaskToDoc, MENTION_DEBOUNCE_MS, unlinkDocFromTask, unlinkTaskFromDoc } from '../../api/workflows/item-references';
import type { DataHooks, MentionCandidates, ReferencesData } from '../hook-types';
import { api } from '../source';
import { FIRST_PAGE, NONE, PENDING, useActiveWorkspaceId, useDebounced, useHierarchyIndex, useInvalidate } from './shared';

const NO_TITLES: Record<string, string> = {};

function referencesData(
  data: InfiniteData<ItemReferencesOutput> | undefined,
  next: { hasMore: boolean; loadingMore: boolean },
  context: PlaceContext | null,
  loadMore: () => void,
): ReferencesData | null {
  if (data === undefined || context === null) return null;
  const references = data.pages.flatMap((page) => page.items);
  const first = data.pages[0];
  return {
    items: toReferenceRows(references, context),
    total: first?.total ?? 0,
    hasMore: next.hasMore,
    loadingMore: next.loadingMore,
    loadMore,
    titles: references.length === 0 ? NO_TITLES : docTitlesOf(references),
  };
}

function usePlaceContext(): { context: PlaceContext | null; failed: boolean } {
  const { hierarchy, index } = useHierarchyIndex();
  const context = useMemo(() => (hierarchy.data && index ? { hierarchy: hierarchy.data, index } : null), [hierarchy.data, index]);
  return { context, failed: hierarchy.isError };
}

function useTaskDocs(taskRef: string | undefined): ReturnType<DataHooks['useTaskDocs']> {
  const workspaceId = useActiveWorkspaceId();
  const { context, failed } = usePlaceContext();
  const pages = useInfiniteQuery({
    queryKey: referenceKeys.taskDocs(workspaceId ?? '', taskRef ?? ''),
    queryFn:
      workspaceId === null || taskRef === undefined ? skipToken : ({ pageParam, signal }) => fetchTaskDocs(api, workspaceId, taskRef, pageParam, signal),
    initialPageParam: FIRST_PAGE,
    getNextPageParam: (last) => last.nextCursor,
    meta: { routeOnError: false },
  });
  const { fetchNextPage } = pages;
  const loadMore = useCallback(() => {
    void fetchNextPage();
  }, [fetchNextPage]);
  const { data: pagesData, hasNextPage, isFetchingNextPage } = pages;
  const data = useMemo(
    () => referencesData(pagesData, { hasMore: hasNextPage, loadingMore: isFetchingNextPage }, context, loadMore),
    [pagesData, hasNextPage, isFetchingNextPage, context, loadMore],
  );
  if (data !== null) return { status: 'success', data, error: null };
  if (pages.isError) return { status: 'error', data: undefined, error: pages.error };
  if (failed) return { status: 'error', data: undefined, error: new Error(m.docs.hierarchyError) };
  return PENDING;
}

function useDocReferences(docRef: string): ReturnType<DataHooks['useDocReferences']> {
  const workspaceId = useActiveWorkspaceId();
  const { context, failed } = usePlaceContext();
  const pages = useInfiniteQuery({
    queryKey: referenceKeys.docReferences(workspaceId ?? '', docRef),
    queryFn: workspaceId === null ? skipToken : ({ pageParam, signal }) => fetchDocReferences(api, workspaceId, docRef, pageParam, signal),
    initialPageParam: FIRST_PAGE,
    getNextPageParam: (last) => last.nextCursor,
    meta: { routeOnError: false },
  });
  const { fetchNextPage } = pages;
  const loadMore = useCallback(() => {
    void fetchNextPage();
  }, [fetchNextPage]);
  const { data: pagesData, hasNextPage, isFetchingNextPage } = pages;
  const data = useMemo(
    () => referencesData(pagesData, { hasMore: hasNextPage, loadingMore: isFetchingNextPage }, context, loadMore),
    [pagesData, hasNextPage, isFetchingNextPage, context, loadMore],
  );
  if (data !== null) return { status: 'success', data, error: null };
  if (pages.isError) return { status: 'error', data: undefined, error: pages.error };
  if (failed) return { status: 'error', data: undefined, error: new Error(m.docs.hierarchyError) };
  return PENDING;
}

const NO_CANDIDATES: MentionCandidates = { options: NONE, targets: NONE, loading: false, error: false, retry: () => undefined };

function useMentionCandidates(query: string | null, kinds: readonly ('task' | 'doc')[]): MentionCandidates {
  const workspaceId = useActiveWorkspaceId();
  const { context } = usePlaceContext();
  const settled = useDebounced(query, MENTION_DEBOUNCE_MS);
  const candidates = useQuery({
    queryKey: referenceKeys.mentionCandidates(workspaceId ?? '', settled ?? '', kinds),
    queryFn: workspaceId === null || settled === null ? skipToken : ({ signal }) => fetchMentionCandidates(api, workspaceId, settled, kinds, signal),
    placeholderData: (previous) => previous,
    meta: { routeOnError: false },
  });
  const { refetch } = candidates;
  const retry = useCallback(() => {
    void refetch();
  }, [refetch]);
  return useMemo(() => {
    if (query === null) return NO_CANDIDATES;
    const waiting = (settled ?? '').trim() !== query.trim() || candidates.isPlaceholderData;
    if (candidates.data === undefined || context === null) return { options: NONE, targets: NONE, loading: !candidates.isError, error: candidates.isError, retry };
    return {
      options: candidates.data.map((item) => toMentionOption(item, context)),
      targets: candidates.data.map((item) => toItemLinkTarget(item, context)),
      loading: waiting,
      error: candidates.isError,
      retry,
    };
  }, [candidates.data, candidates.isError, candidates.isPlaceholderData, context, query, settled, retry]);
}

function useTaskDocActions(taskId: string | undefined): ReturnType<DataHooks['useTaskDocActions']> {
  const workspaceId = useActiveWorkspaceId();
  const invalidate = useInvalidate(keysAffectedByDocLinkWrite);
  const { mutateAsync: link } = useMutation({
    mutationFn: async (docRef: string) => (workspaceId === null || taskId === undefined ? ('missing' as const) : linkDocToTask(api, workspaceId, taskId, docRef)),
    onSettled: invalidate,
  });
  const { mutateAsync: unlink } = useMutation({
    mutationFn: async (linkId: string) => (workspaceId === null || taskId === undefined ? ('missing' as const) : unlinkDocFromTask(api, workspaceId, taskId, linkId)),
    onSettled: invalidate,
  });
  return useMemo(() => ({ link, unlink }), [link, unlink]);
}

function useDocReferenceActions(docRef: string): ReturnType<DataHooks['useDocReferenceActions']> {
  const workspaceId = useActiveWorkspaceId();
  const invalidate = useInvalidate(keysAffectedByDocLinkWrite);
  const { mutateAsync: linkTask } = useMutation({
    mutationFn: async (taskRef: string) => (workspaceId === null ? ('missing' as const) : linkTaskToDoc(api, workspaceId, docRef, taskRef)),
    onSettled: invalidate,
  });
  const { mutateAsync: unlinkTask } = useMutation({
    mutationFn: async (input: { taskRef: string; linkId: string }) =>
      workspaceId === null ? ('missing' as const) : unlinkTaskFromDoc(api, workspaceId, input.taskRef, input.linkId),
    onSettled: invalidate,
  });
  return useMemo(
    () => ({
      linkTask,
      unlinkTask: (taskRef: string, linkId: string) => unlinkTask({ taskRef, linkId }),
    }),
    [linkTask, unlinkTask],
  );
}

export const itemReferenceHooks: Pick<
  DataHooks,
  'useTaskDocs' | 'useTaskDocActions' | 'useDocReferences' | 'useDocReferenceActions' | 'useMentionCandidates'
> = { useTaskDocs, useTaskDocActions, useDocReferences, useDocReferenceActions, useMentionCandidates };
