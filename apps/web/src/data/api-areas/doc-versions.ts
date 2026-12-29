import { skipToken, useInfiniteQuery, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

import { fetchDocRestore, fetchDocVersion, fetchDocVersions, restoreDocVersion } from '../../api/endpoints/doc-versions';
import { toDocVersionDetail, toDocVersionEntries } from '../../api/mappers/doc-versions';
import { queryKeys } from '../../api/query-keys/index';
import { runRestore, waitOrNudge } from '../../api/workflows/doc-versions';
import { routeWriteError } from '../query-client';
import type { DataHooks, DocVersionRestoreInput, DocVersionsData } from '../hook-types';
import { api } from '../source';
import { combine, FIRST_PAGE, requireWorkspace, success, useActiveWorkspaceId, useSelfActorId } from './shared';

function onDocInvalidated(queryClient: QueryClient, workspaceId: string, ref: string) {
  const head = JSON.stringify(queryKeys.doc(workspaceId, ref)).slice(0, -1);
  return (listener: () => void) =>
    queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'invalidate') return;
      const hash = event.query.queryHash;
      if (hash === `${head}]` || hash.startsWith(`${head},`)) listener();
    });
}

function setTimer(callback: () => void, ms: number) {
  const timer = window.setTimeout(callback, ms);
  return () => {
    window.clearTimeout(timer);
  };
}

export const docVersionHooks: Pick<DataHooks, 'useDocVersions' | 'useDocVersion' | 'useDocVersionActions'> = {
  useDocVersions: (ref, enabled) => {
    const workspaceId = useActiveWorkspaceId();
    const selfActorId = useSelfActorId();
    const pages = useInfiniteQuery({
      queryKey: queryKeys.docVersions(workspaceId ?? '', ref),
      queryFn: workspaceId === null || !enabled ? skipToken : ({ pageParam, signal }) => fetchDocVersions(api, workspaceId, ref, pageParam, signal),
      initialPageParam: FIRST_PAGE,
      getNextPageParam: (last) => last.nextCursor,
    });
    const { fetchNextPage } = pages;
    const loadMore = useCallback(() => {
      void fetchNextPage();
    }, [fetchNextPage]);
    const data = useMemo((): DocVersionsData | null => {
      if (!pages.data) return null;
      const [first] = pages.data.pages;
      return {
        entries: toDocVersionEntries(pages.data.pages, selfActorId),
        current: first?.current ?? null,
        hasMore: pages.hasNextPage,
        loadingMore: pages.isFetchingNextPage,
        loadMore,
      };
    }, [pages.data, pages.hasNextPage, pages.isFetchingNextPage, selfActorId, loadMore]);
    if (data !== null) return success(data);
    return combine([pages], () => ({ entries: [], current: null, hasMore: false, loadingMore: false, loadMore }));
  },
  useDocVersion: (ref, versionId, compare) => {
    const workspaceId = useActiveWorkspaceId();
    const selfActorId = useSelfActorId();
    const version = useQuery({
      queryKey: queryKeys.docVersion(workspaceId ?? '', ref, versionId ?? '', compare),
      queryFn: workspaceId === null || versionId === null ? skipToken : ({ signal }) => fetchDocVersion(api, workspaceId, ref, versionId, compare, signal),
      placeholderData: (previous) => previous,
    });
    const detail = useMemo(() => (version.data ? toDocVersionDetail(version.data, selfActorId) : null), [version.data, selfActorId]);
    return combine([version], () => detail);
  },
  useDocVersionActions: (ref) => {
    const workspaceId = useActiveWorkspaceId();
    const queryClient = useQueryClient();
    const restore = useCallback(
      async (input: DocVersionRestoreInput) => {
        const ws = requireWorkspace(workspaceId);
        const body = input.hunks === undefined ? { baseVersionId: input.baseVersionId } : { baseVersionId: input.baseVersionId, hunks: input.hunks };
        const outcome = await runRestore({
          restore: () =>
            restoreDocVersion(api, ws, ref, input.versionId, body, (error) => {
              routeWriteError(queryClient, error);
            }),
          readOutcome: (operationId) => fetchDocRestore(api, ws, ref, operationId),
          wait: (ms) => waitOrNudge(ms, onDocInvalidated(queryClient, ws, ref), setTimer),
          now: () => Date.now(),
        });
        await queryClient.invalidateQueries({ queryKey: queryKeys.doc(ws, ref) });
        return outcome;
      },
      [workspaceId, queryClient, ref],
    );
    return useMemo(() => ({ restore }), [restore]);
  },
};
