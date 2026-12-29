import { skipToken, useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { HierarchyOutput } from '@physalis/contracts';
import type { HierarchyTarget } from '@physalis/ui';
import { useCallback, useMemo } from 'react';

import { actorDirectory } from '../../api/mappers/actors';
import { ARCHIVED_SEARCH_DEBOUNCE_MS } from '../../api/workflows/archive';
import { fetchArchivedDocsPage, restoreDoc } from '../../api/endpoints/archived-docs';
import { toArchivedDocPages } from '../../api/mappers/archived-docs';
import { archivedDocKeys, keysAffectedByDocRestore } from '../../api/query-keys/archived-docs';
import { countDocs, pathOfNode } from '../../api/mappers/hierarchy';
import { createDoc, fetchDoc, fetchDocs, renameDoc, type DocInitialContent } from '../../api/endpoints/docs';
import { archiveDoc, deleteDoc } from '../../api/endpoints/doc-trash';
import { DOC_TRASH_INVALIDATIONS } from '../../api/query-keys/trash';
import { docWriteRollsBack, hierarchyWithoutDoc } from '../../api/workflows/doc-trash';
import { routeWriteError } from '../query-client';
import { toDocDetail, toDocSummary, type DocContext } from '../../api/mappers/docs';
import { keysAffectedByDocWrite, queryKeys } from '../../api/query-keys/index';
import type { ArchivedDocsData, CreateNodeResult, DataHooks, WriteResult } from '../hook-types';
import { api } from '../source';
import {
  combine,
  failureOf,
  FIRST_PAGE,
  NONE,
  requireWorkspace,
  success,
  useActiveWorkspaceId,
  useActorsQuery,
  useDebounced,
  useHierarchyQuery,
  useInvalidate,
  useSelfActorId,
} from './shared';

async function withoutDocMeanwhile<Result extends { ok: boolean; reason?: string }>(
  queryClient: QueryClient,
  workspaceId: string,
  ref: string,
  write: () => Promise<Result>,
): Promise<Result> {
  const key = queryKeys.hierarchy(workspaceId);
  await queryClient.cancelQueries({ queryKey: key });
  const before = queryClient.getQueryData<HierarchyOutput>(key);
  if (before !== undefined) queryClient.setQueryData<HierarchyOutput>(key, hierarchyWithoutDoc(before, ref));
  const result = await write();
  if (before !== undefined && docWriteRollsBack(result)) queryClient.setQueryData<HierarchyOutput>(key, before);
  return result;
}

function useDocContext() {
  const hierarchy = useHierarchyQuery();
  const actors = useActorsQuery();
  const selfActorId = useSelfActorId();
  const context = useMemo<DocContext | null>(
    () => (hierarchy.data && actors.data ? { hierarchy: hierarchy.data, actors: actorDirectory(actors.data.items, selfActorId) } : null),
    [hierarchy.data, actors.data, selfActorId],
  );
  return { context, results: [hierarchy, actors] };
}

export const docHooks: Pick<DataHooks, 'useDocs' | 'useDoc' | 'useDocCount' | 'useDocActions' | 'useArchivedDocs'> = {
  useDocs: (location) => {
    const workspaceId = useActiveWorkspaceId();
    const { context, results } = useDocContext();
    const docs = useQuery({
      queryKey: queryKeys.docList(workspaceId ?? '', location),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchDocs(api, workspaceId, location, signal),
    });
    const view = useMemo(
      () =>
        context && docs.data
          ? {
              docs: docs.data.map((doc) => toDocSummary(doc, context)),
              location: location ? (pathOfNode(context.hierarchy, location.kind, location.id) ?? []) : [],
            }
          : null,
      [context, docs.data, location],
    );
    return view === null ? combine([docs, ...results], () => ({ docs: NONE, location: NONE })) : success(view);
  },
  useDoc: (ref) => {
    const workspaceId = useActiveWorkspaceId();
    const { context, results } = useDocContext();
    const doc = useQuery({
      queryKey: queryKeys.doc(workspaceId ?? '', ref),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchDoc(api, workspaceId, ref, signal),
    });
    const detail = useMemo(() => (context && doc.data ? toDocDetail(doc.data, context) : null), [context, doc.data]);
    return combine([doc, ...results], () => detail);
  },
  useDocCount: () => {
    const hierarchy = useHierarchyQuery();
    return hierarchy.data ? countDocs(hierarchy.data) : 0;
  },
  useArchivedDocs: (query) => {
    const workspaceId = useActiveWorkspaceId();
    const { context, results } = useDocContext();
    const q = useDebounced(query, ARCHIVED_SEARCH_DEBOUNCE_MS);
    const found = useInfiniteQuery({
      queryKey: archivedDocKeys.list(workspaceId ?? '', q),
      queryFn:
        workspaceId === null
          ? skipToken
          : ({ pageParam, signal }) => fetchArchivedDocsPage(api, workspaceId, { q, cursor: pageParam }, signal),
      initialPageParam: FIRST_PAGE,
      getNextPageParam: (last) => last.nextCursor,
      placeholderData: (previous) => previous,
    });
    const { fetchNextPage } = found;
    const load = useCallback(() => {
      void fetchNextPage();
    }, [fetchNextPage]);
    const data = useMemo((): ArchivedDocsData | null => {
      if (!found.data || !context) return null;
      return {
        ...toArchivedDocPages(found.data.pages, context),
        more: { hasMore: found.hasNextPage && !found.isPlaceholderData, loading: found.isFetchingNextPage, failed: found.isFetchNextPageError, load },
      };
    }, [found.data, found.hasNextPage, found.isPlaceholderData, found.isFetchingNextPage, found.isFetchNextPageError, context, load]);
    return data === null ? combine([found, ...results], () => ({ items: NONE, total: 0 })) : success(data);
  },
  useDocActions: () => {
    const workspaceId = useActiveWorkspaceId();
    const queryClient = useQueryClient();
    const invalidate = useInvalidate(keysAffectedByDocWrite);
    const invalidateArchive = useInvalidate(DOC_TRASH_INVALIDATIONS.archive);
    const invalidateDelete = useInvalidate(DOC_TRASH_INVALIDATIONS.delete);
    const route = useCallback(
      (error: unknown) => {
        routeWriteError(queryClient, error);
      },
      [queryClient],
    );
    const { mutateAsync: archive } = useMutation({
      mutationFn: (ref: string) => {
        const ws = requireWorkspace(workspaceId);
        return withoutDocMeanwhile(queryClient, ws, ref, () => archiveDoc(api, ws, ref, route));
      },
      onSettled: invalidateArchive,
    });
    const { mutateAsync: remove } = useMutation({
      mutationFn: (ref: string) => {
        const ws = requireWorkspace(workspaceId);
        return withoutDocMeanwhile(queryClient, ws, ref, () => deleteDoc(api, ws, ref, route));
      },
      onSettled: invalidateDelete,
    });
    const invalidateRestore = useInvalidate(keysAffectedByDocRestore);
    const { mutateAsync: create } = useMutation({
      mutationFn: (input: { parent: HierarchyTarget; initial: DocInitialContent | undefined }) => createDoc(api, requireWorkspace(workspaceId), input.parent, input.initial),
      onSettled: invalidate,
    });
    const { mutateAsync: rename } = useMutation({
      mutationFn: (input: { ref: string; title: string }) => renameDoc(api, requireWorkspace(workspaceId), input.ref, input.title),
      onSettled: invalidate,
    });
    const { mutateAsync: restore } = useMutation({
      mutationFn: (ref: string) => restoreDoc(api, requireWorkspace(workspaceId), ref),
      onSettled: invalidateRestore,
    });
    return useMemo(
      () => ({
        restore: (ref: string) => restore(ref),
        archive: (ref: string) => archive(ref),
        delete: (ref: string) => remove(ref),
        create: async (parent: HierarchyTarget, initial?: DocInitialContent): Promise<CreateNodeResult> => {
          try {
            return { ok: true, id: await create({ parent, initial }) };
          } catch (error) {
            return failureOf(error);
          }
        },
        rename: async (docId: string, title: string): Promise<WriteResult> => {
          try {
            await rename({ ref: docId, title });
            return { ok: true };
          } catch (error) {
            return failureOf(error);
          }
        },
      }),
      [create, rename, restore, archive, remove],
    );
  },
};
