import { m } from '@physalis/i18n';
import { toast, type TaskScreenComments } from '@physalis/ui';
import { useEffect, useState } from 'react';

import { useCommentActions, useRefOptions, useTaskComments, type TaskView } from '../../data/hooks';
import { failureDescription } from '../use-task-actions';
import { commentFailure } from './failure-texts';

export function useTaskCommentsSection(view: TaskView | null, retry: () => void) {
  const taskId = view?.detail.id;
  const [typedRef, setTypedRef] = useState<{ taskId: string | undefined; term: string }>({ taskId: undefined, term: '' });
  const refTerm = typedRef.taskId === taskId ? typedRef.term : '';
  const refOptions = useRefOptions(view?.listId, refTerm);
  const commentsResult = useTaskComments(taskId);
  const commentActions = useCommentActions(taskId);
  const [sendError, setSendError] = useState<{ taskId: string | undefined; message: string | null }>({ taskId: undefined, message: null });
  const commentError = sendError.taskId === taskId ? sendError.message : null;
  const retryComments = commentsResult.status === 'error';
  const commentList = commentsResult.status === 'success' ? commentsResult.data : null;

  useEffect(() => {
    if (retryComments) toast.error(m.tasks.commentsDidNotLoadTitle, { description: m.tasks.useTryAgainInComments });
  }, [retryComments, taskId]);

  const comments: TaskScreenComments = {
    refOptions,
    onRefQueryChange: (term) => {
      setTypedRef({ taskId, term });
    },
    error: commentError,
    failed: retryComments,
    onRetry: retry,
    onAdd: async (markdown) => {
      setSendError({ taskId, message: null });
      const outcome = await commentActions.add(markdown);
      if (outcome.ok) return true;
      setSendError({ taskId, message: outcome.reason === 'not-found' ? m.tasks.taskGone : failureDescription(outcome.traceId) });
      return false;
    },
    onEdit: (id, markdown) => {
      void commentActions.edit(id, markdown).then((outcome) => {
        if (!outcome.ok) toast.error(m.tasks.commentNotEdited, { description: commentFailure(outcome) });
      });
    },
    onDelete: (id) => {
      void commentActions.remove(id).then((outcome) => {
        if (outcome.ok) toast(m.tasks.commentDeleted);
        else toast.error(m.tasks.commentNotDeleted, { description: commentFailure(outcome) });
      });
    },
  };

  return { commentList, comments };
}
