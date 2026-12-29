import type { Comment, RefOption } from '@physalis/ui';
import { useMemo } from 'react';

import { refOptions } from './selectors/lists';
import { commentsOf } from './selectors/task-detail';
import * as content from './engine/content';
import type { CommentActions, QueryResult, DataHooks } from '../hook-types';
import { useAppState, success, settle } from './shared';

export function buildCommentActions(taskId: string): CommentActions {
  return {
    add: (markdown) =>
      settle(() => {
        content.addComment(taskId, markdown);
        return { ok: true };
      }),
    edit: (commentId, markdown) =>
      settle(() => {
        content.editComment(commentId, markdown);
        return { ok: true };
      }),
    remove: (commentId) =>
      settle(() => {
        content.deleteComment(commentId);
        return { ok: true };
      }),
  };
}

function useRefOptions(): RefOption[] {
  const state = useAppState();
  return useMemo(() => refOptions(state), [state]);
}

function useTaskComments(taskId: string | undefined): QueryResult<Comment[]> {
  const state = useAppState();
  return useMemo(() => success(taskId === undefined ? [] : commentsOf(state, taskId)), [state, taskId]);
}

function useCommentActions(taskId: string | undefined): CommentActions {
  return useMemo(() => buildCommentActions(taskId ?? ''), [taskId]);
}

export const commentHooks: Pick<DataHooks, 'useTaskComments' | 'useCommentActions' | 'useRefOptions'> = {
  useTaskComments,
  useCommentActions,
  useRefOptions,
};
