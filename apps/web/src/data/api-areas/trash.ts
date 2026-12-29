import { skipToken, useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo } from 'react';

import { deleteTask, fetchTrashPage, purgeFromTrash, restoreFromTrash } from '../../api/endpoints/trash';
import { purgeDocFromTrash, restoreDocFromTrash } from '../../api/endpoints/doc-trash';
import { toTrashPages } from '../../api/mappers/trash';
import { DOC_TRASH_INVALIDATIONS, TRASH_INVALIDATIONS, trashKeys } from '../../api/query-keys/trash';
import type { DataHooks, TrashData, TrashMutations } from '../hook-types';
import { routeWriteError } from '../query-client';
import { api } from '../source';
import { combine, FIRST_PAGE, NONE, requireWorkspace, success, useActiveWorkspaceId, useInvalidate, useTaskContext } from './shared';

export const trashHooks: Pick<DataHooks, 'useTrash' | 'useTrashMutations'> = {
  useTrash: () => {
    const workspaceId = useActiveWorkspaceId();
    const { context, results } = useTaskContext();
    const found = useInfiniteQuery({
      queryKey: trashKeys.pages(workspaceId ?? ''),
      queryFn: workspaceId === null ? skipToken : ({ pageParam, signal }) => fetchTrashPage(api, workspaceId, { cursor: pageParam }, signal),
      initialPageParam: FIRST_PAGE,
      getNextPageParam: (last) => last.nextCursor,
    });
    const { fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError } = found;
    useEffect(() => {
      if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
    }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
    const data = useMemo((): TrashData | null => (found.data && context ? { items: toTrashPages(found.data.pages, context) } : null), [found.data, context]);
    return data === null ? combine([found, ...results], () => ({ items: NONE })) : success(data);
  },
  useTrashMutations: () => {
    const workspaceId = useActiveWorkspaceId();
    const queryClient = useQueryClient();
    const route = useCallback(
      (error: unknown) => {
        routeWriteError(queryClient, error);
      },
      [queryClient],
    );
    const invalidateDelete = useInvalidate(TRASH_INVALIDATIONS.delete);
    const invalidateRestore = useInvalidate(TRASH_INVALIDATIONS.restore);
    const invalidatePurge = useInvalidate(TRASH_INVALIDATIONS.purge);
    const { mutateAsync: remove } = useMutation({
      mutationFn: (variables: { taskId: string; expectedRevision: number }) =>
        deleteTask(api, requireWorkspace(workspaceId), variables.taskId, variables.expectedRevision, route),
      onSettled: invalidateDelete,
    });
    const { mutateAsync: restore } = useMutation({
      mutationFn: (taskId: string) => restoreFromTrash(api, requireWorkspace(workspaceId), taskId, route),
      onSettled: invalidateRestore,
    });
    const { mutateAsync: purge } = useMutation({
      mutationFn: (taskId: string) => purgeFromTrash(api, requireWorkspace(workspaceId), taskId, route),
      onSettled: invalidatePurge,
    });
    const invalidateDocRestore = useInvalidate(DOC_TRASH_INVALIDATIONS.restoreFromTrash);
    const invalidateDocPurge = useInvalidate(DOC_TRASH_INVALIDATIONS.purge);
    const { mutateAsync: restoreDoc } = useMutation({
      mutationFn: (ref: string) => restoreDocFromTrash(api, requireWorkspace(workspaceId), ref, route),
      onSettled: invalidateDocRestore,
    });
    const { mutateAsync: purgeDoc } = useMutation({
      mutationFn: (ref: string) => purgeDocFromTrash(api, requireWorkspace(workspaceId), ref, route),
      onSettled: invalidateDocPurge,
    });
    return useMemo((): TrashMutations => ({
      delete: (taskId, expectedRevision) => remove({ taskId, expectedRevision }),
      restore: (taskId) => restore(taskId),
      purge: (taskId) => purge(taskId),
      restoreDoc: (ref) => restoreDoc(ref),
      purgeDoc: (ref) => purgeDoc(ref),
    }), [remove, restore, purge, restoreDoc, purgeDoc]);
  },
};
