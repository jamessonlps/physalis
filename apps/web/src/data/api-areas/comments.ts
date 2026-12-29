import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

import { createComment, deleteComment, editComment, fetchComments } from '../../api/endpoints/comments';
import { toComment } from '../../api/mappers/comments';
import { fetchRefOptions, fetchRefSearch, mergeRefOptions } from '../../api/workflows/comments';
import { keysAffectedByCommentWrite, queryKeys } from '../../api/query-keys/index';
import { searchQueryOf } from '../../api/mappers/search';
import type { CommentActions, DataHooks, WriteResult } from '../hook-types';
import { api } from '../source';
import { failureOf, NONE, PENDING, requireWorkspace, success, useActiveWorkspaceId, useDebounced, useSelfActorId } from './shared';

export const REF_SEARCH_DEBOUNCE_MS = 250;

export const commentHooks: Pick<DataHooks, 'useTaskComments' | 'useCommentActions' | 'useRefOptions'> = {
  useTaskComments: (taskId) => {
    const workspaceId = useActiveWorkspaceId();
    const selfActorId = useSelfActorId();
    const query = useQuery({
      queryKey: queryKeys.comments(workspaceId ?? '', taskId ?? ''),
      queryFn: workspaceId === null || taskId === undefined ? skipToken : ({ signal }) => fetchComments(api, workspaceId, taskId, signal),
    });
    const comments = useMemo(() => query.data?.map((comment) => toComment(comment, selfActorId)), [query.data, selfActorId]);
    return useMemo(() => {
      if (query.status === 'error') return { status: 'error', data: undefined, error: query.error };
      return query.status === 'success' && comments !== undefined ? success(comments) : PENDING;
    }, [query.status, query.error, comments]);
  },
  useCommentActions: (taskId) => {
    const workspaceId = useActiveWorkspaceId();
    const queryClient = useQueryClient();
    const invalidate = useCallback(async () => {
      if (workspaceId === null || taskId === undefined) return;
      await Promise.all(keysAffectedByCommentWrite(workspaceId, taskId).map((queryKey) => queryClient.invalidateQueries({ queryKey })));
    }, [queryClient, workspaceId, taskId]);
    const { mutateAsync: add } = useMutation({
      mutationFn: (markdown: string) => createComment(api, requireWorkspace(workspaceId), requireTask(taskId), markdown),
      onSettled: invalidate,
    });
    const { mutateAsync: edit } = useMutation({
      mutationFn: (input: { commentId: string; markdown: string }) =>
        editComment(api, requireWorkspace(workspaceId), requireTask(taskId), input.commentId, input.markdown),
      onSettled: invalidate,
    });
    const { mutateAsync: remove } = useMutation({
      mutationFn: (commentId: string) => deleteComment(api, requireWorkspace(workspaceId), requireTask(taskId), commentId),
      onSettled: invalidate,
    });
    return useMemo(() => {
      const run = async (write: () => Promise<unknown>): Promise<WriteResult> => {
        try {
          await write();
          return { ok: true };
        } catch (error) {
          return failureOf(error);
        }
      };
      const actions: CommentActions = {
        add: (markdown) => run(() => add(markdown)),
        edit: (commentId, markdown) => run(() => edit({ commentId, markdown })),
        remove: (commentId) => run(() => remove(commentId)),
      };
      return actions;
    }, [add, edit, remove]);
  },
  useRefOptions: (listId, term) => {
    const workspaceId = useActiveWorkspaceId();
    const fromList = useQuery({
      queryKey: queryKeys.refOptions(workspaceId ?? '', listId ?? ''),
      queryFn: workspaceId === null || listId === undefined ? skipToken : ({ signal }) => fetchRefOptions(api, workspaceId, listId, signal),
    });
    const query = useDebounced(searchQueryOf(term), REF_SEARCH_DEBOUNCE_MS);
    const fromSearch = useQuery({
      queryKey: queryKeys.refSearch(workspaceId ?? '', query),
      queryFn: workspaceId === null || query === '' ? skipToken : ({ signal }) => fetchRefSearch(api, workspaceId, query, signal),
    });
    return useMemo(() => mergeRefOptions(fromList.data ?? NONE, query === '' ? NONE : (fromSearch.data ?? NONE)), [fromList.data, fromSearch.data, query]);
  },
};

function requireTask(taskId: string | undefined): string {
  if (taskId === undefined) throw new Error('No task is open.');
  return taskId;
}
